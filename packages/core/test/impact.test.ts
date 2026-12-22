// Faz 1: etki özeti (summarizeImpact) ve çevrimdışı niyet kontrolü.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Account, Address, Keypair, MuxedAccount, Operation, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import {
  analyzeWithSimulation, decodeTransaction, formatImpact, NETWORKS, parseIntent, renderReceipt, summarizeImpact,
} from "../src/index.ts";
import type { DecodedTx, SimulationResult } from "../src/index.ts";

const lab = (n: string) => new URL(`../../../docs/examples/lab/${n}`, import.meta.url);
const realTx = (n: string) => decodeTransaction(readFileSync(lab(`${n}.xdr`), "utf8").trim());
const realSim = (n: string): SimulationResult => JSON.parse(readFileSync(lab(`${n}.simulation.json`), "utf8"));

const user = Keypair.random().publicKey();
const bob = Keypair.random().publicKey();
const eve = Keypair.random().publicKey();
const C = (n: number) => Address.contract(Buffer.alloc(32, n)).toString();
const usdc = C(2), router = C(4), other = C(6);

const addr = (a: string) => nativeToScVal(a, { type: "address" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });

interface Call { contract: string; fn: string; args: xdr.ScVal[]; subs?: Call[] }
const invokeArgs = (c: Call) => new xdr.InvokeContractArgs({ contractAddress: new Address(c.contract).toScAddress(), functionName: c.fn, args: c.args });
const node = (c: Call): xdr.SorobanAuthorizedInvocation => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs(c)),
  subInvocations: (c.subs ?? []).map(node),
});

/** Kaynak hesap yetkisiyle: üst çağrı `call`, yetki ağacı varsayılan olarak aynı çağrı. */
function tx(call: Call, roots: Call[] = [call]): DecodedTx {
  const env = new TransactionBuilder(new Account(user, "1"), { fee: "100", networkPassphrase: NETWORKS.testnet })
    .addOperation(Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs(call)),
      auth: roots.map((r) => new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: node(r),
      })),
    }))
    .setTimeout(300).build();
  return decodeTransaction(env.toXDR());
}

const transfer = (to: string, amount: bigint, token = usdc): Call => ({ contract: token, fn: "transfer", args: [addr(user), addr(to), i128(amount)] });
const swap = (subs: Call[]): Call => ({ contract: router, fn: "swap", args: [addr(user)], subs });

// ---------- etki özeti ----------

test("etki: üst çağrı yetki ağacında tekrar görünse de bir kez sayılır", () => {
  const i = summarizeImpact(tx(transfer(bob, 10n)));
  assert.equal(i.movements.length, 1);
  assert.deepEqual(
    [i.movements[0]!.direction, i.movements[0]!.account, i.movements[0]!.counterparty, i.movements[0]!.amount, i.movements[0]!.contract],
    ["out", user, bob, "10", usdc],
  );
});

test("etki: ağaçtaki iki aynı transfer iki ayrı çıkıştır", () => {
  const i = summarizeImpact(tx(swap([transfer(bob, 5n), transfer(bob, 5n)])));
  assert.equal(i.movements.filter((m) => m.direction === "out").length, 2);
});

test("etki: SEP-41 argüman sıraları (transfer_from, burn, burn_from, clawback, mint)", () => {
  const call = swap([
    { contract: usdc, fn: "transfer_from", args: [addr(eve), addr(user), addr(bob), i128(1n)] },
    { contract: usdc, fn: "burn", args: [addr(user), i128(2n)] },
    { contract: usdc, fn: "burn_from", args: [addr(eve), addr(user), i128(3n)] },
    { contract: usdc, fn: "clawback", args: [addr(user), i128(4n)] },
    { contract: usdc, fn: "mint", args: [addr(user), i128(5n)] },
    { contract: usdc, fn: "transfer", args: [addr(bob), addr(eve), i128(6n)] },
  ]);
  const i = summarizeImpact(tx(call));
  assert.deepEqual(i.movements.map((m) => [m.fn, m.direction, m.amount]), [
    ["transfer_from", "out", "1"], ["burn", "out", "2"], ["burn_from", "out", "3"],
    ["clawback", "out", "4"], ["mint", "in", "5"], ["transfer", "other", "6"],
  ]);
});

