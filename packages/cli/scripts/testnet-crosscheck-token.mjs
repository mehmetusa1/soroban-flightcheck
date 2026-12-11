// Gerçek üçüncü taraf kontrat (stellar/soroban-examples token) için yerel ölçüm ↔ testnet RPC karşılaştırması.
// Kullanım: node testnet-crosscheck-token.mjs --contract C... --admin <alias> --other <alias> --bench <yerel bench.json> [--out dosya.json]
// SADECE TESTNET. Gizli anahtar okunmaz; yalnızca `stellar` CLI kullanılır. Değersiz testnet parasıyla çalışır.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const NETWORK = "testnet";
const RPC = "https://soroban-testnet.stellar.org";
const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
for (const k of ["contract", "admin", "other", "bench"]) if (!a[k]) throw new Error(`--${k} gerekli`);
const sh = (args, input) => execFileSync("stellar", args, { input, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 1 << 26 }).toString().trim();
const adminG = sh(["keys", "address", a.admin]);
const otherG = sh(["keys", "address", a.other]);
const latest = Number(sh(["ledger", "latest", "--network", NETWORK]).match(/Sequence:\s*(\d+)/)[1]);

async function rpc(method, params) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}
const invoke = (extra, fn, args, source = a.admin) => sh(["contract", "invoke", "--id", a.contract, "--source-account", source, "--network", NETWORK, ...extra, "--", fn, ...args]);

// Gerçek durum (testnet işlemleri, değersiz para): bakiye + harcama izni
const expiration = String(latest + 100000);
invoke([], "mint", ["--to", adminG, "--amount", "1000"]);
invoke([], "approve", ["--from", adminG, "--spender", otherG, "--amount", "500", "--live_until_ledger", expiration]);

// label → { fn, args, source? }. source verilmezse işlemin kaynak hesabı admin'dir.
const spec = (fn, args, source) => ({ fn, args, source });
const calls = {
  mint: spec("mint", ["--to", adminG, "--amount", "1000"]),
  transfer: spec("transfer", ["--from", adminG, "--to_muxed", otherG, "--amount", "100"]),
  approve: spec("approve", ["--from", adminG, "--spender", otherG, "--amount", "500", "--live_until_ledger", expiration]),
  transfer_from: spec("transfer_from", ["--spender", otherG, "--from", adminG, "--to", otherG, "--amount", "50"]),
  burn: spec("burn", ["--from", adminG, "--amount", "10"]),
  balance: spec("balance", ["--id", adminG]),
  // Aynı çağrı, ama işlemin kaynak hesabı spender: ayrı bir imza yetki girdisi gerekmez.
  transfer_from_spender_is_source: spec("transfer_from", ["--spender", otherG, "--from", adminG, "--to", otherG, "--amount", "50"], a.other),
};
const local = Object.fromEntries(JSON.parse(readFileSync(a.bench, "utf8")).scenarios.map((s) => [s.function, s.wasm.instructions]));
const results = {};
for (const [label, { fn, args, source }] of Object.entries(calls)) {
  const xdr = invoke(["--build-only"], fn, args, source).split("\n").pop();
  const sim = await rpc("simulateTransaction", { transaction: xdr });
  if (sim.error) { results[label] = { error: String(sim.error).slice(0, 200) }; continue; }
  const td = JSON.parse(sh(["xdr", "decode", "--type", "SorobanTransactionData", "--input", "single-base64", "--output", "json"], sim.transactionData));
  const net = Number(td.resources.instructions);
  results[label] = { rpc_instructions: net, local_wasm_instructions: local[fn], difference: net - local[fn], ratio: +(net / local[fn]).toFixed(3), min_resource_fee_stroops: Number(sim.minResourceFee) };
}
const plain = Object.entries(results).filter(([k, r]) => k !== "transfer_from" && r.difference !== undefined).map(([, r]) => r.difference);
const extraAuth = results.transfer_from && results.transfer_from_spender_is_source ? results.transfer_from.rpc_instructions - results.transfer_from_spender_is_source.rpc_instructions : null;
const out = {
  network: NETWORK, contract: a.contract, source: "stellar/soroban-examples token (SDK 30)",
  summary: {
    functions: plain.length, min_difference: Math.min(...plain), max_difference: Math.max(...plain),
    separate_auth_entry_overhead_instructions: extraAuth,
    note: "Fark = RPC − yerel. Ayrı imza yetki girdisi gerektiren çağrıda (kaynak hesap ≠ yetkili) RPC tahmini, yerelde (mock_all_auths) bulunmayan imza doğrulama yükünü içerir.",
  },
  results,
};
if (a.out) writeFileSync(a.out, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
