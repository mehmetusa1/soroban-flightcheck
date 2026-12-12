//! Genel senaryo modu: senaryolar bir JSON dosyasından gelir, kontrat herhangi bir WASM olabilir.
//!
//! Dosya biçimi:
//! {
//!   "constructor": [ <arg>, ... ],                       // isteğe bağlı
//!   "scenarios": [
//!     { "function": "deposit",                           // raporda görünen ad
//!       "setup": [ { "fn": "init", "args": [ <arg> ] } ], // ölçülmez
//!       "call":  { "fn": "deposit", "args": [ <arg>, <arg> ] } } // SON çağrı ölçülür
//!   ]
//! }
//! <arg> tek anahtarlı nesnedir: {"address":"ad"} (aynı ad = aynı adres), {"self":null}, {"i128":"100"},
//! {"u128":..}, {"i64":..}, {"u64":..}, {"i32":..}, {"u32":..}, {"bool":true}, {"symbol":"x"},
//! {"string":"x"}, {"bytes":"hex"}, {"vec":[<arg>..]}, {"void":null}.
//!
//! Karmaşık türler (#[contracttype]):
//!   {"struct": {"alan": <arg>, ..}}                          // alan adı sembolü anahtar olan map
//!   {"map": [ [<anahtar arg>, <değer arg>], .. ]}            // genel map
//!   {"enum": {"variant": "Ad", "values": [<arg>..]}}         // [Symbol(Ad), değerler..]; "values" isteğe bağlı
//!   {"contract": "ad"}                                       // yan kontratın (veya "main" = ölçülen kontratın) adresi
//!
//! Yan kontratlar (ölçülen kontrat başka bir kontratı çağırıyorsa):
//!   "contracts": [ { "name": "pool", "wasm": "yol/pool.wasm", "constructor": [<arg>..] } ]
//!   `wasm` yolu komutun çalıştığı klasöre göredir (CI'da depo kökü); mutlak yol ve `..` kabul edilmez.
//!   Yan kontratlar sırayla kaydedilir; yapıcı argümanları önceki yan kontratlara başvurabilir.
//!   Bir adım (setup veya call) `"on": "ad"` ile yan kontrat üzerinde çalıştırılır; varsayılan ölçülen kontrattır.
//! DEMO / TESTNET ONLY: ağa bağlanmaz.

use crate::{collect, Resources};
use serde::Serialize;
use serde_json::Value;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Bytes, Env, IntoVal, Map as SMap, String as SString, Symbol, Val, Vec as SVec};
use std::collections::HashMap;
use std::path::{Component, Path};

#[derive(Debug, Clone, Serialize)]
pub struct GenericScenarioReport {
    pub function: String,
    pub wasm: Resources,
}

#[derive(Debug, Clone, Serialize)]
pub struct GenericReport {
    pub tool: &'static str,
    pub sdk: &'static str,
    pub network_policy: &'static str,
    pub wasm_file: String,
    pub wasm_size_bytes: usize,
    pub scenarios: Vec<GenericScenarioReport>,
}

type Names = HashMap<String, Address>;

/// Yan kontrat adresleri `Names` içinde bu önekle saklanır; {"address":"contract:.."} ile çakışmasın diye reddedilir.
const CONTRACT_PREFIX: &str = "contract:";

/// Soroban sembolü: en çok 32 karakter, yalnızca [A-Za-z0-9_] (aksi hâlde Symbol::new panik eder).
fn valid_symbol(s: &str) -> bool {
    !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn int<T: std::str::FromStr>(v: &Value, what: &str) -> Result<T, String> {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => return Err(format!("{what}: sayı veya metin bekleniyor")),
    };
    s.parse::<T>().map_err(|_| format!("{what}: geçersiz sayı '{s}'"))
}

fn hex_bytes(s: &str) -> Result<Vec<u8>, String> {
    if s.len() % 2 != 0 {
        return Err("bytes: çift uzunlukta hex bekleniyor".into());
    }
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).map_err(|_| "bytes: geçersiz hex".to_string())).collect()
}