test("etki: sayı olmayan miktar uydurulmaz (null)", () => {
  const call = swap([{ contract: usdc, fn: "transfer", args: [addr(user), addr(bob), nativeToScVal(Buffer.from([1, 2]), { type: "bytes" })] }]);
  const i = summarizeImpact(tx(call));
  assert.equal(i.movements[0]!.amount, null);
  assert.equal(i.movements[0]!.direction, "out");
});

test("etki lab 1: sınırsız approve yetki olarak, süresi simülasyonun ledger'ına göre", () => {
  const i = summarizeImpact(realTx("1-hidden-drainer"), realSim("1-hidden-drainer"));
  const p = i.permissions.find((x) => x.kind === "allowance")!;
  assert.equal(p.unlimited, true);
  assert.equal(p.amount, "170141183460469231731687303715884105727");
  assert.equal(p.ledgersLeft, p.expirationLedger! - 6194544);
  assert.equal(i.coverage, "args+simulation");
});

test("etki lab 2: kod değişimi yalnızca simülasyondan görülür", () => {
  const without = summarizeImpact(realTx("2-admin-hijack"));
  assert.equal(without.coverage, "args-only");
  assert.ok(!without.records.some((r) => r.kind === "code"));
  const withSim = summarizeImpact(realTx("2-admin-hijack"), realSim("2-admin-hijack"));
  assert.ok(withSim.records.some((r) => r.kind === "code" && r.before !== r.after));
});

test("etki lab 3: kontratın kendi 'Balance' kaydı token girişi sayılmaz", () => {
  const i = summarizeImpact(realTx("3-clean"), realSim("3-clean"));
  assert.ok(!i.movements.some((m) => m.source === "simulation"));
  const r = i.records.find((x) => x.kind === "data")!;
  assert.match(r.key!, /^Balance\(/);
  assert.deepEqual([r.before, r.after, r.change], ['"100"', '"105"', "updated"]);
});

test("etki lab 4: yeni oluşturulan kayıt 'created' görünür", () => {
  const i = summarizeImpact(realTx("4-archived-restore"), realSim("4-archived-restore"));
  assert.ok(i.records.some((r) => r.change === "created"));
});

const accountEntry = (account: string, balance: bigint) => new xdr.LedgerEntry({
  lastModifiedLedgerSeq: 1,
  data: xdr.LedgerEntryData.account(new xdr.AccountEntry({
    accountId: Keypair.fromPublicKey(account).xdrAccountId(), balance: xdr.Int64.fromString(balance.toString()),
    seqNum: xdr.Int64.fromString("1"), numSubEntries: 0, inflationDest: null, flags: 0, homeDomain: "",
    thresholds: Buffer.from([1, 0, 0, 0]), signers: [], ext: new xdr.AccountEntryExt(0),
  })),
  ext: new xdr.LedgerEntryExt(0),
}).toXDR("base64");
const xlmDrop: SimulationResult = { stateChanges: [{ type: "updated", key: "", before: accountEntry(user, 100_000_000n), after: accountEntry(user, 40_000_000n) }] };

test("etki: klasik hesap bakiyesindeki değişim simülasyondan 7 ondalıkla gelir", () => {
  const i = summarizeImpact(tx(swap([])), xlmDrop);
  const m = i.movements.find((x) => x.source === "simulation")!;
  assert.deepEqual([m.direction, m.amount, m.asset, m.decimals], ["out", "60000000", "XLM", 7]);
});

test("etki: okunamayan simülasyon kaydı sayılır, sessizce kaybolmaz", () => {
  const i = summarizeImpact(tx(swap([])), { stateChanges: [{ type: "updated", key: "bozuk", before: "bozuk", after: "bozuk" }] });
  assert.equal(i.unreadable, 1);
});

test("tablo ile kural çelişirse: açıklanmayan klasik bakiye düşüşü REVIEW verir", () => {
  const t = tx(swap([]));
  assert.equal(analyzeWithSimulation(t, {}).verdict, "ok");
  const r = analyzeWithSimulation(t, xlmDrop);
  assert.equal(r.verdict, "review");
  assert.ok(r.findings.some((f) => f.id === "unexplained-outflow"));
});

test("değişmez: sınırsız yetki, kod ya da yönetici değişimi gösteren tablo asla OK kararıyla birlikte olmaz", () => {
  for (const n of ["1-hidden-drainer", "2-admin-hijack", "3-clean", "4-archived-restore"]) {
    const i = summarizeImpact(realTx(n), realSim(n));
    const dangerous = i.permissions.some((p) => p.unlimited || p.kind === "admin") || i.records.some((r) => r.kind === "code" || r.kind === "admin");
    if (dangerous) assert.notEqual(analyzeWithSimulation(realTx(n), realSim(n)).verdict, "ok", n);
  }
});

test("tutar: ondalık bilinmiyorsa ham birim; kullanıcı verirse biçimlenir", () => {
  const i = summarizeImpact(tx(transfer(bob, 12_500_000n)));
  assert.match(formatImpact(i, "en"), /12500000 \(raw units\)/);
  const d = summarizeImpact(tx(transfer(bob, 12_500_000n)), {}, { decimals: { [usdc]: 7 } });
  assert.match(formatImpact(d, "en"), /1\.25 \(7 decimals, given by you\)/);
});

test("metin: simülasyon yoksa kısmi özet diye etiketlenir (TR/EN)", () => {
  const i = summarizeImpact(tx(transfer(bob, 1n)));
  assert.match(formatImpact(i, "en"), /PARTIAL/);
  assert.match(formatImpact(i, "tr"), /KISMİ/);
});

// ---------- niyet kontrolü ----------

const check = (t: DecodedTx, intent: object, sim: SimulationResult = {}) =>
  analyzeWithSimulation(t, sim, { intent: parseIntent(JSON.stringify(intent)), lang: "en" });
const sendToBob = { contract: usdc, fn: "transfer", recipients: [bob], maxAmount: "10" };
const mismatches = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.id === "intent-mismatch");

