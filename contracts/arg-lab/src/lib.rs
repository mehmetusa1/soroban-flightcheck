//! FlightCheck arg-lab: a tiny contract used to test the generic scenario mode of
//! `flightcheck-bench` with complex argument types (struct, map, enum) and with a call
//! into another contract. DEMO / TESTNET ONLY: it holds no value and does nothing useful.
#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, IntoVal, Map, String, Symbol, Val, Vec};

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub limit: i128,
    pub owner: Address,
    pub label: String,
}

#[contracttype]
#[derive(Clone)]
pub enum Action {
    Ping,
    Add(u32, u32),
    Name(String),
}

#[contracttype]
pub enum Key {
    Config,
}

#[contract]
pub struct ArgLab;

#[contractimpl]
impl ArgLab {
    /// Takes a struct argument (`#[contracttype]` struct = map with symbol keys).
    pub fn set_config(env: Env, cfg: Config) {
        cfg.owner.require_auth();
        env.storage().instance().set(&Key::Config, &cfg);
    }

    /// Takes a map argument and returns the sum of its values.
    pub fn tally(_env: Env, votes: Map<Symbol, u32>) -> u32 {
        let mut total = 0u32;
        for (_, v) in votes.iter() {
            total += v;
        }
        total
    }

    /// Takes an enum argument (`#[contracttype]` enum = vec starting with the variant symbol).
    pub fn act(_env: Env, action: Action) -> u32 {
        match action {
            Action::Ping => 1,
            Action::Add(a, b) => a + b,
            Action::Name(s) => s.len(),
        }
    }

    /// Calls `deposit(user, amount)` on another contract: a call into a side contract.
    pub fn relay(env: Env, target: Address, user: Address, amount: i128) {
        let mut args: Vec<Val> = Vec::new(&env);
        args.push_back(user.into_val(&env));
        args.push_back(amount.into_val(&env));
        env.invoke_contract::<()>(&target, &Symbol::new(&env, "deposit"), args);
    }
}
