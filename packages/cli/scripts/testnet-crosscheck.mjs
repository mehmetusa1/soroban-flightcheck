// Testnet çapraz kontrol: yerel ölçüm/TTL tahmini ile gerçek ağ arasında karşılaştırma.
// Kullanım: node testnet-crosscheck.mjs --contract C... --user <stellar-key-alias> --legacy-user <alias> \
//             [--bench docs/examples/bench-demo-lab-sdk29-deployed.json] [--out docs/examples/testnet-crosscheck.json]
// SADECE TESTNET: ağ sabit "testnet"; mainnet'e bağlanmaz. Gizli anahtar okunmaz/yazdırılmaz
// (yalnızca `stellar keys address` ile genel adres alınır, imza için CLI kullanılır).
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

const NETWORK = "testnet";
const RPC = "https://soroban-testnet.stellar.org";
const DAY = 17280;

const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
for (const k of ["contract", "user", "legacy-user"]) if (!a[k]) throw new Error(`--${k} gerekli`);
const sh = (args, input) => execFileSync("stellar", args, { input }).toString().trim();
const shAsync = async (args) => (await promisify(execFile)("stellar", args)).stdout.trim();
const addr = (alias) => sh(["keys", "address", alias]);

async function rpc(method, params) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}

const latest = Number(sh(["ledger", "latest", "--network", NETWORK]).match(/Sequence:\s*(\d+)/)[1]);
const settings = JSON.parse(sh(["network", "settings", "--network", NETWORK]));
const arch = settings.updated_entry.find((e) => e.state_archival).state_archival;
const compute = settings.updated_entry.find((e) => e.contract_compute_v0).contract_compute_v0;

function liveUntil(userAddr) {
  const out = sh(["ledger", "entry", "fetch", "contract-data", "--contract", a.contract, "--durability", "persistent",
    "--key", JSON.stringify({ vec: [{ symbol: "Balance" }, { address: userAddr }] }), "--network", NETWORK, "--output", "json"]);
  const e = JSON.parse(out.split("\n").pop()).entries[0];
  return e ? e.liveUntilLedgerSeq : null; // null: entry yok; 0 ya da geçmiş ledger: süresi dolmuş (arşivlenmiş)
}

const entries = {};
for (const [label, alias] of [["deposit_user", a.user], ["legacy_user", a["legacy-user"]]]) {
  const lu = liveUntil(addr(alias));
  entries[label] = lu === null ? { live: false, found: false } : lu < latest ? { live: false, archived: true, live_until: lu } : { live: true, live_until: lu, remaining_ledgers: lu - latest, remaining_days: +((lu - latest) / DAY).toFixed(2) };
}

const bench = JSON.parse(readFileSync(a.bench ?? "docs/examples/bench-demo-lab-sdk29-deployed.json", "utf8"));
const local = Object.fromEntries(bench.scenarios.map((s) => [s.function, s.wasm.instructions]));
const user = addr(a.user);
const callsFor = (u) => ({
  deposit: ["deposit", "--user", u, "--amount", "5"],
  deposit_legacy: ["deposit_legacy", "--user", u, "--amount", "5"],
  withdraw: ["withdraw", "--user", u, "--amount", "1"],
  extend_ttl: ["extend_ttl", "--user", u],
  balance: ["balance", "--user", u],
});

// Sadece simülasyon: işlem kurulur, imzalanmaz ve gönderilmez.
async function simulate(alias, args) {
  const xdr = (await shAsync(["contract", "invoke", "--id", a.contract, "--source-account", alias, "--network", NETWORK, "--build-only", "--", ...args])).split("\n").pop();
  const sim = await rpc("simulateTransaction", { transaction: xdr });
  if (sim.error) return { error: sim.error };
  const td = JSON.parse(sh(["xdr", "decode", "--type", "SorobanTransactionData", "--input", "single-base64", "--output", "json"], sim.transactionData));
  // Arşivlenmiş kayıt iki yoldan bildirilebilir: ayrı işlem isteyen restorePreamble ya da
  // işlem içinde otomatik geri yükleme (archived_soroban_entries = read_write footprint indeksleri).
  const restored = (td.ext?.v1?.archived_soroban_entries ?? []).map((n) => td.resources.footprint.read_write[n]);
  return { instructions: td.resources.instructions, fee: Number(sim.minResourceFee), preamble: Boolean(sim.restorePreamble), restored };
}
const simulateAll = (alias, calls) => Promise.all(Object.entries(calls).map(async ([fn, args]) => [fn, await simulate(alias, args)]));

const simulations = {};
for (const [fn, s] of await simulateAll(a.user, callsFor(user))) {
  if (s.error) { simulations[fn] = s; continue; }
  const net = s.instructions;
  simulations[fn] = { rpc_instructions: net, local_wasm_instructions: local[fn], difference: net - local[fn], ratio: +(net / local[fn]).toFixed(3), min_resource_fee_stroops: s.fee, restore_preamble: s.preamble, auto_restored_entries: s.restored.length };
}

// Arşiv kontrolü: aynı çağrılar, kaydının süresi dolan legacy kullanıcı için.
const legacy = addr(a["legacy-user"]);
const legacyKey = JSON.stringify({ vec: [{ symbol: "Balance" }, { address: legacy }] });
const isLegacyBalance = (k) => k?.contract_data?.contract === a.contract && JSON.stringify(k.contract_data.key) === legacyKey;
const legacyCalls = {};
for (const [fn, s] of await simulateAll(a["legacy-user"], callsFor(legacy))) {
  if (s.error) { legacyCalls[fn] = s; continue; }
  const live = simulations[fn].min_resource_fee_stroops;
  legacyCalls[fn] = { min_resource_fee_stroops: s.fee, live_entry_fee_stroops: live, fee_ratio: +(s.fee / live).toFixed(1), restore_preamble: s.preamble, auto_restored_entries: s.restored.length, auto_restores_legacy_balance: s.restored.some(isLegacyBalance) };
}

const report = {
  network: NETWORK, contract: a.contract, checked_at_ledger: latest,
  network_settings: { min_persistent_ttl: arch.min_persistent_ttl, max_entry_ttl: arch.max_entry_ttl, tx_max_instructions: Number(compute.tx_max_instructions), ledger_close_ms: settings.updated_entry.find((e) => e.scp_timing).scp_timing.ledger_target_close_time_milliseconds },
  ttl_entries: entries,
  archival_check: { legacy_entry_archived: entries.legacy_user.archived === true, legacy_calls: legacyCalls, note: "Ücretler simülasyondaki minResourceFee değeridir; işlem gönderilmedi. live_entry_fee: aynı çağrı, kaydı canlı olan başka bir hesapla (deposit_user)." },
  simulations,
  caveat: "RPC talimat sayısı simülasyon payı ve işlem düzeyi yükü içerir; yerel WASM ölçümünden sabit bir miktar yüksektir. Karşılaştırma için oran/fark sabitliğine bakılır.",
};
writeFileSync(a.out ?? "docs/examples/testnet-crosscheck.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ entries, archival: report.archival_check, simulations }, null, 1));
