//! PQ ve Ed25519 kontrat hesabının GERÇEK WASM üzerinden doğrulama maliyetini ölçer ve JSON basar.
//! Kullanım: cargo run -q -p measure --release -- <pq.wasm> <ed25519.wasm>
//! Not: yalnızca talimat ve bellek raporlanır; yerel ücret tahmini yanıltıcıdır (RPC'den alınmalı).
use ed25519_dalek::{Signer, SigningKey as EdKey};
use ml_dsa::{signature::Keypair, MlDsa65, SigningKey};
use soroban_sdk::{vec, Address, BytesN, Env, IntoVal, Symbol, Val, Vec};
use std::fs;

const CONTEXT: &[u8] = b"flightcheck-pq-lab:v1";
const TX_CPU_LIMIT: u64 = 400_000_000; // testnet, işlem başına (ağdan okunmalıdır)

fn run(env: &Env, wasm: &[u8], init: Val, verify_args: Vec<Val>) -> (u64, u64) {
    let id: Address = env.register(wasm, ());
    let _: Val = env.invoke_contract(&id, &Symbol::new(env, "init"), vec![env, init]);
    let _: Val = env.invoke_contract(&id, &Symbol::new(env, "verify"), verify_args);
    let r = env.cost_estimate().resources();
    (r.instructions as u64, r.mem_bytes as u64)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `gen`: testnet demosu için sabit TEST anahtarlarından açık anahtar + imza üretir (gizli anahtar yazdırılmaz).
fn gen() {
    let payload = [7u8; 32];
    let sk = SigningKey::<MlDsa65>::from_seed(&Default::default());
    let pk = sk.verifying_key().encode();
    let sig = sk.expanded_key().sign_deterministic(&payload, CONTEXT).unwrap().encode();
    let mut bad = sig.to_vec();
    bad[100] ^= 1;
    let ek = EdKey::from_bytes(&[3u8; 32]);
    let esig = ek.sign(&payload).to_bytes();
    let mut ebad = esig;
    ebad[10] ^= 1;
    println!("{{\"payload\":\"{}\",\"pq_pk\":\"{}\",\"pq_sig\":\"{}\",\"pq_sig_bad\":\"{}\",\"ed_pk\":\"{}\",\"ed_sig\":\"{}\",\"ed_sig_bad\":\"{}\"}}",
        hex(&payload), hex(&pk), hex(&sig), hex(&bad), hex(ek.verifying_key().as_bytes()), hex(&esig), hex(&ebad));
}

fn main() {
    let a: std::vec::Vec<String> = std::env::args().collect();
    if a.get(1).map(String::as_str) == Some("gen") {
        return gen();
    }
    // `host-verify <pk hex> <mesaj hex> <imza hex>`: Soroban HOST fonksiyonu (CAP-87) imzayı kabul ediyor mu? (OpenSSL çapraz kontrolü için)
    if a.get(1).map(String::as_str) == Some("host-verify") {
        let d = |h: &str| -> std::vec::Vec<u8> { (0..h.len() / 2).map(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap()).collect() };
        let (pk, msg, sig) = (d(&a[2]), d(&a[3]), d(&a[4]));
        let env = Env::default();
        let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.crypto().ml_dsa_65_verify(
                &BytesN::from_array(&env, pk.as_slice().try_into().unwrap()),
                &soroban_sdk::Bytes::from_slice(&env, &msg),
                &BytesN::from_array(&env, sig.as_slice().try_into().unwrap()),
                &soroban_sdk::Bytes::from_slice(&env, CONTEXT),
            )
        }))
        .is_ok();
        println!("{}", if ok { "ACCEPTED" } else { "REJECTED" });
        return;
    }
    // `sign-pq <32 bayt hex>` / `sign-ed <32 bayt hex>`: sabit TEST anahtarıyla yetki yükünü imzalar (testnet demosu).
    if let (Some(mode), Some(h)) = (a.get(1), a.get(2)) {
        let payload: std::vec::Vec<u8> = (0..h.len() / 2).map(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap()).collect();
        assert_eq!(payload.len(), 32, "yük 32 bayt olmalı");
        match mode.as_str() {
            "sign-pq" => {
                let sk = SigningKey::<MlDsa65>::from_seed(&Default::default());
                println!("{}", hex(&sk.expanded_key().sign_deterministic(&payload, CONTEXT).unwrap().encode()));
                return;
            }
            "sign-ed" => {
                println!("{}", hex(&EdKey::from_bytes(&[3u8; 32]).sign(&payload).to_bytes()));
                return;
            }
            _ => {}
        }
    }
    let (pq, ed) = (fs::read(&a[1]).unwrap(), fs::read(&a[2]).unwrap());
    let payload = [7u8; 32];

    // ML-DSA-65
    let env = Env::default();
    let sk = SigningKey::<MlDsa65>::from_seed(&Default::default());
    let pk: [u8; 1952] = sk.verifying_key().encode().as_slice().try_into().unwrap();
    let sig: [u8; 3309] = sk.expanded_key().sign_deterministic(&payload, CONTEXT).unwrap().encode().as_slice().try_into().unwrap();
    let (pq_cpu, pq_mem) = run(
        &env, &pq,
        BytesN::from_array(&env, &pk).into_val(&env),
        vec![&env, BytesN::from_array(&env, &payload).into_val(&env), BytesN::from_array(&env, &sig).into_val(&env)],
    );

    // Ed25519
    let env = Env::default();
    let ek = EdKey::from_bytes(&[3u8; 32]);
    let esig = ek.sign(&payload).to_bytes();
    let (ed_cpu, ed_mem) = run(
        &env, &ed,
        BytesN::from_array(&env, ek.verifying_key().as_bytes()).into_val(&env),
        vec![&env, BytesN::from_array(&env, &payload).into_val(&env), BytesN::from_array(&env, &esig).into_val(&env)],
    );

    let pct = |x: u64| (x as f64 / TX_CPU_LIMIT as f64 * 10000.0).round() / 100.0;
    println!("{{");
    println!("  \"note\": \"yerel WASM ölçümü; RPC ~130-150k talimat daha yüksek çıkar; DEMO/TESTNET\",");
    println!("  \"tx_cpu_limit\": {TX_CPU_LIMIT},");
    println!("  \"ml_dsa_65\": {{ \"instructions\": {pq_cpu}, \"mem_bytes\": {pq_mem}, \"percent_of_tx_limit\": {}, \"wasm_bytes\": {}, \"public_key_bytes\": 1952, \"signature_bytes\": 3309 }},", pct(pq_cpu), pq.len());
    println!("  \"ed25519\":   {{ \"instructions\": {ed_cpu}, \"mem_bytes\": {ed_mem}, \"percent_of_tx_limit\": {}, \"wasm_bytes\": {}, \"public_key_bytes\": 32, \"signature_bytes\": 64 }},", pct(ed_cpu), ed.len());
    println!("  \"ratio_pq_over_ed25519\": {:.2}", pq_cpu as f64 / ed_cpu as f64);
    println!("}}");
}
