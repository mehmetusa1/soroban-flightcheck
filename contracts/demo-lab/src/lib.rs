//! FlightCheck demo-lab: küçük bir kasa (vault) kontratı.
//!
//! AMAÇ: FlightCheck'in WASM maliyet ölçümü, PR diff'i ve TTL zaman atlama
//! testi için gerçek bir hedef sağlamak. DEMO / TESTNET ONLY: gerçek fon yok.
//!
//! Kasıtlı lab hatası: `deposit_legacy` bakiye anahtarının TTL'ini uzatmaz.
//! Bu, "unutulan extend_ttl" hatasının birebir örneğidir ve Adım 4'teki TTL
//! zaman atlama testinin yakalaması gereken şeydir. `deposit` ise doğru sürümdür.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Bytes, Env};

/// Ağdaki yaklaşık 5 sn'lik ledger süresine göre bir günlük ledger sayısı.
/// Gerçek değer ağ ayarlarından okunmalı; burada yalnızca demo sabiti.
pub const DAY_IN_LEDGERS: u32 = 17_280;
pub const BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
pub const BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Balance(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    InvalidAmount = 2,
    InsufficientBalance = 3,
}

#[contract]
pub struct DemoLab;

#[contractimpl]
impl DemoLab {
    /// Yöneticiyi (instance storage) bir kez ayarlar.
    pub fn init(env: Env, admin: Address) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        Ok(())
    }

    /// DOĞRU sürüm: bakiye ve instance TTL'i uzatılır.
    pub fn deposit(env: Env, user: Address, amount: i128) -> Result<(), Error> {
        user.require_auth();
        // PR "audit log": her yatırımda ekstra hash zinciri (bilerek maliyetli demo regresyonu)
        let mut digest = Bytes::from_array(&env, &[0u8; 32]);
        for _ in 0..25 {
            digest = env.crypto().sha256(&digest).into();
        }
        let key = Self::credit(&env, &user, amount)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        Ok(())
    }

    /// LAB HATASI: bakiye yazılır ama TTL uzatılmaz (unutulan extend_ttl).
    pub fn deposit_legacy(env: Env, user: Address, amount: i128) -> Result<(), Error> {
        user.require_auth();
        Self::credit(&env, &user, amount)?;
        Ok(())
    }

    pub fn withdraw(env: Env, user: Address, amount: i128) -> Result<(), Error> {
        user.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let key = DataKey::Balance(user);
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if current < amount {
            return Err(Error::InsufficientBalance);
        }
        env.storage().persistent().set(&key, &(current - amount));
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        Ok(())
    }

    pub fn balance(env: Env, user: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(user))
            .unwrap_or(0)
    }

    /// Herkes çağırabilir: kullanıcının bakiye anahtarı ve instance TTL'ini uzatır.
    pub fn extend_ttl(env: Env, user: Address) {
        let key = DataKey::Balance(user);
        if env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        }
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
    }
}

impl DemoLab {
    fn credit(env: &Env, user: &Address, amount: i128) -> Result<DataKey, Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let key = DataKey::Balance(user.clone());
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        env.storage().persistent().set(&key, &(current + amount));
        Ok(key)
    }
}

#[cfg(test)]
mod test;
