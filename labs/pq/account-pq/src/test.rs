extern crate std;
use super::*;
use ml_dsa::{signature::Keypair, MlDsa65, SigningKey};
use soroban_sdk::{Env, Bytes};

fn keys() -> (std::vec::Vec<u8>, SigningKey<MlDsa65>) {
    let sk = SigningKey::<MlDsa65>::from_seed(&Default::default());
    (sk.verifying_key().encode().to_vec(), sk)
}

fn sign(sk: &SigningKey<MlDsa65>, msg: &[u8], ctx: &[u8]) -> [u8; 3309] {
    let sig = sk.expanded_key().sign_deterministic(msg, ctx).unwrap();
    let mut out = [0u8; 3309];
    out.copy_from_slice(&sig.encode());
    out
}

#[test]
fn valid_signature_is_accepted_and_tampered_or_wrong_context_is_rejected() {
    let env = Env::default();
    let id = env.register(PqAccount, ());
    let client = PqAccountClient::new(&env, &id);
    let (pk, sk) = keys();
    client.init(&BytesN::from_array(&env, pk.as_slice().try_into().unwrap()));

    let payload = [7u8; 32];
    let good = sign(&sk, &payload, CONTEXT);
    client.verify(&BytesN::from_array(&env, &payload), &BytesN::from_array(&env, &good));

    let mut bad = good;
    bad[100] ^= 1; // tek bit
    assert!(client.try_verify(&BytesN::from_array(&env, &payload), &BytesN::from_array(&env, &bad)).is_err());

    let other_ctx = sign(&sk, &payload, b"baska-uygulama");
    assert!(client.try_verify(&BytesN::from_array(&env, &payload), &BytesN::from_array(&env, &other_ctx)).is_err());

    let other_payload = [8u8; 32];
    assert!(client.try_verify(&BytesN::from_array(&env, &other_payload), &BytesN::from_array(&env, &good)).is_err());
    let _ = Bytes::new(&env);
}

#[test]
fn init_twice_fails() {
    let env = Env::default();
    let id = env.register(PqAccount, ());
    let client = PqAccountClient::new(&env, &id);
    let (pk, _) = keys();
    let pk = BytesN::from_array(&env, pk.as_slice().try_into().unwrap());
    client.init(&pk);
    assert!(client.try_init(&pk).is_err());
}
