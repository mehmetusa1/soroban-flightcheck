//! TTL zaman atlama testi.
//!
//! BULGU (soroban-sdk 29.0.1 ve 30.0.0 test ortamı): ledger sequence ileri sarıldığında
//! süresi dolmuş persistent entry'ler PANİK ETMEZ ve veri kaybolmaz; erişimde
//! otomatik olarak yeniden canlandırılır (TTL ~min değere döner). Bu yüzden
//! "ileri sar, değeri oku, eşitse geç" testi unutulan `extend_ttl` hatasını
//! KAÇIRIR (yanlış negatif).
//!
//! Çözüm: her eylemden hemen sonra `live_until = sequence + get_ttl` kaydedilir
//! ve zaman atlayınca, entry'ye DOKUNMADAN önce `sequence` ile karşılaştırılır.
//! Kesin doğrulama katmanı ağ tarafındadır: arşivlenmiş entry için RPC
//! `simulateTransaction` kaydı `archived_soroban_entries` içinde işaretler (işlem içinde
//! otomatik geri yükleme; testnet protokol 30'da gözlendi). `restorePreamble` ise ayrı bir
//! geri yükleme işlemi gerektiğinde döner; denememizde dönmedi.

use demo_lab::{DataKey, DAY_IN_LEDGERS};
use serde::Serialize;
use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Env, IntoVal, Symbol, Val, Vec as SVec};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ok,
    AtRisk,
    Archived,
}

#[derive(Debug, Clone, Serialize)]
pub struct Checkpoint {
    pub day: u32,
    pub remaining_ledgers: i64,
    pub remaining_days: f64,
    pub status: Status,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScenarioTtl {
    pub scenario: &'static str,
    pub description: &'static str,
    /// Bakım çağrısından (extend_ttl) önce entry zaten süresi dolmuş muydu?
    pub archived_before_maintenance_days: Vec<u32>,
    pub checkpoints: Vec<Checkpoint>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TtlReport {
    pub tool: &'static str,
    pub warn_days: u32,
    pub ledgers_per_day_assumed: u32,
    pub network_ttl: NetworkTtl,
    pub note: &'static str,
    pub scenarios: Vec<ScenarioTtl>,
}

impl TtlReport {
    pub fn has_archived(&self) -> bool {
        self.scenarios
            .iter()
            .any(|s| s.checkpoints.iter().any(|c| c.status == Status::Archived))
    }
}

pub const CHECKPOINT_DAYS: &[u32] = &[1, 7, 8, 30, 31, 90, 180];

/// Ağ ayarları (stellar network settings → state_archival). Testnet, 2026-12-11.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct NetworkTtl {
    pub min_persistent_ttl: u32,
    pub max_entry_ttl: u32,
}

pub const TESTNET_TTL: NetworkTtl = NetworkTtl {
    min_persistent_ttl: 120_960,
    max_entry_ttl: 3_110_400,
};

struct Def {
    name: &'static str,
    description: &'static str,
    deposit_fn: &'static str,
    maintenance_days: &'static [u32],
}

const DEFS: &[Def] = &[
    Def {
        name: "legacy_no_maintenance",
        description: "deposit_legacy: extend_ttl unutulmuş (lab hatası)",
        deposit_fn: "deposit_legacy",
        maintenance_days: &[],
    },
    Def {
        name: "safe_no_maintenance",
        description: "deposit: 30 gün uzatır ama kimse bakım yapmazsa 30. günden sonra arşivlenir",
        deposit_fn: "deposit",
        maintenance_days: &[],
    },
    Def {
        name: "keeper_too_early_day20",
        description: "20. günde extend_ttl çağrılıyor ama kalan süre eşiğin (7 gün) üstünde olduğu için hiçbir şey uzatılmıyor; sonraki bakım çok geç",
        deposit_fn: "deposit",
        maintenance_days: &[20, 40, 60, 80],
    },
    Def {
        name: "keeper_every_25_days",
        description: "deposit + 25 günde bir extend_ttl (kalan süre eşiğin altında olduğu için gerçekten uzatır)",
        deposit_fn: "deposit",
        maintenance_days: &[25, 50, 75, 100, 125, 150, 175],
    },
];

fn call(env: &Env, id: &Address, func: &str, args: SVec<Val>) {
    let _: Val = env.invoke_contract(id, &Symbol::new(env, func), args);
}

fn ttl_of(env: &Env, id: &Address, user: &Address) -> i64 {
    env.as_contract(id, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Balance(user.clone())) as i64
    })
}

