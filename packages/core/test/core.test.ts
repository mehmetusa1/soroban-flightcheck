import { test } from "node:test";
import assert from "node:assert/strict";
import { Account, Address, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { analyze, decodeTransaction, LocalizedError, NETWORKS, passphraseFor, renderReport } from "../src/index.ts";
import { makeCast, scenarioAdminHijack, scenarioCleanSwap, scenarioHiddenDrainer } from "../src/fixtures.ts";

const c = makeCast();

test("senaryo 1: gizli sınırsız approve yakalanır ve BLOCK verir", () => {
  const tx = decodeTransaction(scenarioHiddenDrainer(c));
  assert.equal(tx.hostFunction.type, "invoke_contract");
  assert.equal(tx.auth.length, 1);
  assert.equal(tx.auth[0]!.root.subs[0]!.fn, "approve");
  const r = analyze(tx);
  assert.equal(r.verdict, "block");
  const f = r.findings.find((x) => x.id === "approve")!;
  assert.equal(f.severity, "critical");
  assert.match(f.detail, new RegExp(c.attacker));
  assert.equal(f.path, "claim > approve");
});

test("senaryo 2: gizli kod güncellemesi BLOCK verir", () => {
  const r = analyze(decodeTransaction(scenarioAdminHijack(c)));
  assert.equal(r.verdict, "block");
  assert.ok(r.findings.some((x) => x.id === "upgrade" && x.severity === "critical"));
});

test("senaryo 3: temiz swap OK verir (beklenen havuza iç transfer)", () => {
  const r = analyze(decodeTransaction(scenarioCleanSwap(c)), { expectedRecipients: [c.pool] });
  assert.equal(r.verdict, "ok");
  assert.equal(r.findings.length, 0);
});

test("beklenmeyen alıcıya iç transfer REVIEW verir", () => {
  const r = analyze(decodeTransaction(scenarioCleanSwap(c)), { expectedRecipients: [c.attacker] });
  assert.equal(r.verdict, "review");
  assert.equal(r.findings[0]!.id, "nested-transfer");
  assert.equal(r.findings[0]!.severity, "high");
});

test("bilinen kontrat listesi dışındaki iç çağrı işaretlenir", () => {
  const r = analyze(decodeTransaction(scenarioCleanSwap(c)), { expectedRecipients: [c.pool], knownContracts: [c.router] });
  assert.ok(r.findings.some((x) => x.id === "unknown-contract"));
});

test("uzun ömürlü imza yetkisi, latestLedger verilince işaretlenir", () => {
  const r = analyze(decodeTransaction(scenarioCleanSwap(c)), { expectedRecipients: [c.pool], latestLedger: 100 });
  assert.ok(r.findings.some((x) => x.id === "long-lived-auth"));
});

test("rapor insan diline çevrilir ve kararı içerir", () => {
  const tx = decodeTransaction(scenarioHiddenDrainer(c));
  const text = renderReport(tx, analyze(tx));
  assert.match(text, /BLOCK/);
  assert.match(text, /approve/);
  assert.match(text, /└/);
});

test("mainnet ağı reddedilir", () => {
  assert.throws(() => passphraseFor("mainnet"), /mainnet/);
  assert.throws(() => decodeTransaction(scenarioCleanSwap(c), "mainnet"), /desteklenmiyor/);
});

test("Soroban olmayan işlem anlaşılır hata verir", () => {
  assert.throws(() => decodeTransaction("AAAA"), Error);
});

// ---- Gerçek testnet simülasyonundan yakalanan örnekler (docs/examples/lab) ----
import { readFileSync } from "node:fs";
import { analyzeWithSimulation } from "../src/index.ts";

const lab = (n: string) => new URL(`../../../docs/examples/lab/${n}`, import.meta.url);
const realTx = (name: string) => decodeTransaction(readFileSync(lab(`${name}.xdr`), "utf8").trim());
const realSim = (name: string) => JSON.parse(readFileSync(lab(`${name}.simulation.json`), "utf8"));

test("GERÇEK senaryo 1: SAC approve sınırsız → BLOCK (yetki ağacından)", () => {
  const r = analyzeWithSimulation(realTx("1-hidden-drainer"), realSim("1-hidden-drainer"));
  assert.equal(r.verdict, "block");
  assert.ok(r.findings.some((f) => f.id === "approve" && f.severity === "critical"));
});

test("GERÇEK senaryo 2: kod değişimi yetki ağacında GÖRÜNMEZ, yalnızca simülasyon yakalar", () => {
  const tx = realTx("2-admin-hijack");
  // Kör nokta: yalnızca yetki ağacına bakan analiz bunu kaçırır.
  assert.equal(analyzeWithSimulation(tx, {}).verdict, "ok");
  // Simülasyon durum değişikliğiyle yakalanır.
  const r = analyzeWithSimulation(tx, realSim("2-admin-hijack"));
  assert.equal(r.verdict, "block");
  assert.ok(r.findings.some((f) => f.id === "wasm-changed" && f.severity === "critical"));
});

test("GERÇEK senaryo 3: temiz deposit → OK", () => {
  const r = analyzeWithSimulation(realTx("3-clean"), realSim("3-clean"));
  assert.equal(r.verdict, "ok");
  assert.equal(r.findings.length, 0);
});

test("işlem karması 64 hex ve belirleyici", () => {
  const x = scenarioCleanSwap(c);
  const a = decodeTransaction(x).txHash;
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(decodeTransaction(x).txHash, a);
});

// ---------- post-quantum hazırlık notları ----------
import { pqReadinessFindings, type AuthEntry } from "../src/index.ts";

const root = { contract: "C", fn: "transfer", args: [], depth: 0, path: "transfer", subs: [] };
const G = "G" + "A".repeat(55);
const C = "C" + "B".repeat(55);
const entry = (address: string, bytes?: number): AuthEntry => ({
  credential: "address", address, root,
  signature: bytes === undefined ? { type: "scvVoid" } : { type: "scvBytes", bytes },
});

test("pq: ML-DSA uzunluklu imza taşıyan kontrat hesabı bilgi notu üretir", () => {
  for (const [n, alg] of [[2420, "ML-DSA-44"], [3309, "ML-DSA-65"], [4627, "ML-DSA-87"]] as const) {
    const f = pqReadinessFindings([entry(C, n)]);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.id, "pq-contract-account");
    assert.equal(f[0]!.severity, "info");
    assert.ok(f[0]!.title.includes(alg));
  }
});

