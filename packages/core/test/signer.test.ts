import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Address, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { analyze, decodeTransaction } from "../src/index.ts";
import { createLedgerSigner, createSimulatedSigner, fakeStr, signIfSafe } from "../src/signer.ts";
import { makeCast, scenarioCleanSwap, scenarioHiddenDrainer } from "../src/fixtures.ts";

const c = makeCast();
const PASS = "Test SDF Network ; September 2015";

test("simüle cihaz: geçerli imza üretir ve karma, çözücünün karmasıyla aynıdır", async () => {
  const kp = Keypair.random();
  const s = createSimulatedSigner(kp);
  const xdr = scenarioCleanSwap(c);
  const r = await s.sign(xdr);
  assert.equal(r.address, kp.publicKey());
  assert.equal(r.txHash, decodeTransaction(xdr).txHash);
  const signed = TransactionBuilder.fromXDR(r.signedXdr, PASS);
  assert.equal(signed.signatures.length, 1);
  assert.ok(kp.verify(signed.hash(), signed.signatures[0]!.signature()));
});

test("ledger imzalayıcı (sahte Str): adres türetir, imzayı ekler, cihaz karması doğru", async () => {
  const kp = Keypair.random();
  const s = createLedgerSigner(fakeStr(kp));
  assert.equal(await s.getAddress(), kp.publicKey());
  const xdr = scenarioCleanSwap(c);
  const r = await s.sign(xdr);
  const signed = TransactionBuilder.fromXDR(r.signedXdr, PASS);
  assert.ok(kp.verify(signed.hash(), signed.signatures[0]!.signature()));
  assert.equal(r.txHash, decodeTransaction(xdr).txHash);
});

test("ledger imzalayıcı: cihaz geçersiz imza döndürürse reddedilir", async () => {
  const zero = async () => ({ signature: new Uint8Array(64) });
  const bad = { ...fakeStr(Keypair.random()), signTransaction: zero, signHash: zero };
  const s = createLedgerSigner(bad);
  await assert.rejects(() => s.sign(scenarioCleanSwap(c)));
});

test("BLOCK kararı imzayı engeller, REVIEW onay ister", async () => {
  const s = createSimulatedSigner();
  const drainer = scenarioHiddenDrainer(c);
  const blocked = analyze(decodeTransaction(drainer));
  assert.equal(blocked.verdict, "block");
  await assert.rejects(() => signIfSafe(s, drainer, blocked, { acceptRisk: true }), /BLOCK/);

  const swap = scenarioCleanSwap(c);
  const review = analyze(decodeTransaction(swap), { expectedRecipients: [c.attacker] });
  assert.equal(review.verdict, "review");
  await assert.rejects(() => signIfSafe(s, swap, review), /REVIEW/);
  assert.ok((await signIfSafe(s, swap, review, { acceptRisk: true })).signedXdr);

  const ok = analyze(decodeTransaction(swap), { expectedRecipients: [c.pool] });
  assert.ok((await signIfSafe(s, swap, ok)).signedXdr);
});

test("mainnet imzası reddedilir", async () => {
  await assert.rejects(() => createSimulatedSigner().sign(scenarioCleanSwap(c), "mainnet"), /mainnet/);
});

test("Soroban işlemi cihazda karma imzasıyla (signHash) imzalanır, klasik yola düşmez", async () => {
  const calls: string[] = [];
  await createLedgerSigner(fakeStr(Keypair.random(), true, calls)).sign(scenarioCleanSwap(c));
  assert.deepEqual(calls, ["signHash"]);
});

test("cihazda hash signing kapalıysa anlaşılır hata verir ve imza istemez", async () => {
  const calls: string[] = [];
  const s = createLedgerSigner(fakeStr(Keypair.random(), false, calls));
  await assert.rejects(() => s.sign(scenarioCleanSwap(c)), /hash signing/);
  assert.deepEqual(calls, []);
});

test("kaynak hesap imzalayan değilse ve yetki başka adrese aitse uyarı döner", async () => {
  const r = await createSimulatedSigner().sign(scenarioCleanSwap(c));
  assert.ok(r.warnings.some((w) => w.includes("GEÇERSİZ")));
  assert.ok(r.warnings.some((w) => w.includes("Yetki girdisi")));
});

test("kaynak hesap = imzalayan ve yetki aynı hesapta ise uyarı yoktur", async () => {
  const kp = Keypair.random();
  const own = { ...makeCast(), user: kp.publicKey() };
  const r = await createSimulatedSigner(kp).sign(scenarioCleanSwap(own));
  assert.deepEqual(r.warnings, []);
});

test("Protokol 27 yetki türleri imzalayıcıda tanınır: delegeli girdi ayrıca uyarılır, tanınmayan tür uyarılmaya devam eder", async () => {
  const kp = Keypair.random();
  const src = TransactionBuilder.fromXDR(scenarioCleanSwap(c), PASS) as unknown as { operations: { auth: xdr.SorobanAuthorizationEntry[] }[] };
  const e0 = src.operations[0]!.auth[0]!;
  const withCreds = (credentials: xdr.SorobanCredentials) => {
    const entry = new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: e0.rootInvocation() });
    const op = Operation.invokeContractFunction({ contract: c.router, function: "swap", args: [], auth: [entry] });
    return new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: "100", networkPassphrase: PASS }).addOperation(op).setTimeout(0).build().toEnvelope().toXDR("base64");
  };
  const ac = e0.credentials().address();
  const deleg = new xdr.SorobanDelegateSignature({ address: new Address(c.pool).toScAddress(), signature: xdr.ScVal.scvVoid(), nestedDelegates: [] });
  const sign = (x: string) => createSimulatedSigner(kp).sign(x);

  const v2 = await sign(withCreds(xdr.SorobanCredentials.sorobanCredentialsAddressV2(ac)));
  assert.ok(v2.warnings.some((w) => w.startsWith("Yetki girdisi") && w.includes("adresine ait")));
  assert.ok(!v2.warnings.some((w) => w.includes("tanınmıyor")));

  const dl = await sign(withCreds(xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
    new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: ac, delegates: [deleg] }),
  )));
  assert.ok(dl.warnings.some((w) => w.includes("delege imzalarına dayanıyor")));
  assert.ok(!dl.warnings.some((w) => w.includes("tanınmıyor")));
});
