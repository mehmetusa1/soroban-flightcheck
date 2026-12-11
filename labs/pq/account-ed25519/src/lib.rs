#![no_std]
//! Karşılaştırma için klasik Ed25519 kontrat hesabı (PQ hesabıyla aynı yapı). SADECE TESTNET.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Vec,
};

#[contracttype]
enum DataKey {
    PublicKey,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
}

#[contract]
pub struct EdAccount;

fn check(env: &Env, payload: &BytesN<32>, signature: &BytesN<64>) -> Result<(), Error> {
    let pk: BytesN<32> = env
        .storage()
        .instance()
        .get(&DataKey::PublicKey)
        .ok_or(Error::NotInitialized)?;
    let msg = Bytes::from_array(env, &payload.to_array());
    env.crypto().ed25519_verify(&pk, &msg, signature);
    Ok(())
}

#[contractimpl]
impl EdAccount {
    pub fn init(env: Env, public_key: BytesN<32>) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::PublicKey) {
            return Err(Error::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::PublicKey, &public_key);
        Ok(())
    }

    pub fn verify(env: Env, payload: BytesN<32>, signature: BytesN<64>) -> Result<(), Error> {
        check(&env, &payload, &signature)
    }
}

#[contractimpl]
impl CustomAccountInterface for EdAccount {
    type Signature = BytesN<64>;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: BytesN<64>,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        check(&env, &signature_payload.to_bytes(), &signature)
    }
}

#[cfg(test)]
mod test;
