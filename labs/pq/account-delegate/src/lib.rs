#![no_std]
//! Protokol 27 (CAP-71) deneme hesabı: kendi imzası yoktur, yetkiyi kayıtlı tek delegeye devreder.
//! SADECE TESTNET.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Address, Env, Vec,
};

#[contracttype]
enum DataKey {
    Delegate,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NoDelegates = 1,
    UnknownDelegate = 2,
}

#[contract]
pub struct DelegateOnlyAccount;

#[contractimpl]
impl DelegateOnlyAccount {
    pub fn __constructor(env: Env, delegate: Address) {
        env.storage().instance().set(&DataKey::Delegate, &delegate);
    }
}

#[contractimpl]
impl CustomAccountInterface for DelegateOnlyAccount {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let delegates = env.custom_account().get_delegated_signers();
        // Hesabın kendi imzası yok: boş liste onaylanırsa herkes yetki verebilirdi.
        if delegates.is_empty() {
            return Err(Error::NoDelegates);
        }
        let allowed: Option<Address> = env.storage().instance().get(&DataKey::Delegate);
        for delegate in delegates.iter() {
            if allowed.as_ref() != Some(&delegate) {
                return Err(Error::UnknownDelegate);
            }
        }
        for delegate in delegates.iter() {
            env.custom_account().delegate_auth(&delegate);
        }
        Ok(())
    }
}

#[cfg(test)]
mod test;