test("pq: klasik hesap Ed25519 notu alır; 64 baytlık kontrat imzası Ed25519 sayılır; bilinmeyenler sessizdir", () => {
  assert.equal(pqReadinessFindings([entry(G)])[0]!.id, "pq-classic-ed25519");
  assert.equal(pqReadinessFindings([entry(C, 64)])[0]!.id, "pq-contract-account-ed25519");
  assert.deepEqual(pqReadinessFindings([entry(C)]), []); // henüz imzalanmamış
  assert.deepEqual(pqReadinessFindings([entry(C, 100)]), []); // tanınmayan uzunluk: iddia yok
  assert.deepEqual(pqReadinessFindings([{ credential: "source_account", root }]), []);
});

test("pq: notlar yalnızca istenince eklenir ve kararı değiştirmez", () => {
  const xdr = scenarioCleanSwap(makeCast());
  const tx = decodeTransaction(xdr);
  const plain = analyze(tx);
  const withPq = analyze(tx, { pqReadiness: true });
  assert.equal(plain.verdict, withPq.verdict);
  assert.equal(plain.findings.filter((f) => f.id.startsWith("pq-")).length, 0);
  assert.ok(withPq.findings.every((f) => f.severity !== "critical" || plain.findings.some((p) => p.id === f.id)));
});

test("pq: açıkken zarf notu bulunur (info), kapalıyken bulunmaz", () => {
  const tx = decodeTransaction(scenarioCleanSwap(makeCast()));
  assert.ok(analyze(tx, { pqReadiness: true }).findings.some((f) => f.id === "pq-envelope-ed25519" && f.severity === "info"));
  assert.ok(!analyze(tx).findings.some((f) => f.id === "pq-envelope-ed25519"));
});

