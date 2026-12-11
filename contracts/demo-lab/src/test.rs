#![cfg(test)]

use super::*;
use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::Env;

fn setup() -> (Env, DemoLabClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(DemoLab, ());
    let client = DemoLabClient::new(&env, &id);
    let admin = Address::generate(&env);
    client.init(&admin);
    (env, client, id)
}

#[test]
fn init_only_once() {
    let (env, client, _) = setup();
    let other = Address::generate(&env);
    assert_eq!(client.try_init(&other), Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn deposit_and_withdraw() {
    let (env, client, _) = setup();
    let user = Address::generate(&env);
    client.deposit(&user, &100);
    assert_eq!(client.balance(&user), 100);
    client.withdraw(&user, &40);
    assert_eq!(client.balance(&user), 60);
}

#[test]
fn rejects_bad_amounts() {
    let (env, client, _) = setup();
    let user = Address::generate(&env);
    assert_eq!(client.try_deposit(&user, &0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(client.try_withdraw(&user, &-1), Err(Ok(Error::InvalidAmount)));
    assert_eq!(
        client.try_withdraw(&user, &1),
        Err(Ok(Error::InsufficientBalance))
    );
}

#[test]
fn safe_deposit_extends_ttl_but_legacy_does_not() {
    let (env, client, id) = setup();
    let safe = Address::generate(&env);
    let legacy = Address::generate(&env);

    client.deposit(&safe, &10);
    client.deposit_legacy(&legacy, &10);

    let (safe_ttl, legacy_ttl) = env.as_contract(&id, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Balance(safe.clone())),
            env.storage().persistent().get_ttl(&DataKey::Balance(legacy.clone())),
        )
    });

    assert_eq!(safe_ttl, BUMP_TO, "doğru sürüm 30 güne uzatmalı");
    assert!(
        legacy_ttl < BUMP_THRESHOLD,
        "lab hatası: legacy TTL uzatılmadı (ttl = {legacy_ttl})"
    );
}
