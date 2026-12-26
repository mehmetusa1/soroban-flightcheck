extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    xdr::{
        InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, StringM, VecM,
    },
};

// Testte delege olarak her isteği onaylayan hesap.
#[contract]
struct YesAccount;

#[contractimpl]
impl CustomAccountInterface for YesAccount {
    type Signature = ();
    type Error = Error;
    fn __check_auth(_e: Env, _p: Hash<32>, _s: (), _c: Vec<Context>) -> Result<(), Error> {
        Ok(())
    }
}

#[contract]
struct Protected;

#[contractimpl]
impl Protected {
    pub fn protected(account: Address) {
        account.require_auth();
    }
}

/// `attached` delegeleriyle korumalı çağrıyı dener; başarılıysa true.
fn call_with(register_allowed: bool, attach: bool) -> bool {
    let env = Env::default();
    let allowed = env.register(YesAccount, ());
    let other = env.register(YesAccount, ());
    let account = env.register(DelegateOnlyAccount, (allowed.clone(),));
    let protected = env.register(Protected, ());

    let account_addr: ScAddress = account.clone().try_into().unwrap();
    let delegate: ScAddress = if register_allowed { allowed } else { other }
        .try_into()
        .unwrap();
    let delegates = if attach {
        std::vec![SorobanDelegateSignature {
            address: delegate,
            signature: ScVal::Void,
            nested_delegates: VecM::default(),
        }]
    } else {
        std::vec![]
    };

    env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_addr.clone(),
                    nonce: 1,
                    signature_expiration_ledger: 100,
                    signature: ScVal::Void,
                },
                delegates: delegates.try_into().unwrap(),
            },
        ),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: protected.clone().try_into().unwrap(),
                function_name: StringM::try_from("protected").unwrap().into(),
                args: std::vec![ScVal::Address(account_addr)].try_into().unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }]);

    ProtectedClient::new(&env, &protected)
        .try_protected(&account)
        .is_ok()
}

#[test]
fn allowed_delegate_is_accepted() {
    assert!(call_with(true, true));
}

#[test]
fn unknown_delegate_is_rejected() {
    assert!(!call_with(false, true));
}

#[test]
fn empty_delegate_list_is_rejected() {
    assert!(!call_with(true, false));
}