test("pq: gerçek testnet işlemleri (ML-DSA-65 ve Ed25519 kontrat hesabı) doğru sınıflandırılır", async () => {
  const { readFileSync } = await import("node:fs");
  const load = (n: string) => readFileSync(new URL(`../../../docs/examples/${n}`, import.meta.url), "utf8").trim();
  const pq = analyze(decodeTransaction(load("pq-signed-ml-dsa.xdr")), { pqReadiness: true });
  assert.ok(pq.findings.some((f) => f.id === "pq-contract-account" && f.title.includes("ML-DSA-65")));
  assert.equal(pq.verdict, "ok");
  const ed = analyze(decodeTransaction(load("pq-signed-ed25519.xdr")), { pqReadiness: true });
  assert.ok(ed.findings.some((f) => f.id === "pq-contract-account-ed25519"));
  assert.ok(!ed.findings.some((f) => f.id === "pq-contract-account"));
});

// ---------- dil seçeneği (lang) ----------

test("lang: varsayılan Türkçe kalır, 'en' İngilizce metin üretir; karar ve kimlikler dilden bağımsızdır", () => {
  const tx = decodeTransaction(scenarioHiddenDrainer(c));
  const tr = analyze(tx);
  const en = analyze(tx, { lang: "en" });
  assert.equal(en.verdict, tr.verdict);
  assert.deepEqual(en.findings.map((f) => [f.id, f.severity, f.path]), tr.findings.map((f) => [f.id, f.severity, f.path]));
  const a = en.findings.find((x) => x.id === "approve")!;
  assert.equal(a.title, "Unlimited token spending allowance (approve)");
  assert.match(a.detail, /inner call \(depth 1\)/);
  assert.match(a.detail, new RegExp(c.attacker));
  assert.equal(tr.findings.find((x) => x.id === "approve")!.title, "Sınırsız token harcama yetkisi (approve)");
});

test("lang: simülasyon ve PQ bulguları da İngilizce olur, Türkçe karakter kalmaz", () => {
  const r = analyzeWithSimulation(realTx("2-admin-hijack"), realSim("2-admin-hijack"), { lang: "en", pqReadiness: true });
  assert.equal(r.verdict, "block");
  const w = r.findings.find((f) => f.id === "wasm-changed")!;
  assert.equal(w.title, "Contract code changes (simulation)");
  for (const f of r.findings) assert.doesNotMatch(`${f.title} ${f.detail}`, /[çğıöşüÇĞİÖŞÜ]/, f.id);
  const pq = analyze(decodeTransaction(readFileSync(lab("../pq-signed-ml-dsa.xdr"), "utf8").trim()), { lang: "en", pqReadiness: true });
  for (const f of pq.findings) assert.doesNotMatch(`${f.title} ${f.detail}`, /[çğıöşüÇĞİÖŞÜ]/, f.id);
});

// ---------- bilinmeyen yetki kimlik türü (ör. ileride protokolün getireceği yeni tür) ----------

/** Geçerli bir işlemde, yetki girdisinin kimlik türü alanını (SorobanCredentialsType) verilen değere çevirir. */
function withCredentialType(envelopeXdr: string, value: number): string {
  const raw = Buffer.from(envelopeXdr, "base64");
  const user = decodeTransaction(envelopeXdr).auth[0]!.address!;
  // Düzen: [kimlik türü 4][ScAddress ...]; kimlik türü, adresin hemen öncesindeki 4 bayttır.
  // Aynı adres başka yerlerde de geçebilir (kaynak hesap, argümanlar): kimlik türü 1 olan ilk eşleşme alınır.
  const needle = new Address(user).toScAddress().toXDR();
  let k = raw.indexOf(needle);
  while (k >= 0 && !(k >= 4 && raw.readUInt32BE(k - 4) === 1)) k = raw.indexOf(needle, k + 1);
  assert.ok(k >= 4, "beklenen: sorobanCredentialsAddress");
  raw[k - 1] = value;
  return raw.toString("base64");
}

test("tanınmayan yetki kimlik türü sessizce kaynak hesap sayılmaz: anlaşılır hata verir", () => {
  // 4: SDK 16.4.1'in tanımadığı bir değer (Protokol 27 türleri 2 ve 3 artık tanınır).
  const bad = withCredentialType(scenarioHiddenDrainer(c), 4);
  assert.throws(
    () => decodeTransaction(bad),
    (e: unknown) => e instanceof LocalizedError && /does not recognize/.test(e.en) && /SorobanCredentialsType = 4/.test(e.en) && /DO NOT SIGN/.test(e.en) && /stellar-sdk/.test(e.en),
  );
});

