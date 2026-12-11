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
//! DEMO / TESTNET ONLY: ağa bağlanmaz.

use crate::{collect, Resources};
use serde::Serialize;
use serde_json::Value;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Bytes, Env, IntoVal, String as SString, Symbol, Val, Vec as SVec};
use std::collections::HashMap;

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

pub fn run(wasm: &[u8], wasm_file: &str, spec: &Value) -> Result<GenericReport, String> {
    let scenarios = spec.get("scenarios").and_then(Value::as_array).ok_or("'scenarios' dizisi gerekli")?;
    if scenarios.is_empty() {
        return Err("'scenarios' boş".into());
    }
    let mut out = Vec::new();
    for sc in scenarios {
        let name = sc.get("function").and_then(Value::as_str).ok_or("senaryoda 'function' eksik")?.to_string();
        let env = Env::default();
        env.mock_all_auths();
        let mut names = Names::new();
        let id = match spec.get("constructor").and_then(Value::as_array) {
            Some(ctor) => {
                // Yapıcı argümanları için kontrat adresi henüz yok; "self" burada geçersizdir.
                let placeholder = Address::generate(&env);
                let mut args: SVec<Val> = SVec::new(&env);
                for a in ctor {
                    args.push_back(to_val(&env, a, &mut names, &placeholder).map_err(|e| format!("constructor: {e}"))?);
                }
                env.register(wasm, args)
            }
            None => env.register(wasm, ()),
        };
        for step in sc.get("setup").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
            invoke(&env, &id, step, &mut names, &name)?;
        }
        let call = sc.get("call").ok_or_else(|| format!("senaryo '{name}': 'call' eksik"))?;
        invoke(&env, &id, call, &mut names, &name)?;
        out.push(GenericScenarioReport { function: name, wasm: collect(&env) });
    }
    Ok(GenericReport {
        tool: "flightcheck-bench",
        sdk: "soroban-sdk 29.0.1 (host)",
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
}
