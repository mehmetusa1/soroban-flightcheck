extern crate std;
use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::Env;

#[test]
fn valid_signature_is_accepted_and_tampered_is_rejected() {
    let env = Env::default();
    let id = env.register(EdAccount, ());
    let client = EdAccountClient::new(&env, &id);
    let sk = SigningKey::from_bytes(&[3u8; 32]);
    client.init(&BytesN::from_array(&env, sk.verifying_key().as_bytes()));

    let payload = [7u8; 32];
    let sig = sk.sign(&payload).to_bytes();
    client.verify(&BytesN::from_array(&env, &payload), &BytesN::from_array(&env, &sig));

    let mut bad = sig;
    bad[10] ^= 1;
    assert!(client.try_verify(&BytesN::from_array(&env, &payload), &BytesN::from_array(&env, &bad)).is_err());
}