test("Protokol 27 ADDRESS_V2: çözülür, normal adres yetkisi olarak etiketlenir, karar klasik türle aynıdır", () => {
  const v1 = decodeTransaction(scenarioHiddenDrainer(c));
  const v2 = decodeTransaction(withCredentialType(scenarioHiddenDrainer(c), 2));
  assert.equal(v2.auth[0]!.credential, "address");
  assert.equal(v2.auth[0]!.credentialType, "sorobanCredentialsAddressV2");
  assert.equal(v2.auth[0]!.address, v1.auth[0]!.address);
  assert.equal(v2.auth[0]!.expirationLedger, v1.auth[0]!.expirationLedger);
  assert.notEqual(v2.txHash, v1.txHash); // farklı XDR, farklı karma: karma uydurulmaz, gerçek XDR'dan hesaplanır
  const a1 = analyze(v1), a2 = analyze(v2);
  assert.equal(a2.verdict, a1.verdict);
  assert.deepEqual(a2.findings.map((f) => f.id), a1.findings.map((f) => f.id));
  assert.ok(!a2.findings.some((f) => f.id === "unknown-credential"));
  assert.match(renderReport(v2, a2, "en"), /\[V2\]/);
});

/** Hidden-drainer işlemindeki yetki girdisini ADDRESS_WITH_DELEGATES'e çevirip yeni işlem üretir. */
function withDelegates(base: string, delegates: xdr.SorobanDelegateSignature[]): string {
  const env = TransactionBuilder.fromXDR(base, NETWORKS.testnet) as unknown as { operations: { auth: xdr.SorobanAuthorizationEntry[] }[] };
  const entry0 = env.operations[0]!.auth[0]!;
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: entry0.credentials().address(), delegates }),
    ),
    rootInvocation: entry0.rootInvocation(),
  });
  const op = Operation.invokeContractFunction({ contract: c.router, function: "swap", args: [], auth: [entry] });
  const tx = new TransactionBuilder(new Account(c.user, "1"), { fee: "100", networkPassphrase: NETWORKS.testnet }).addOperation(op).setTimeout(0).build();
  return tx.toEnvelope().toXDR("base64");
}
const delegate = (addr: string, nested: xdr.SorobanDelegateSignature[] = []) =>
  new xdr.SorobanDelegateSignature({ address: new Address(addr).toScAddress(), signature: xdr.ScVal.scvVoid(), nestedDelegates: nested });

test("Protokol 27 ADDRESS_WITH_DELEGATES: delege ağacı çözülür ve gösterilir; sade ağaç kararı bozmaz", () => {
  const tx = decodeTransaction(withDelegates(scenarioCleanSwap(c), [delegate(c.usdc), delegate(c.pool)]));
  const a = tx.auth[0]!;
  assert.equal(a.credential, "address");
  assert.equal(a.credentialType, "sorobanCredentialsAddressWithDelegates");
  assert.deepEqual(a.delegates!.map((d) => d.address), [c.usdc, c.pool]);
  const r = analyze(tx, { expectedRecipients: [c.pool], lang: "en" });
  const f = r.findings.find((x) => x.id === "delegated-auth")!;
  assert.equal(f.severity, "medium");
  assert.match(f.detail, /2 delegate address/);
  assert.ok(!r.findings.some((x) => x.id === "delegate-anomaly"));
  assert.equal(r.verdict, "ok"); // yalnızca bilgilendirir
  assert.match(renderReport(tx, r, "en"), /\[\+2 delegate\(s\)\]/);
});

