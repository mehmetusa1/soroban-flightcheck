// Attack Lab: gerçek testnet simülasyonundan yetki ağacı alıp işlemi kurar, FlightCheck ile çözer.
// SADECE TESTNET. İşlemler İMZALANMAZ ve GÖNDERİLMEZ; yalnızca simüle edilir.
// Kullanım: node lab-build.mjs --out docs/examples/lab [--only 4-archived-restore]
// 4-archived-restore, flightcheck-legacy bakiye kaydı arşivde kaldığı sürece üretilebilir.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Account, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";

const NETWORK = "testnet";
const PASS = "Test SDF Network ; September 2015";
const RPC = "https://soroban-testnet.stellar.org";
const out = process.argv[process.argv.indexOf("--out") + 1] ?? "docs/examples/lab";
mkdirSync(out, { recursive: true });

const sh = (args) => execFileSync("stellar", args, { encoding: "utf8" }).trim();
const alias = (name) => sh(["contract", "alias", "show", name, "--network", NETWORK]).split("\n").pop().trim();
const addr = (k) => sh(["keys", "address", k]);

const user = addr("flightcheck-legacy");
const admin = addr("flightcheck-demo");
const attacker = Keypair.random().publicKey(); // fonlanmamış, sadece örnek alıcı
const labusd = alias("flightcheck-labusd");
const lab = alias("flightcheck-attack-lab");
const demo = "CBSPWIJXOFFWCP3CZU5WTG6AMIBI24P56AM35Q74RUXGUED25PTOMNSU";
const demoHash = createHash("sha256").update(readFileSync("target/wasm32v1-none/release/demo_lab.wasm")).digest("hex");

const scenarios = [
  { name: "1-hidden-drainer", title: "Gizli drainer (Airdrop Claim)", contract: lab, source: "flightcheck-legacy", args: ["claim", "--user", user, "--token", labusd, "--spender", attacker], expected: "block" },
  { name: "2-admin-hijack", title: "Admin Hijack (bakım görünümlü kod değişimi)", contract: lab, source: "flightcheck-demo", args: ["maintenance", "--admin", admin, "--new_wasm_hash", demoHash], expected: "block" },
  { name: "3-clean", title: "Temiz işlem (deposit)", contract: demo, source: "flightcheck-legacy", args: ["deposit", "--user", user, "--amount", "5"], expected: "ok" },
  { name: "4-archived-restore", title: "Arşivlenmiş kayıt geri yükleme (yüksek ücret)", contract: demo, source: "flightcheck-legacy", args: ["deposit_legacy", "--user", user, "--amount", "5"], expected: "ok", keepSorobanData: true },
];
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
const summaryFile = `${out}/summary.json`;

async function rpc(method, params) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}

// --only: diğer senaryoların özet satırları korunur.
const summary = only ? JSON.parse(readFileSync(summaryFile, "utf8")).scenarios.filter((s) => s.name !== only) : [];
for (const s of scenarios.filter((s) => !only || s.name === only)) {
  const built = sh(["contract", "invoke", "--id", s.contract, "--source-account", s.source, "--network", NETWORK, "--build-only", "--", ...s.args]).split("\n").pop();
  const sim = await rpc("simulateTransaction", { transaction: built });
  if (sim.error) { console.log(`✗ ${s.name}: simülasyon hatası: ${sim.error}`); summary.push({ name: s.name, sim_error: sim.error }); continue; }
  const auth = (sim.results?.[0]?.auth ?? []).map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const orig = TransactionBuilder.fromXDR(built, PASS);
  const op = orig.operations[0];
  const builder = new TransactionBuilder(new Account(orig.source, (BigInt(orig.sequence) - 1n).toString()), { fee: orig.fee, networkPassphrase: PASS })
    .addOperation(Operation.invokeHostFunction({ func: op.func, auth }))
    .setTimeout(300);
  // Geri yüklenecek kayıtlar simülasyonun döndürdüğü SorobanTransactionData içinde beyan edilir.
  if (s.keepSorobanData) builder.setSorobanData(xdr.SorobanTransactionData.fromXDR(sim.transactionData, "base64"));
  const tx = builder.build();
  const file = `${out}/${s.name}.xdr`;
  writeFileSync(file, tx.toXDR() + "\n");

  const simFile = `${out}/${s.name}.simulation.json`;
  writeFileSync(simFile, JSON.stringify({ stateChanges: sim.stateChanges ?? [], latestLedger: sim.latestLedger }, null, 2) + "\n");
  const args = ["packages/cli/src/cli.ts", "decode", "--xdr", `@${file}`, "--simulation", simFile];
  let decoded, code = 0;
  try { decoded = execFileSync("node", args, { encoding: "utf8" }); } catch (e) { decoded = e.stdout ?? String(e); code = e.status ?? 2; }
  writeFileSync(`${out}/${s.name}.report.txt`, decoded);
  try { writeFileSync(`${out}/${s.name}.report.tr.txt`, execFileSync("node", [...args, "--lang", "tr"], { encoding: "utf8" })); } catch (e) { writeFileSync(`${out}/${s.name}.report.tr.txt`, e.stdout ?? String(e)); }
  const verdict = /BLOCK/.test(decoded) ? "block" : /REVIEW/.test(decoded) ? "review" : /OK/.test(decoded) ? "ok" : "?";
  const pass = verdict === s.expected;
  summary.push({ name: s.name, auth_entries: auth.length, verdict, expected: s.expected, pass });
  console.log(`${pass ? "✓" : "✗"} ${s.name}: auth=${auth.length} karar=${verdict} (beklenen ${s.expected})`);
}
summary.sort((x, y) => x.name.localeCompare(y.name));
writeFileSync(summaryFile, JSON.stringify({ network: NETWORK, contracts: { attack_lab: lab, labusd, demo_lab: demo }, scenarios: summary }, null, 2) + "\n");
