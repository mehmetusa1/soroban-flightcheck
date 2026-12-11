// PQ ve Ed25519 kontrat hesabının GERÇEK testnet ağında doğrulama maliyetini ve ücretini ölçer.
// Kullanım: node scripts/testnet-fee.mjs --pq <C...> --ed <C...> --source <stellar-key-alias> [--init true] [--out dosya.json]
// SADECE TESTNET (ağ sabit). Gizli anahtar okunmaz: imza için yalnızca `stellar` CLI kullanılır.
// Test anahtarları sabit tohumlardan türetilir (labs/pq/measure `gen`) ve DEĞERSİZDİR.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const NETWORK = "testnet";
const RPC = "https://soroban-testnet.stellar.org";
const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
for (const k of ["pq", "ed", "source"]) if (!a[k]) throw new Error(`--${k} gerekli`);
const run = (cmd, args, input) => execFileSync(cmd, args, { input, maxBuffer: 1 << 26 }).toString().trim();
const stellar = (args, input) => run("stellar", args, input);

const gen = JSON.parse(run("cargo", ["run", "-q", "-p", "measure", "--release", "--", "gen"]).split("\n").pop());

async function rpc(method, params) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}

if (a.init === "true") {
  for (const [id, pk] of [[a.pq, gen.pq_pk], [a.ed, gen.ed_pk]]) {
    stellar(["contract", "invoke", "--id", id, "--source-account", a.source, "--network", NETWORK, "--", "init", "--public_key", pk]);
  }
}

const settings = JSON.parse(stellar(["network", "settings", "--network", NETWORK]));
const compute = settings.updated_entry.find((e) => e.contract_compute_v0).contract_compute_v0;

async function sim(label, id, sig) {
  const xdr = stellar(["contract", "invoke", "--id", id, "--source-account", a.source, "--network", NETWORK, "--build-only", "--", "verify", "--payload", gen.payload, "--signature", sig]).split("\n").pop();
  const r = await rpc("simulateTransaction", { transaction: xdr });
  if (r.error) return { label, ok: false, error: String(r.error).slice(0, 200), tx_bytes: Buffer.from(xdr, "base64").length };
  const td = JSON.parse(stellar(["xdr", "decode", "--type", "SorobanTransactionData", "--input", "single-base64", "--output", "json"], r.transactionData));
  return {
    label, ok: true,
    tx_bytes: Buffer.from(xdr, "base64").length,
    rpc_instructions: td.resources.instructions,
    min_resource_fee_stroops: Number(r.minResourceFee),
    percent_of_tx_cpu_limit: +((td.resources.instructions / compute.tx_max_instructions) * 100).toFixed(2),
  };
}

const results = [
  await sim("ed25519_valid", a.ed, gen.ed_sig),
  await sim("ml_dsa_65_valid", a.pq, gen.pq_sig),
  await sim("ed25519_tampered", a.ed, gen.ed_sig_bad),
  await sim("ml_dsa_65_tampered", a.pq, gen.pq_sig_bad),
];
const ed = results[0], pq = results[1];
const out = {
  network: NETWORK,
  note: "verify() simülasyonu; imza argüman olarak gider (gerçek __check_auth'ta yetki girdisinde gider, boyut etkisi benzerdir). DEMO/TESTNET.",
  tx_max_instructions: compute.tx_max_instructions,
  results,
  ratio_fee_pq_over_ed25519: ed.ok && pq.ok ? +(pq.min_resource_fee_stroops / ed.min_resource_fee_stroops).toFixed(2) : null,
  ratio_instructions_pq_over_ed25519: ed.ok && pq.ok ? +(pq.rpc_instructions / ed.rpc_instructions).toFixed(2) : null,
  ratio_tx_bytes_pq_over_ed25519: ed.ok && pq.ok ? +(pq.tx_bytes / ed.tx_bytes).toFixed(2) : null,
};
const text = JSON.stringify(out, null, 2);
if (a.out) writeFileSync(a.out, text + "\n");
console.log(text);