pub fn to_val(env: &Env, v: &Value, names: &mut Names, me: &Address) -> Result<Val, String> {
    let obj = v.as_object().filter(|o| o.len() == 1).ok_or("argüman tek anahtarlı nesne olmalı, örn. {\"i128\":\"100\"}")?;
    let (kind, val) = obj.iter().next().unwrap();
    Ok(match kind.as_str() {
        "address" => {
            let name = val.as_str().ok_or("address: ad (metin) bekleniyor")?;
            if name.starts_with(CONTRACT_PREFIX) {
                return Err(format!("address: '{CONTRACT_PREFIX}' ile başlayan ad ayrılmıştır; yan kontrat için {{\"contract\":\"ad\"}} kullanın"));
            }
            names.entry(name.to_string()).or_insert_with(|| Address::generate(env)).clone().into_val(env)
        }
        "self" => me.clone().into_val(env),
        "i128" => int::<i128>(val, "i128")?.into_val(env),
        "u128" => int::<u128>(val, "u128")?.into_val(env),
        "i64" => int::<i64>(val, "i64")?.into_val(env),
        "u64" => int::<u64>(val, "u64")?.into_val(env),
        "i32" => int::<i32>(val, "i32")?.into_val(env),
        "u32" => int::<u32>(val, "u32")?.into_val(env),
        "bool" => val.as_bool().ok_or("bool: true/false bekleniyor")?.into_val(env),
        "symbol" => Symbol::new(env, val.as_str().ok_or("symbol: metin bekleniyor")?).into_val(env),
        "string" => SString::from_str(env, val.as_str().ok_or("string: metin bekleniyor")?).into_val(env),
        "bytes" => Bytes::from_slice(env, &hex_bytes(val.as_str().ok_or("bytes: hex metin bekleniyor")?)?).into_val(env),
        "vec" => {
            let mut out: SVec<Val> = SVec::new(env);
            for item in val.as_array().ok_or("vec: dizi bekleniyor")? {
                out.push_back(to_val(env, item, names, me)?);
            }
            out.into_val(env)
        }
        "void" => ().into_val(env),
        "struct" => {
            let fields = val.as_object().ok_or("struct: {\"alan\": <arg>, ..} nesnesi bekleniyor")?;
            let mut m: SMap<Symbol, Val> = SMap::new(env);
            for (k, fv) in fields {
                if !valid_symbol(k) {
                    return Err(format!("struct: geçersiz alan adı '{k}' (en çok 32 karakter, yalnızca harf/rakam/_)"));
                }
                m.set(Symbol::new(env, k), to_val(env, fv, names, me)?);
            }
            m.into_val(env)
        }
        "map" => {
            let pairs = val.as_array().ok_or("map: [[anahtar, değer], ..] dizisi bekleniyor")?;
            let mut m: SMap<Val, Val> = SMap::new(env);
            for p in pairs {
                let kv = p.as_array().filter(|a| a.len() == 2).ok_or("map: her öğe [anahtar, değer] çifti olmalı")?;
                m.set(to_val(env, &kv[0], names, me)?, to_val(env, &kv[1], names, me)?);
            }
            m.into_val(env)
        }
        "enum" => {
            let o = val.as_object().ok_or("enum: {\"variant\": \"Ad\", \"values\": [..]} nesnesi bekleniyor")?;
            let variant = o.get("variant").and_then(Value::as_str).ok_or("enum: 'variant' (metin) eksik")?;
            if !valid_symbol(variant) {
                return Err(format!("enum: geçersiz varyant adı '{variant}' (en çok 32 karakter, yalnızca harf/rakam/_)"));
            }
            let mut out: SVec<Val> = SVec::new(env);
            out.push_back(Symbol::new(env, variant).into_val(env));
            if let Some(values) = o.get("values") {
                for item in values.as_array().ok_or("enum: 'values' dizi olmalı")? {
                    out.push_back(to_val(env, item, names, me)?);
                }
            }
            out.into_val(env)
        }
        "contract" => {
            let name = val.as_str().ok_or("contract: ad (metin) bekleniyor")?;
            names
                .get(&format!("{CONTRACT_PREFIX}{name}"))
                .ok_or_else(|| format!("contract: bilinmeyen kontrat '{name}' ('contracts' bölümünde tanımlayın; ölçülen kontrat için \"main\")"))?
                .clone()
                .into_val(env)
        }
        other => return Err(format!("bilinmeyen argüman türü '{other}'")),
    })
}

