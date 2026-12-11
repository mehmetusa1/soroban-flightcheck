#![no_std]
//! Eğitim amaçlı kuantuma dayanıklı kontrat hesabı (ML-DSA-65, CAP-87). SADECE TESTNET.
//! İşlem zarfı hâlâ Ed25519 ile imzalanır; burada yalnızca hesabın YETKİLENDİRMESİ PQ'dur.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Vec,
};

/// İmza alanı ayrımı: aynı anahtar başka bir uygulamada kullanılırsa imza yeniden kullanılamaz.
pub const CONTEXT: &[u8] = b"flightcheck-pq-lab:v1";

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
pub struct PqAccount;

fn check(env: &Env, payload: &BytesN<32>, signature: &BytesN<3309>) -> Result<(), Error> {
    let pk: BytesN<1952> = env
        .storage()
        .instance()
        .get(&DataKey::PublicKey)
        .ok_or(Error::NotInitialized)?;
    let msg = Bytes::from_array(env, &payload.to_array());
    // Başarısız doğrulama false dönmez, işlemi iptal eder (CAP-0087).
    env.crypto().ml_dsa_65_verify(&pk, &msg, signature, &Bytes::from_slice(env, CONTEXT));
    Ok(())
}

#[contractimpl]
impl PqAccount {
    pub fn init(env: Env, public_key: BytesN<1952>) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::PublicKey) {
            return Err(Error::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::PublicKey, &public_key);
        Ok(())
    }

    /// `__check_auth` ile aynı doğrulama yolu; ölçüm ve test için doğrudan çağrılabilir.
    pub fn verify(env: Env, payload: BytesN<32>, signature: BytesN<3309>) -> Result<(), Error> {
        check(&env, &payload, &signature)
    }
}

#[contractimpl]
impl CustomAccountInterface for PqAccount {
    type Signature = BytesN<3309>;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: BytesN<3309>,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        check(&env, &signature_payload.to_bytes(), &signature)
    }
}

#[cfg(test)]
mod test;
