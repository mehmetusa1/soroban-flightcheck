import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, TransactionBuilder } from "@stellar/stellar-base";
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
