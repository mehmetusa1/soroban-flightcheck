//! flightcheck-bench: derlenmiş WASM üzerinden Soroban kaynak maliyeti ölçümü.
//!
//! Neden WASM? Native Rust testinde kontrat makine kodu olarak koşar; WASM VM
//! örnekleme/çalıştırma maliyetleri ölçüme girmez. Aynı senaryoyu hem native
//! hem WASM olarak koşup ikisini yan yana raporlarız.
//!
//! DEMO / TESTNET ONLY. Bu crate ağa bağlanmaz; yerel test host'unda çalışır.

use serde::Serialize;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Env, IntoVal, Symbol, Val, Vec as SVec};

pub mod generic;
pub mod ttl;

/// Tek bir çağrının ölçülen kaynakları (soroban-env-host InvocationResources).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Resources {
    pub instructions: i64,
    pub mem_bytes: i64,
    pub disk_read_entries: u32,
    pub memory_read_entries: u32,
    pub write_entries: u32,
    pub disk_read_bytes: u32,
    pub write_bytes: u32,
    pub contract_events_size_bytes: u32,
    pub persistent_rent_ledger_bytes: i64,
    pub persistent_entry_rent_bumps: u32,
    /// Tahmini toplam ücret (stroop). Fee oranları SDK içindeki sabit bir
    /// anlık görüntüden gelir; canlı ağdan sapabilir.
    pub fee_estimate_stroops: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScenarioReport {
    pub function: &'static str,
    pub native: Resources,
    pub wasm: Resources,
}

#[derive(Debug, Clone, Serialize)]
pub struct BenchReport {
    pub tool: &'static str,
    pub sdk: &'static str,
    pub network_policy: &'static str,
    pub wasm_file: String,
    pub wasm_size_bytes: usize,
    pub scenarios: Vec<ScenarioReport>,
}

/// Senaryo: kendi kurulumunu yapar; SON çağrısı ölçülen çağrıdır.
pub type Scenario = fn(&Env, &Address);

pub const SCENARIOS: &[(&str, Scenario)] = &[
    ("init", s_init),
    ("deposit", s_deposit),
    ("deposit_legacy", s_deposit_legacy),
    ("withdraw", s_withdraw),
    ("extend_ttl", s_extend_ttl),
    ("balance", s_balance),
];

fn call(env: &Env, id: &Address, func: &str, args: SVec<Val>) {
    let _: Val = env.invoke_contract(id, &Symbol::new(env, func), args);
}

fn s_init(env: &Env, id: &Address) {
    let admin = Address::generate(env);
    call(env, id, "init", soroban_sdk::vec![env, admin.into_val(env)]);
}

fn init_then(env: &Env, id: &Address) {
    s_init(env, id);
}

fn s_deposit(env: &Env, id: &Address) {
    init_then(env, id);
    let user = Address::generate(env);
    call(env, id, "deposit", soroban_sdk::vec![env, user.into_val(env), 100_i128.into_val(env)]);
}

fn s_deposit_legacy(env: &Env, id: &Address) {
    init_then(env, id);
    let user = Address::generate(env);
    call(env, id, "deposit_legacy", soroban_sdk::vec![env, user.into_val(env), 100_i128.into_val(env)]);
}

fn s_withdraw(env: &Env, id: &Address) {
    init_then(env, id);
    let user = Address::generate(env);
    call(env, id, "deposit", soroban_sdk::vec![env, user.into_val(env), 100_i128.into_val(env)]);
    call(env, id, "withdraw", soroban_sdk::vec![env, user.into_val(env), 40_i128.into_val(env)]);
}

fn s_extend_ttl(env: &Env, id: &Address) {
    init_then(env, id);
    let user = Address::generate(env);
    call(env, id, "deposit", soroban_sdk::vec![env, user.into_val(env), 100_i128.into_val(env)]);
    call(env, id, "extend_ttl", soroban_sdk::vec![env, user.into_val(env)]);
}

fn s_balance(env: &Env, id: &Address) {
    init_then(env, id);
    let user = Address::generate(env);
    call(env, id, "deposit", soroban_sdk::vec![env, user.into_val(env), 100_i128.into_val(env)]);
    call(env, id, "balance", soroban_sdk::vec![env, user.into_val(env)]);
}

/// Yeni bir Env açar, `register` closure'ı ile kontratı kaydeder, senaryoyu
/// çalıştırır ve SON üst düzey çağrının kaynaklarını döndürür.
pub fn measure(register: impl Fn(&Env) -> Address, scenario: Scenario) -> Resources {
    let env = Env::default();
    env.mock_all_auths();
    let id = register(&env);
    scenario(&env, &id);
    collect(&env)
}

/// Env üzerindeki SON üst düzey çağrının kaynaklarını toplar.
pub fn collect(env: &Env) -> Resources {
    let r = env.cost_estimate().resources();
    let fee = env.cost_estimate().fee();
    Resources {
        instructions: r.instructions,
        mem_bytes: r.mem_bytes,
        disk_read_entries: r.disk_read_entries,
        memory_read_entries: r.memory_read_entries,
        write_entries: r.write_entries,
        disk_read_bytes: r.disk_read_bytes,
        write_bytes: r.write_bytes,
        contract_events_size_bytes: r.contract_events_size_bytes,
        persistent_rent_ledger_bytes: r.persistent_rent_ledger_bytes,
        persistent_entry_rent_bumps: r.persistent_entry_rent_bumps,
        fee_estimate_stroops: fee.total,
    }
}

/// Tüm senaryoları hem native (demo-lab rlib) hem de verilen WASM ile ölçer.
pub fn run_demo_lab(wasm: &[u8], wasm_file: &str) -> BenchReport {
    let scenarios = SCENARIOS
        .iter()
        .map(|(name, sc)| ScenarioReport {
            function: name,
            native: measure(|env| env.register(demo_lab::DemoLab, ()), *sc),
            wasm: measure(|env| env.register(wasm, ()), *sc),
        })
        .collect();
    BenchReport {
        tool: "flightcheck-bench",
        sdk: "soroban-sdk 30.0.0",
        network_policy: "testnet/local only (no network access performed)",
        wasm_file: wasm_file.to_string(),
        wasm_size_bytes: wasm.len(),
        scenarios,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_costs_more_than_native_for_every_scenario() {
        let wasm = std::fs::read("../../target/wasm32v1-none/release/demo_lab.wasm")
            .expect("önce `stellar contract build` çalıştır");
        let report = run_demo_lab(&wasm, "demo_lab.wasm");
        assert_eq!(report.scenarios.len(), SCENARIOS.len());
        for s in &report.scenarios {
            assert!(
                s.wasm.instructions > s.native.instructions,
                "{}: wasm {} <= native {}",
                s.function, s.wasm.instructions, s.native.instructions
            );
        }
    }
}