fn run_def(register: &dyn Fn(&Env) -> Address, def: &Def, warn_days: u32, net: NetworkTtl) -> ScenarioTtl {
    let env = Env::default();
    env.ledger().set_min_persistent_entry_ttl(net.min_persistent_ttl);
    env.ledger().set_max_entry_ttl(net.max_entry_ttl);
    env.mock_all_auths();
    let id = register(&env);
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    call(&env, &id, "init", soroban_sdk::vec![&env, admin.into_val(&env)]);
    call(
        &env,
        &id,
        def.deposit_fn,
        soroban_sdk::vec![&env, user.into_val(&env), 100_i128.into_val(&env)],
    );

    let seq0 = env.ledger().sequence() as i64;
    let mut live_until = seq0 + ttl_of(&env, &id, &user);

    let mut days: Vec<u32> = CHECKPOINT_DAYS
        .iter()
        .chain(def.maintenance_days.iter())
        .copied()
        .collect();
    days.sort_unstable();
    days.dedup();

    let mut checkpoints = Vec::new();
    let mut archived_before = Vec::new();
    for d in days {
        let now = seq0 + d as i64 * DAY_IN_LEDGERS as i64;
        env.ledger().set_sequence_number(now as u32);

        if checkpoints_wanted(d) {
            // Entry'ye dokunmadan önce, kaydedilmiş live_until ile karşılaştır.
            let remaining = live_until - now;
            let status = if remaining < 0 {
                Status::Archived
            } else if remaining < warn_days as i64 * DAY_IN_LEDGERS as i64 {
                Status::AtRisk
            } else {
                Status::Ok
            };
            checkpoints.push(Checkpoint {
                day: d,
                remaining_ledgers: remaining,
                remaining_days: remaining as f64 / DAY_IN_LEDGERS as f64,
                status,
            });
        }

        if def.maintenance_days.contains(&d) {
            if live_until - now < 0 {
                archived_before.push(d); // gerçek ağda önce RestoreFootprint gerekirdi
            }
            call(&env, &id, "extend_ttl", soroban_sdk::vec![&env, user.into_val(&env)]);
            live_until = now + ttl_of(&env, &id, &user);
        }
    }

    ScenarioTtl {
        scenario: def.name,
        description: def.description,
        archived_before_maintenance_days: archived_before,
        checkpoints,
    }
}

fn checkpoints_wanted(d: u32) -> bool {
    CHECKPOINT_DAYS.contains(&d)
}

pub fn run_ttl_time_travel(register: impl Fn(&Env) -> Address, warn_days: u32, net: NetworkTtl) -> TtlReport {
    let scenarios = DEFS
        .iter()
        .map(|d| run_def(&register, d, warn_days, net))
        .collect();
    TtlReport {
        tool: "flightcheck-bench ttl",
        warn_days,
        ledgers_per_day_assumed: DAY_IN_LEDGERS,
        network_ttl: net,
        note: "Yerel test ortami suresi dolan entry'yi sessizce canlandirir; durum, kaydedilen live_until ile hesaplanir. Kesin dogrulama: RPC simulateTransaction (archived_soroban_entries veya restorePreamble).",
        scenarios,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> TtlReport {
        let wasm = std::fs::read("../../target/wasm32v1-none/release/demo_lab.wasm")
            .expect("önce `stellar contract build` çalıştır");
        run_ttl_time_travel(|env| env.register(wasm.as_slice(), ()), 7, TESTNET_TTL)
    }

    fn status(r: &TtlReport, scenario: &str, day: u32) -> Status {
        r.scenarios
            .iter()
            .find(|s| s.scenario == scenario)
            .and_then(|s| s.checkpoints.iter().find(|c| c.day == day))
            .unwrap_or_else(|| panic!("{scenario} gün {day} yok"))
            .status
    }

    #[test]
    fn forgotten_extend_ttl_is_flagged_early_and_archived_after_min_ttl() {
        let r = report();
        // Testnet min kalıcı TTL = 7 gün: 1. günde risk, 8. günde arşiv.
        assert_eq!(status(&r, "legacy_no_maintenance", 1), Status::AtRisk);
        assert_eq!(status(&r, "legacy_no_maintenance", 8), Status::Archived);
    }

    #[test]
    fn safe_deposit_without_keeper_dies_after_30_days() {
        let r = report();
        assert_eq!(status(&r, "safe_no_maintenance", 7), Status::Ok);
        assert_eq!(status(&r, "safe_no_maintenance", 31), Status::Archived);
    }

    #[test]
    fn keeper_that_runs_too_early_is_a_noop() {
        let r = report();
        let s = r.scenarios.iter().find(|s| s.scenario == "keeper_too_early_day20").unwrap();
        assert!(!s.archived_before_maintenance_days.is_empty());
    }

    #[test]
    fn keeper_every_25_days_stays_healthy_for_180_days() {
        let r = report();
        let s = r.scenarios.iter().find(|s| s.scenario == "keeper_every_25_days").unwrap();
        assert!(s.checkpoints.iter().all(|c| c.status == Status::Ok));
        assert!(s.archived_before_maintenance_days.is_empty());
    }
}