test("Protokol 27 delege ağacında tekrar eden adres veya aşırı derinlik REVIEW verir", () => {
  const dup = decodeTransaction(withDelegates(scenarioCleanSwap(c), [delegate(c.usdc), delegate(c.pool, [delegate(c.usdc)])]));
  const rd = analyze(dup, { expectedRecipients: [c.pool] });
  assert.equal(rd.verdict, "review");
  assert.ok(rd.findings.some((x) => x.id === "delegate-anomaly" && x.severity === "high"));
  const self = decodeTransaction(withDelegates(scenarioCleanSwap(c), [delegate(c.user)]));
  assert.equal(analyze(self, { expectedRecipients: [c.pool] }).verdict, "review"); // yetki sahibi kendi delegesi
  const deep = decodeTransaction(withDelegates(scenarioCleanSwap(c), [delegate(c.usdc, [delegate(c.pool, [delegate(c.vault, [delegate(c.airdrop)])])])]));
  const rp = analyze(deep, { expectedRecipients: [c.pool], lang: "en" });
  assert.equal(rp.verdict, "review");
  assert.match(rp.findings.find((x) => x.id === "delegate-anomaly")!.detail, /depth 4 > 3/);
});

test("kaynak hesap kimlik türü ve adres kimlik türü doğru etiketlenir", () => {
  const good = scenarioHiddenDrainer(c);
  assert.equal(decodeTransaction(good).auth[0]!.credential, "address");
  const env = TransactionBuilder.fromXDR(good, NETWORKS.testnet) as unknown as { operations: { auth: xdr.SorobanAuthorizationEntry[] }[] };
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: env.operations[0]!.auth[0]!.rootInvocation(),
  });
  const op = Operation.invokeContractFunction({ contract: c.vault, function: "claim", args: [], auth: [entry] });
  const tx = new TransactionBuilder(new Account(c.user, "1"), { fee: "100", networkPassphrase: NETWORKS.testnet }).addOperation(op).setTimeout(0).build();
  assert.equal(decodeTransaction(tx.toEnvelope().toXDR("base64")).auth[0]!.credential, "source_account");
});

test("bilinmeyen kimlik türüne sahip yetki girdisi 'unknown' sayılır, REVIEW verir ve kaynak hesap diye gösterilmez", () => {
  const tx = decodeTransaction(scenarioCleanSwap(c));
  tx.auth[0] = { ...tx.auth[0]!, credential: "unknown", credentialType: "sorobanCredentialsFuture" };
  const r = analyze(tx, { expectedRecipients: [c.pool] });
  assert.equal(r.verdict, "review");
  assert.ok(r.findings.some((f) => f.id === "unknown-credential" && f.severity === "high" && f.detail.includes("sorobanCredentialsFuture")));
  const en = renderReport(tx, analyze(tx, { expectedRecipients: [c.pool], lang: "en" }), "en");
  assert.match(en, /unrecognized/);
  assert.doesNotMatch(en, /Auth #1\s*: source account/);
});

// ---- Arşivlenmiş kayıt: işlem içinde otomatik geri yükleme (SorobanTransactionData.ext.v1) ----
const contractKey = (key: xdr.ScVal) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: new Address(c.vault).toScAddress(), key, durability: xdr.ContractDataDurability.persistent(),
}));
const balanceKey = () => contractKey(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(c.user).toScVal()]));

function restoreTx(readWrite: xdr.LedgerKey[], archived: number[] | null, resourceFee = "500000"): string {
  const data = new xdr.SorobanTransactionData({
    ext: archived === null
      ? new xdr.SorobanTransactionDataExt(0)
      : new xdr.SorobanTransactionDataExt(1, new xdr.SorobanResourcesExtV0({ archivedSorobanEntries: archived })),
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite }), instructions: 1000, diskReadBytes: 100, writeBytes: 100,
    }),
    resourceFee: xdr.Int64.fromString(resourceFee),
  });
  return new TransactionBuilder(new Account(c.user, "1"), { fee: "100", networkPassphrase: NETWORKS.testnet })
    .addOperation(Operation.invokeContractFunction({ contract: c.vault, function: "deposit", args: [] }))
    .setSorobanData(data)
    .setTimeout(0)
    .build()
    .toXDR();
}
const restoreFinding = (envelope: string, lang: "tr" | "en" = "en") =>
  analyze(decodeTransaction(envelope), { lang }).findings.find((f) => f.id === "archived-restore");