fn args_of(env: &Env, call: &Value, names: &mut Names, me: &Address) -> Result<(String, SVec<Val>), String> {
    let f = call.get("fn").and_then(Value::as_str).ok_or("çağrıda 'fn' eksik")?.to_string();
    let mut args: SVec<Val> = SVec::new(env);
    for a in call.get("args").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        args.push_back(to_val(env, a, names, me)?);
    }
    Ok((f, args))
}

fn invoke(env: &Env, id: &Address, call: &Value, names: &mut Names, scenario: &str) -> Result<(), String> {
    let (f, args) = args_of(env, call, names, id)?;
    env.try_invoke_contract::<Val, soroban_sdk::Error>(id, &Symbol::new(env, &f), args)
        .map(|_| ())
        .map_err(|e| format!("senaryo '{scenario}': {f} çağrısı başarısız: {e:?}"))
}

/// Yan kontrat tanımı: (ad, wasm baytları, yapıcı argümanları).
struct SideContract {
    name: String,
    wasm: Vec<u8>,
    constructor: Option<Vec<Value>>,
}

/// `wasm` yolunu `base` klasörüne göre çözer; mutlak yol ve `..` reddedilir.
fn safe_join(base: &Path, rel: &str) -> Result<std::path::PathBuf, String> {
    let p = Path::new(rel);
    if p.is_absolute() || p.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("yan kontrat yolu '{rel}' geçersiz: yalnızca çalışma klasörü ve altı kullanılabilir (mutlak yol ve '..' kabul edilmez)"));
    }
    Ok(base.join(p))
}

fn load_side_contracts(spec: &Value, base_dir: Option<&Path>) -> Result<Vec<SideContract>, String> {
    let Some(list) = spec.get("contracts") else { return Ok(Vec::new()) };
    let list = list.as_array().ok_or("'contracts' dizi olmalı")?;
    let base = base_dir.ok_or("'contracts' için yolların çözüleceği klasör gerekli (--scenarios ile çalıştırın)")?;
    let mut out: Vec<SideContract> = Vec::new();
    for c in list {
        let name = c.get("name").and_then(Value::as_str).ok_or("yan kontratta 'name' eksik")?.to_string();
        if name == "main" || !valid_symbol(&name) {
            return Err(format!("yan kontrat adı '{name}' geçersiz ('main' ayrılmıştır; harf/rakam/_ kullanın)"));
        }
        if out.iter().any(|s| s.name == name) {
            return Err(format!("yan kontrat '{name}' birden fazla kez tanımlı"));
        }
        let rel = c.get("wasm").and_then(Value::as_str).ok_or_else(|| format!("yan kontrat '{name}': 'wasm' eksik"))?;
        let path = safe_join(base, rel)?;
        let wasm = std::fs::read(&path).map_err(|e| format!("yan kontrat '{name}': {} okunamadı: {e}", path.display()))?;
        let constructor = match c.get("constructor") {
            None => None,
            Some(v) => Some(v.as_array().ok_or_else(|| format!("yan kontrat '{name}': 'constructor' dizi olmalı"))?.clone()),
        };
        out.push(SideContract { name, wasm, constructor });
    }
    Ok(out)
}

fn register(env: &Env, wasm: &[u8], ctor: Option<&Vec<Value>>, names: &mut Names, who: &str) -> Result<Address, String> {
    Ok(match ctor {
        Some(ctor) => {
            // Yapıcı argümanları için kontrat adresi henüz yok; "self" burada geçersizdir.
            let placeholder = Address::generate(env);
            let mut args: SVec<Val> = SVec::new(env);
            for a in ctor {
                args.push_back(to_val(env, a, names, &placeholder).map_err(|e| format!("{who} constructor: {e}"))?);
            }
            env.register(wasm, args)
        }
        None => env.register(wasm, ()),
    })
}

