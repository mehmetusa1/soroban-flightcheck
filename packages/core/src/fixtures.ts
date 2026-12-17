// Attack Lab için örnek işlemler (imzasız XDR). Anahtarlar rastgele üretilir ve hiçbir ağda
// fonlanmaz; adresler/hash'ler gerçek varlık değildir. DEMO / TESTNET ONLY.
import { Account, Address, Keypair, Operation, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { NETWORKS } from "./index.ts";

const I128_MAX = (1n << 127n) - 1n;

export interface Cast {
  user: string;
  attacker: string;
  airdrop: string;
  usdc: string;
  vault: string;
  router: string;
  pool: string;
}

export function makeCast(): Cast {
  const c = (n: number) => Address.contract(Buffer.alloc(32, n)).toString();
  return {
    user: Keypair.random().publicKey(),
    attacker: Keypair.random().publicKey(),
    airdrop: c(1), usdc: c(2), vault: c(3), router: c(4), pool: c(5),
  };
}

const addr = (a: string) => nativeToScVal(a, { type: "address" });

function fnInv(contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });
}

function authEntry(user: string, root: xdr.SorobanAuthorizedInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(user).toScAddress(),
        nonce: xdr.Int64.fromString("42"),
        signatureExpirationLedger: 1_000_100,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: root,
  });
}

function buildTx(cast: Cast, contract: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[]): string {
  const tx = new TransactionBuilder(new Account(cast.user, "100"), { fee: "100000", networkPassphrase: NETWORKS.testnet })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
        ),
        auth,
      }),
    )
    .setTimeout(300)
    .build();
  return tx.toXDR();
}

/** Senaryo 1: "Airdrop Claim" görünümlü, içinde sınırsız USDC approve gizli. */
export function scenarioHiddenDrainer(c: Cast): string {
  const approve = fnInv(c.usdc, "approve", [addr(c.user), addr(c.attacker), nativeToScVal(I128_MAX, { type: "i128" }), nativeToScVal(9_999_999, { type: "u32" })]);
  const claim = fnInv(c.airdrop, "claim", [addr(c.user)], [approve]);
  return buildTx(c, c.airdrop, "claim", [addr(c.user)], [authEntry(c.user, claim)]);
}

/** Senaryo 2: "bakım" işlemi içinde gizli kontrat kodu güncellemesi. */
export function scenarioAdminHijack(c: Cast): string {
  const upgrade = fnInv(c.vault, "update_current_contract_wasm", [nativeToScVal(Buffer.alloc(32, 9), { type: "bytes" })]);
  const maintenance = fnInv(c.vault, "maintenance", [], [upgrade]);
  return buildTx(c, c.vault, "maintenance", [], [authEntry(c.user, maintenance)]);
}

/** Senaryo 3: temiz swap, tek iç içe transfer beklenen havuza gider. */
export function scenarioCleanSwap(c: Cast): string {
  const transfer = fnInv(c.usdc, "transfer", [addr(c.user), addr(c.pool), nativeToScVal(250_0000000n, { type: "i128" })]);
  const swap = fnInv(c.router, "swap", [addr(c.user), nativeToScVal(250_0000000n, { type: "i128" })], [transfer]);
  return buildTx(c, c.router, "swap", [addr(c.user), nativeToScVal(250_0000000n, { type: "i128" })], [authEntry(c.user, swap)]);
}
