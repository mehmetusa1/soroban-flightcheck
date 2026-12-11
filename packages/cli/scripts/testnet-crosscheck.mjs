// Testnet çapraz kontrol: yerel ölçüm/TTL tahmini ile gerçek ağ arasında karşılaştırma.
// Kullanım: node testnet-crosscheck.mjs --contract C... --user <stellar-key-alias> --legacy-user <alias> \
//             [--bench docs/examples/bench-demo-lab-sdk29-deployed.json] [--out docs/examples/testnet-crosscheck.json]
// SADECE TESTNET: ağ sabit "testnet"; mainnet'e bağlanmaz. Gizli anahtar okunmaz/yazdırılmaz
// (yalnızca `stellar keys address` ile genel adres alınır, imza için CLI kullanılır).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const NETWORK = "testnet";
const RPC = "https://soroban-testnet.stellar.org";
const DAY = 17280;

const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
for (const k of ["contract", "user", "legacy-user"]) if (!a[k]) throw new Error(`--${k} gerekli`);
const sh = (args, input) => execFileSync("stellar", args, { input }).toString().trim();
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
  return e ? e.liveUntilLedgerSeq : null; // null: entry yok (arşivlenmiş/silinmiş olabilir)
}

const entries = {};
for (const [label, alias] of [["deposit_user", a.user], ["legacy_user", a["legacy-user"]]]) {
  const lu = liveUntil(addr(alias));
  entries[label] = lu === null ? { live: false } : { live: true, live_until: lu, remaining_ledgers: lu - latest, remaining_days: +((lu - latest) / DAY).toFixed(2) };
}

const bench = JSON.parse(readFileSync(a.bench ?? "docs/examples/bench-demo-lab-sdk29-deployed.json", "utf8"));
const local = Object.fromEntries(bench.scenarios.map((s) => [s.function, s.wasm.instructions]));
const user = addr(a.user);
const calls = {
  deposit: ["deposit", "--user", user, "--amount", "5"],
  deposit_legacy: ["deposit_legacy", "--user", user, "--amount", "5"],
  withdraw: ["withdraw", "--user", user, "--amount", "1"],
  extend_ttl: ["extend_ttl", "--user", user],
  balance: ["balance", "--user", user],
};
const simulations = {};
for (const [fn, args] of Object.entries(calls)) {
  const xdr = sh(["contract", "invoke", "--id", a.contract, "--source-account", a.user, "--network", NETWORK, "--build-only", "--", ...args]).split("\n").pop();
  const sim = await rpc("simulateTransaction", { transaction: xdr });
  if (sim.error) { simulations[fn] = { error: sim.error }; continue; }
  const td = JSON.parse(sh(["xdr", "decode", "--type", "SorobanTransactionData", "--input", "single-base64", "--output", "json"], sim.transactionData));
  const net = td.resources.instructions;
  simulations[fn] = { rpc_instructions: net, local_wasm_instructions: local[fn], difference: net - local[fn], ratio: +(net / local[fn]).toFixed(3), min_resource_fee_stroops: Number(sim.minResourceFee), restore_needed: Boolean(sim.restorePreamble) };
}

// Arşiv kontrolü: legacy kullanıcının bakiyesi okunurken RPC restorePreamble istiyor mu?
const legacyBal = sh(["contract", "invoke", "--id", a.contract, "--source-account", a["legacy-user"], "--network", NETWORK, "--build-only", "--", "balance", "--user", addr(a["legacy-user"])]).split("\n").pop();
const legacySim = await rpc("simulateTransaction", { transaction: legacyBal });

const report = {
  network: NETWORK, contract: a.contract, checked_at_ledger: latest,
  network_settings: { min_persistent_ttl: arch.min_persistent_ttl, max_entry_ttl: arch.max_entry_ttl, tx_max_instructions: Number(compute.tx_max_instructions), ledger_close_ms: settings.updated_entry.find((e) => e.scp_timing).scp_timing.ledger_target_close_time_milliseconds },
  ttl_entries: entries,
  archival_check: { legacy_balance_simulation_needs_restore: Boolean(legacySim.restorePreamble), note: "deposit_legacy kaydı ağın min kalıcı TTL'i (7 gün) dolunca arşivlenir; o zaman bu değer true olmalı." },
  simulations,
  caveat: "RPC talimat sayısı simülasyon payı ve işlem düzeyi yükü içerir; yerel WASM ölçümünden sabit bir miktar yüksektir. Karşılaştırma için oran/fark sabitliğine bakılır.",
};
writeFileSync(a.out ?? "docs/examples/testnet-crosscheck.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ entries, archival: report.archival_check, simulations }, null, 1));