/// Adımın hedefini seçer: `"on"` yoksa ölçülen kontrat, varsa yan kontrat.
fn target(step: &Value, names: &Names, main: &Address) -> Result<Address, String> {
    match step.get("on") {
        None => Ok(main.clone()),
        Some(v) => {
            let n = v.as_str().ok_or("'on' ad (metin) olmalı")?;
            names.get(&format!("{CONTRACT_PREFIX}{n}")).cloned().ok_or_else(|| format!("'on': bilinmeyen kontrat '{n}'"))
        }
    }
}

pub fn run(wasm: &[u8], wasm_file: &str, spec: &Value) -> Result<GenericReport, String> {
    run_in(wasm, wasm_file, spec, None)
}

/// `base_dir`: yan kontrat wasm yollarının çözüleceği klasör (komut satırında çalışma klasörü).
pub fn run_in(wasm: &[u8], wasm_file: &str, spec: &Value, base_dir: Option<&Path>) -> Result<GenericReport, String> {
    let side = load_side_contracts(spec, base_dir)?;
    let scenarios = spec.get("scenarios").and_then(Value::as_array).ok_or("'scenarios' dizisi gerekli")?;
    if scenarios.is_empty() {
        return Err("'scenarios' boş".into());
    }
    let mut out = Vec::new();
    for sc in scenarios {
        let name = sc.get("function").and_then(Value::as_str).ok_or("senaryoda 'function' eksik")?.to_string();
        let env = Env::default();
        // Yan kontrat varsa onun içindeki require_auth çağrıları kök olmayan yetkidir (gerçek işlemde yetki ağacı kapsar);
        // yan kontrat yoksa davranış eskisiyle aynı kalır.
        if side.is_empty() { env.mock_all_auths(); } else { env.mock_all_auths_allowing_non_root_auth(); }
        let mut names = Names::new();
        for sc_c in &side {
            let sid = register(&env, &sc_c.wasm, sc_c.constructor.as_ref(), &mut names, &sc_c.name)?;
            names.insert(format!("{CONTRACT_PREFIX}{}", sc_c.name), sid);
        }
        let id = register(&env, wasm, spec.get("constructor").and_then(Value::as_array), &mut names, "")?;
        names.insert(format!("{CONTRACT_PREFIX}main"), id.clone());
        for step in sc.get("setup").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
            let t = target(step, &names, &id)?;
            invoke(&env, &t, step, &mut names, &name)?;
        }
        let call = sc.get("call").ok_or_else(|| format!("senaryo '{name}': 'call' eksik"))?;
        let t = target(call, &names, &id)?;
        invoke(&env, &t, call, &mut names, &name)?;
        out.push(GenericScenarioReport { function: name, wasm: collect(&env) });
    }
    Ok(GenericReport {
        tool: "flightcheck-bench",
        sdk: "soroban-sdk 30.0.0 (host)",
        network_policy: "local-only (no network access)",
        wasm_file: wasm_file.to_string(),
        wasm_size_bytes: wasm.len(),
        scenarios: out,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conv(v: Value) -> Result<Val, String> {
        let env = Env::default();
        let me = Address::generate(&env);
        to_val(&env, &v, &mut Names::new(), &me)
    }

    #[test]
    fn valid_argument_kinds_convert() {
        for v in [
            json!({"i128":"100"}), json!({"u128":"5"}), json!({"i64":-3}), json!({"u64":"7"}),
            json!({"i32":1}), json!({"u32":2}), json!({"bool":true}), json!({"symbol":"x"}),
            json!({"string":"hello"}), json!({"bytes":"00ff"}), json!({"void":null}), json!({"self":null}),
            json!({"vec":[{"i128":"1"},{"u32":2}]}),
        ] {
            assert!(conv(v.clone()).is_ok(), "{v}");
        }
    }

    #[test]
    fn malformed_arguments_give_clear_errors() {
        assert!(conv(json!({"nope": 1})).unwrap_err().contains("bilinmeyen"));
        assert!(conv(json!({"i128":"abc"})).unwrap_err().contains("geçersiz sayı"));
        assert!(conv(json!({"bytes":"abc"})).unwrap_err().contains("çift uzunlukta"));
        assert!(conv(json!({"bytes":"zz"})).unwrap_err().contains("geçersiz hex"));
        assert!(conv(json!({"i128":"1","u32":2})).is_err()); // tek anahtar kuralı
        assert!(conv(json!(5)).is_err());
    }

    #[test]
    fn same_name_gives_same_address_and_different_names_differ() {
        let env = Env::default();
        let me = Address::generate(&env);
        let mut names = Names::new();
        let a1 = to_val(&env, &json!({"address":"u"}), &mut names, &me).unwrap();
        let a2 = to_val(&env, &json!({"address":"u"}), &mut names, &me).unwrap();
        let b = to_val(&env, &json!({"address":"v"}), &mut names, &me).unwrap();
        let (a1, a2, b): (Address, Address, Address) = (
            soroban_sdk::FromVal::from_val(&env, &a1), soroban_sdk::FromVal::from_val(&env, &a2), soroban_sdk::FromVal::from_val(&env, &b));
        assert_eq!(a1, a2);
        assert_ne!(a1, b);
    }

    #[test]
    fn empty_or_missing_scenarios_are_rejected() {
        assert!(run(&[], "x", &json!({})).is_err());
        assert!(run(&[], "x", &json!({"scenarios": []})).is_err());
    }

    // ---- complex arguments and side contracts (use the built test WASMs) ----

    const WASM_DIR: &str = "../../target/wasm32v1-none/release";
    const ROOT: &str = "../..";

    fn wasm(name: &str) -> Vec<u8> {
        std::fs::read(format!("{WASM_DIR}/{name}.wasm")).expect("run `stellar contract build` first")
    }

    /// Registers arg_lab and calls `f` with arguments built by `to_val`.
    fn arg_lab_call(f: &str, args: Vec<Value>) -> Result<u32, String> {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(wasm("arg_lab").as_slice(), ());
        let mut names = Names::new();
        let mut a: SVec<Val> = SVec::new(&env);
        for v in &args {
            a.push_back(to_val(&env, v, &mut names, &id)?);
        }
        match env.try_invoke_contract::<Val, soroban_sdk::Error>(&id, &Symbol::new(&env, f), a) {
            Ok(Ok(v)) => Ok(u32::try_from_val(&env, &v).unwrap_or(0)),
            other => Err(format!("{other:?}")),
        }
    }
    use soroban_sdk::TryFromVal;

    #[test]
    fn map_struct_and_enum_arguments_match_the_contract_encoding() {
        let votes = json!({"map": [[{"symbol":"alice"},{"u32":2}], [{"symbol":"bob"},{"u32":3}]]});
        assert_eq!(arg_lab_call("tally", vec![votes]), Ok(5));
        assert_eq!(arg_lab_call("act", vec![json!({"enum":{"variant":"Ping"}})]), Ok(1));
        assert_eq!(arg_lab_call("act", vec![json!({"enum":{"variant":"Add","values":[{"u32":1},{"u32":2}]}})]), Ok(3));
        assert_eq!(arg_lab_call("act", vec![json!({"enum":{"variant":"Name","values":[{"string":"abcd"}]}})]), Ok(4));
        let cfg = json!({"struct":{"limit":{"i128":"100"},"owner":{"address":"o"},"label":{"string":"x"}}});
        assert!(arg_lab_call("set_config", vec![cfg]).is_ok());
        // wrong shapes are rejected by the contract, not silently accepted
        assert!(arg_lab_call("act", vec![json!({"enum":{"variant":"Nope"}})]).is_err());
        assert!(arg_lab_call("set_config", vec![json!({"struct":{"limit":{"i128":"1"}}})]).is_err());
    }

    #[test]
    fn complex_argument_errors_are_clear() {
        assert!(conv(json!({"struct": 1})).unwrap_err().contains("struct"));
        assert!(conv(json!({"struct": {"bad name": {"u32":1}}})).unwrap_err().contains("geçersiz alan adı"));
        assert!(conv(json!({"map": [[{"u32":1}]]})).unwrap_err().contains("çifti"));
        assert!(conv(json!({"map": 3})).unwrap_err().contains("map"));
        assert!(conv(json!({"enum": {}})).unwrap_err().contains("variant"));
        assert!(conv(json!({"enum": {"variant": "x y"}})).unwrap_err().contains("geçersiz varyant"));
        assert!(conv(json!({"enum": {"variant": "A", "values": 1}})).unwrap_err().contains("values"));
        assert!(conv(json!({"contract": "pool"})).unwrap_err().contains("bilinmeyen kontrat"));
        assert!(conv(json!({"address": "contract:pool"})).unwrap_err().contains("ayrılmıştır"));
    }

    fn side_spec(setup_init: bool, amount: &str, last: Value) -> Value {
        let setup = if setup_init { json!([{"on":"pool","fn":"init","args":[{"address":"admin"}]}]) } else { json!([]) };
        json!({
            "contracts": [{"name":"pool","wasm":"target/wasm32v1-none/release/demo_lab.wasm"}],
            "scenarios": [
                {"function":"relay","setup":setup,
                 "call":{"fn":"relay","args":[{"contract":"pool"},{"address":"user"},{"i128":amount}]}},
                {"function":"direct","setup":setup,"call":last}
            ]
        })
    }

    #[test]
    fn side_contract_is_called_and_its_cost_is_measured() {
        let spec = side_spec(true, "100", json!({"on":"pool","fn":"deposit","args":[{"address":"user"},{"i128":"100"}]}));
        let r = run_in(&wasm("arg_lab"), "arg_lab.wasm", &spec, Some(Path::new(ROOT))).expect("scenarios run");
        let relay = r.scenarios.iter().find(|s| s.function == "relay").unwrap().wasm.instructions;
        let direct = r.scenarios.iter().find(|s| s.function == "direct").unwrap().wasm.instructions;
        // relaying costs the deposit itself plus the extra hop
        assert!(relay > direct, "relay {relay} should cost more than direct deposit {direct}");
        // a failing nested call (invalid amount) makes the whole scenario fail: the side contract really runs
        let bad = side_spec(true, "-5", json!({"on":"pool","fn":"deposit","args":[{"address":"user"},{"i128":"100"}]}));
        assert!(run_in(&wasm("arg_lab"), "arg_lab.wasm", &bad, Some(Path::new(ROOT))).is_err());
    }

    #[test]
    fn side_contract_definitions_are_validated() {
        let w = wasm("arg_lab");
        let base = Some(Path::new(ROOT));
        let sc = json!([{"function":"f","call":{"fn":"tally","args":[{"map":[]}]}}]);
        let with = |contracts: Value| json!({"contracts": contracts, "scenarios": sc.clone()});
        let err = |spec: Value, base: Option<&Path>| run_in(&w, "x", &spec, base).unwrap_err();
        assert!(err(with(json!([{"name":"p","wasm":"/etc/passwd"}])), base).contains("geçersiz"));
        assert!(err(with(json!([{"name":"p","wasm":"../x.wasm"}])), base).contains("geçersiz"));
        assert!(err(with(json!([{"name":"main","wasm":"a.wasm"}])), base).contains("ayrılmıştır"));
        assert!(err(with(json!([{"wasm":"a.wasm"}])), base).contains("'name'"));
        assert!(err(with(json!([{"name":"p"}])), base).contains("'wasm'"));
        assert!(err(with(json!([{"name":"p","wasm":"nope.wasm"}])), base).contains("okunamadı"));
        assert!(err(with(json!({})), base).contains("dizi"));
        assert!(err(with(json!([{"name":"p","wasm":"target/wasm32v1-none/release/demo_lab.wasm"}])), None).contains("klasör"));
        let dup = json!([{"name":"p","wasm":"target/wasm32v1-none/release/demo_lab.wasm"},{"name":"p","wasm":"target/wasm32v1-none/release/demo_lab.wasm"}]);
        assert!(err(with(dup), base).contains("birden fazla"));
        // unknown step target
        let bad_on = json!({"scenarios":[{"function":"f","call":{"on":"ghost","fn":"x"}}]});
        assert!(err(bad_on, base).contains("bilinmeyen kontrat"));
    }
}