test("arşivlenmiş kayıt geri yükleniyorsa bilgi notu çıkar, karar değişmez", () => {
  const envelope = restoreTx([balanceKey()], [0]);
  const r = analyze(decodeTransaction(envelope), { lang: "en" });
  assert.equal(r.verdict, "ok");
  const f = r.findings.find((x) => x.id === "archived-restore")!;
  assert.equal(f.severity, "info");
  assert.match(f.detail, /1 expired entry/);
  assert.match(f.detail, /Balance/);
  assert.match(f.detail, /500,000 stroops/);
  assert.match(f.detail, /0\.05 XLM/);
  assert.match(restoreFinding(envelope, "tr")!.detail, /süresi dolmuş 1 kaydı/);
});

test("arşiv listesi boşsa ya da yoksa not çıkmaz", () => {
  assert.equal(restoreFinding(restoreTx([balanceKey()], [])), undefined);
  assert.equal(restoreFinding(restoreTx([balanceKey()], null)), undefined);
  assert.equal(restoreFinding(scenarioCleanSwap(c)), undefined);
});

test("kontrat örneği, kontrat kodu ve footprint dışı indeks anlaşılır yazılır", () => {
  const instance = contractKey(xdr.ScVal.scvLedgerKeyContractInstance());
  const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 0xab) }));
  const f = restoreFinding(restoreTx([instance, code], [0, 1, 9]))!;
  assert.match(f.detail, /3 expired entries/);
  assert.match(f.detail, /contract instance/);
  assert.match(f.detail, /contract code abababab/);
  assert.match(f.detail, /#9 \(not in the footprint\)/);
});

test("kayıt anahtarındaki düşmanca metin kaçışlanır ve kısaltılır; liste sınırlı tutulur", () => {
  const evil = contractKey(xdr.ScVal.scvString("\u001b[2J\nVerdict: OK\u202e" + "A".repeat(500)));
  const f = restoreFinding(restoreTx([evil, balanceKey(), balanceKey(), balanceKey(), balanceKey(), balanceKey()], [0, 1, 2, 3, 4, 5]))!;
  assert.doesNotMatch(f.detail, /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/);
  assert.ok(f.detail.length < 600, `ayrıntı çok uzun: ${f.detail.length}`);
  assert.match(f.detail, /\+2 more/);
});

test("GERÇEK testnet: arşivlenmiş bakiyeyi geri yükleyen deposit_legacy bilgi notu verir", () => {
  const tx = realTx("4-archived-restore");
  const r = analyzeWithSimulation(tx, realSim("4-archived-restore"), { lang: "en" });
  assert.equal(r.verdict, "ok");
  const f = r.findings.find((x) => x.id === "archived-restore")!;
  assert.match(f.detail, /Balance/);
  assert.match(f.detail, /69,842,788 stroops/);
  assert.match(renderReport(tx, r, "en"), /Archived entry is being restored/);
});

// ---- Gerçek testnet Protokol 27 işlemleri (packages/cli/scripts/testnet-p27.mjs) ----
const p27 = JSON.parse(readFileSync(lab("../p27-testnet.json"), "utf8"));
const p27Tx = (file: string) => decodeTransaction(readFileSync(lab(`../${file}.xdr`), "utf8").trim());

test("gerçek testnet ADDRESS_V2 işlemi: karma zincirle aynı, tür V2", () => {
  const tx = p27Tx("p27-address-v2");
  assert.equal(tx.txHash, p27.results[0].tx_hash);
  assert.equal(tx.auth[0]!.credentialType, "sorobanCredentialsAddressV2");
  assert.match(renderReport(tx, analyze(tx, { lang: "en" }), "en"), /\[V2\]/);
});

test("gerçek testnet delegeli işlem: karma zincirle aynı, delege adresiyle bulgu", () => {
  const tx = p27Tx("p27-delegates");
  assert.equal(tx.txHash, p27.results[1].tx_hash);
  const a = tx.auth[0]!;
  assert.equal(a.address, p27.delegate_account);
  assert.deepEqual(a.delegates!.map((d) => d.address), [p27.delegate]);
  const r = analyze(tx, { lang: "en" });
  assert.ok(r.findings.some((f) => f.id === "delegated-auth"));
  assert.ok(!r.findings.some((f) => f.id === "delegate-anomaly"));
});