test("niyet: eşleşen işlem uyuşmazlık üretmez", () => {
  const r = check(tx(transfer(bob, 10n)), sendToBob);
  assert.equal(mismatches(r).length, 0);
  assert.equal(r.verdict, "ok");
});

for (const [name, t, intent] of [
  ["farklı alıcı", tx(transfer(eve, 10n)), sendToBob],
  ["üst sınır aşımı", tx(transfer(bob, 11n)), sendToBob],
  ["farklı fonksiyon", tx(swap([])), sendToBob],
  ["parçalı transferle sınır aşımı", tx(swap([transfer(bob, 6n), transfer(bob, 6n)])), { ...sendToBob, contract: router, fn: "swap" }],
  ["gizli iç transfer", tx(swap([transfer(eve, 1n)])), { contract: router, fn: "swap" }],
  ["gizli approve", tx(swap([{ contract: usdc, fn: "approve", args: [addr(user), addr(eve), i128(1n), u32(9)] }])), { contract: router, fn: "swap" }],
  ["tanınmayan iç çağrı", tx(swap([{ contract: other, fn: "drain", args: [addr(user)] }])), { contract: router, fn: "swap" }],
  ["tek sınır altında iki token", tx(swap([transfer(bob, 1n), transfer(bob, 1n, other)])), { ...sendToBob, contract: router, fn: "swap" }],
  ["niyette başka token", tx(swap([transfer(bob, 1n, other)])), { ...sendToBob, contract: router, fn: "swap", token: usdc }],
  ["okunamayan miktar", tx(swap([{ contract: usdc, fn: "transfer", args: [addr(user), addr(bob), addr(bob)] }])), { ...sendToBob, contract: router, fn: "swap" }],
  ["yetki ağacı üst çağrıdan farklı", tx(transfer(bob, 10n), [transfer(eve, 10n)]), sendToBob],
] as [string, DecodedTx, object][]) {
  test(`niyet uyuşmazlığı BLOCK: ${name}`, () => {
    const r = check(t, intent);
    assert.ok(mismatches(r).length > 0);
    assert.equal(r.verdict, "block");
  });
}

test("niyet: simülasyonda kod değişimi ve açıklanmayan bakiye düşüşü uyuşmazlıktır", () => {
  const upgrade = check(realTx("2-admin-hijack"), { contract: realTx("2-admin-hijack").auth[0]!.root.contract, fn: "maintenance" }, realSim("2-admin-hijack"));
  assert.ok(mismatches(upgrade).length > 0);
  assert.ok(mismatches(check(tx(swap([])), { contract: router, fn: "swap" }, xlmDrop)).length > 0);
});

test("niyet: boş, bilinmeyen anahtarlı veya bozuk niyet geçmez, hata verir", () => {
  for (const bad of ["", "{}", "[]", "null", "{", '{"contract":"x"}', `{"contract":"${usdc}","fn":"transfer","maxamount":"1"}`,
    `{"contract":"${usdc}","fn":"transfer","maxAmount":-1}`, `{"contract":"${usdc}","fn":"transfer","maxAmount":1.5}`, `{"contract":"${usdc}","fn":"transfer","recipients":"${bob}"}`]) {
    assert.throws(() => parseIntent(bad), undefined, bad);
  }
});

