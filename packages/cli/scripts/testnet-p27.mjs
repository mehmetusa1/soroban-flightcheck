// Protokol 27 (CAP-71) gerçek testnet denemesi: ADDRESS_V2 ve ADDRESS_WITH_DELEGATES yetkileri.
// SADECE TESTNET. Anahtarlar her çalıştırmada bellekte üretilir, yazdırılmaz ve kaydedilmez.
// Önce: cd labs/pq && stellar contract build --package account-delegate
// Kullanım (depo kökünden): node packages/cli/scripts/testnet-p27.mjs
import { readFileSync, writeFileSync } from "node:fs";
import {
  Address, Asset, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder,
  authorizeEntry, buildWithDelegatesEntry, hash, nativeToScVal, rpc, xdr,
} from "@stellar/stellar-sdk";

const PASS = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const WASM = "labs/pq/target/wasm32v1-none/release/account_delegate.wasm";
const SAC = Asset.native().contractId(PASS);
const AMOUNT = 10_000_000n; // 1 XLM (testnet, değersiz)

async function friendbot(kp) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
}

const build = async (source, op) =>
  new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: PASS })
    .addOperation(op).setTimeout(180).build();

async function simulate(tx, authMode) {
  const sim = await server.simulateTransaction(tx, undefined, authMode);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim;
}

async function send(source, tx, sim) {
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(source);
  const sent = await server.sendTransaction(ready);
  if (sent.status !== "PENDING") throw new Error(`gönderim: ${sent.status} ${sent.errorResult?.toXDR("base64") ?? ""}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`${sent.hash}: ${done.status}`);
  return { hash: sent.hash, done, fee: Number(sim.minResourceFee) };
}

const run = async (source, op) => {
  const tx = await build(source, op);
  return send(source, tx, await simulate(tx));
};

const invoke = (contract, fn, args, auth) => Operation.invokeContractFunction({ contract, function: fn, args, auth });
const transfer = (from, to, auth) =>
  invoke(SAC, "transfer", [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(AMOUNT, { type: "i128" })], auth);

/** Kayıt simülasyonundaki `from` yetki girdisini döndürür. */
async function recordedEntry(payer, from) {
  const sim = await simulate(await build(payer, transfer(from, payer.publicKey())), "record");
  const [entry, ...rest] = sim.result.auth;
  if (rest.length || entry.credentials().switch().name === "sorobanCredentialsSourceAccount") throw new Error("beklenmeyen yetki girdileri");
  return entry;
}

const addressOf = (entry) => {
  const c = entry.credentials();
  return c.switch().name === "sorobanCredentialsAddressV2" ? c.addressV2() : c.address();
};
const withCredentials = (entry, credentials) =>
  new xdr.SorobanAuthorizationEntry({ rootInvocation: entry.rootInvocation(), credentials });
const asV2 = (entry) => withCredentials(entry, xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressOf(entry)));

/** Gerçek gönderim: enforce simülasyonu + gönder + zincirden geri okunan zarfı doğrula. */
async function submit(payer, from, entry, label) {
  const tx = await build(payer, transfer(from, payer.publicKey(), [entry]));
  const { hash: txHash, done, fee } = await send(payer, tx, await simulate(tx, "enforce"));
  const envelope = done.envelopeXdr.toXDR("base64");
  const onChain = xdr.TransactionEnvelope.fromXDR(envelope, "base64").v1().tx().operations()[0].body().invokeHostFunctionOp().auth()[0];
  return { label, tx_hash: txHash, status: done.status, ledger: done.ledger, credential_on_chain: onChain.credentials().switch().name, min_resource_fee_stroops: fee, xdr: envelope };
}

/** Gönderilmeyen olumsuz deneme: enforce simülasyonu reddetmeli. */
async function mustReject(payer, from, entry, label) {
  const tx = await build(payer, transfer(from, payer.publicKey(), [entry]));
  try {
    await simulate(tx, "enforce");
  } catch (e) {
    return { label, rejected: true, reason: (e.message.match(/Error\([^)]*\)/) ?? [e.message.slice(0, 120)])[0] };
  }
  throw new Error(`${label}: reddedilmesi gerekirken kabul edildi`);
}

const [payer, v2User, delegate, stranger] = Array.from({ length: 4 }, () => Keypair.random());
for (const kp of [payer, v2User, delegate, stranger]) await friendbot(kp);
const protocol = (await server.getVersionInfo()).protocolVersion;
const exp = async () => (await server.getLatestLedger()).sequence + 300;

// --- A) ADDRESS_V2: kaynak hesaptan farklı bir G hesabının yetkisi ---
const recorded = await recordedEntry(payer, v2User.publicKey());
const until = await exp();
const v2 = await authorizeEntry(asV2(recorded), v2User, until, PASS);
// Eski (adrese bağlı olmayan) yükle imzalanıp V2 diye sunulan girdi reddedilmeli.
const legacySigned = asV2(await authorizeEntry(recorded, v2User, until, PASS));
const negatives = [await mustReject(payer, v2User.publicKey(), legacySigned, "v2_with_legacy_payload")];
const resultV2 = await submit(payer, v2User.publicKey(), v2, "address_v2");

// --- B) ADDRESS_WITH_DELEGATES: imzasız kontrat hesabı, imzayı delege atar ---
const wasm = readFileSync(WASM);
await run(payer, Operation.uploadContractWasm({ wasm }));
const deployed = await run(payer, Operation.createCustomContract({
  address: new Address(payer.publicKey()), wasmHash: hash(wasm),
  constructorArgs: [new Address(delegate.publicKey()).toScVal()],
}));
const account = Address.fromScVal(deployed.done.returnValue).toString();
await run(payer, transfer(payer.publicKey(), account)); // hesaba 1 XLM koy

const forAccount = await recordedEntry(payer, account);
const exp2 = await exp();
const withDelegates = async (signers) => {
  let entry = buildWithDelegatesEntry({ entry: forAccount, validUntilLedgerSeq: exp2, delegates: signers.map((s) => ({ address: s.publicKey() })) });
  for (const s of signers) entry = await authorizeEntry(entry, s, exp2, PASS, s.publicKey());
  return entry;
};
negatives.push(await mustReject(payer, account, await withDelegates([stranger]), "unknown_delegate"));
negatives.push(await mustReject(payer, account, await withDelegates([]), "empty_delegate_list"));
const resultDelegates = await submit(payer, account, await withDelegates([delegate]), "address_with_delegates");

const results = [resultV2, resultDelegates];
for (const [r, file] of [[resultV2, "p27-address-v2.xdr"], [resultDelegates, "p27-delegates.xdr"]]) writeFileSync(`docs/examples/${file}`, r.xdr + "\n");
const summary = {
  network: "testnet", protocol_version: Number(protocol), note: "Gerçek Protokol 27 yetki türleri. DEMO/TESTNET.",
  delegate_account: account, delegate: delegate.publicKey(),
  results: results.map(({ xdr: _x, ...r }) => r), rejected_in_enforce_simulation: negatives,
};
writeFileSync("docs/examples/p27-testnet.json", JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