// ---------- HTML fiş ----------

const receipt = (t: DecodedTx, sim: SimulationResult = {}, lang: "tr" | "en" = "en") =>
  renderReceipt(t, analyzeWithSimulation(t, sim, { lang }), summarizeImpact(t, sim), lang);

test("fiş: karma, karar, etki ve bulgular; aynı girdiden aynı çıktı", () => {
  const make = () => receipt(realTx("1-hidden-drainer"), realSim("1-hidden-drainer"));
  const html = make();
  assert.equal(html, make());
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes(realTx("1-hidden-drainer").txHash));
  assert.match(html, /BLOCK/);
  assert.match(html, /UNLIMITED/);
  assert.match(html, /Impact table/);
});

test("fiş: dış kaynak ve betik yok, kontratın seçtiği metin HTML olarak işlenmez", () => {
  const evil = `<img src=x onerror="a('1')">&‮`;
  const t = tx(swap([{ contract: usdc, fn: "set_admin", args: [nativeToScVal(evil, { type: "string" })] }]));
  const html = receipt(t);
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("‮"));
  assert.match(html, /&lt;img src=x onerror=&quot;a\(&#39;1&#39;\)&quot;&gt;&amp;/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script|<link|https?:\/\//);
});

for (const [name, sub] of [
  ["gizli mint", { contract: usdc, fn: "mint", args: [addr(eve), i128(1n)] }],
  ["başkasının fonunu taşıyan transfer_from", { contract: usdc, fn: "transfer_from", args: [addr(user), addr(bob), addr(eve), i128(1n)] }],
] as [string, Call][]) {
  test(`niyet uyuşmazlığı BLOCK: ${name}`, () => {
    // spender = user, from = bob: sizin paranız değil ama sizin yetkinizle taşınıyor.
    const r = check(tx(swap([sub])), { contract: router, fn: "swap" });
    assert.ok(mismatches(r).length > 0);
  });
}

test("niyet: token yazılmamışsa yalnızca niyetteki kontratın kendi tokenı çıkabilir", () => {
  const t = tx(swap([transfer(bob, 1n)]));
  const intent = { contract: router, fn: "swap", recipients: [bob], maxAmount: "10" };
  assert.ok(mismatches(check(t, intent)).length > 0);
  assert.equal(mismatches(check(t, { ...intent, token: usdc })).length, 0);
});

// ---------- kaçak yollar ----------

test("aynı imzacının iki özdeş yetki girdisi iki ayrı çıkıştır", () => {
  const t = tx(swap([]), [transfer(bob, 10n), transfer(bob, 10n)]);
  assert.equal(summarizeImpact(t).movements.filter((m) => m.direction === "out").length, 2);
  assert.ok(mismatches(check(t, { contract: router, fn: "swap", recipients: [bob], maxAmount: "10", token: usdc })).length > 0);
});

test("muxed kaynak hesap kendi G adresiyle aynı hesaptır", () => {
  const muxed = new MuxedAccount(new Account(user, "1"), "7");
  const env = new TransactionBuilder(muxed, { fee: "100", networkPassphrase: NETWORKS.testnet, withMuxing: true })
    .addOperation(Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs(transfer(bob, 11n))),
      auth: [new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: node(transfer(bob, 11n)) })],
    }))
    .setTimeout(300).build();
  const t = decodeTransaction(env.toXDR());
  assert.match(t.source, /^M/);
  assert.equal(summarizeImpact(t).movements[0]!.direction, "out");
  assert.ok(mismatches(check(t, sendToBob)).length > 0);
});

const drop = (before: bigint, after: bigint) => ({ type: "updated", key: "", before: accountEntry(user, before), after: accountEntry(user, after) });

test("açıklanan küçük transfer daha büyük bakiye düşüşünü gizlemez", () => {
  const r = analyzeWithSimulation(tx(transfer(bob, 10n)), { stateChanges: [drop(1000n, 100n)] });
  assert.ok(r.findings.some((f) => f.id === "unexplained-outflow"));
});

test("bir transfer yalnızca bir düşüşü açıklar", () => {
  const r = analyzeWithSimulation(tx(transfer(bob, 10n)), { stateChanges: [drop(100n, 90n), drop(50n, 40n)] });
  assert.equal(r.findings.filter((f) => f.id === "unexplained-outflow").length, 1);
});
