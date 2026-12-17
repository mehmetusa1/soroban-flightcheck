// Ücret farkını ağın PARAMETRELERİYLE açıklar: gerçekte tahsil edilen fark ile modelin tahmini karşılaştırılır.
// Model (Soroban kaynak ücreti, yalnızca iki işlem arasındaki FARK için; ortak kalemler birbirini götürür):
//   hesaplama  = ceil(talimat * fee_rate_per_instructions_increment / 10_000)
//   bant       = ceil(boyut * fee_tx_size1_kb / 1024)
//   tarihçe    = ceil((boyut + 300) * fee_historical1_kb / 1024)
// Kullanım: node scripts/explain-fee.mjs [--auth ../../docs/examples/pq-testnet-auth.json]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { xdr } from "@stellar/stellar-sdk/base";

const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
const authPath = a.auth ?? "../../docs/examples/pq-testnet-auth.json";
const auth = JSON.parse(readFileSync(authPath, "utf8"));
const settings = JSON.parse(execFileSync("stellar", ["network", "settings", "--network", "testnet"], { stdio: ["ignore", "pipe", "ignore"] }).toString());
const pick = (k) => settings.updated_entry.find((e) => e[k])[k];
const P = {
  cpu: Number(pick("contract_compute_v0").fee_rate_per_instructions_increment),
  bw: Number(pick("contract_bandwidth_v0").fee_tx_size1_kb),
  hist: Number(pick("contract_historical_data_v0").fee_historical1_kb),
};
const cdiv = (n, d) => Math.ceil(n / d);
const load = (f) => readFileSync(new URL(`../../../docs/examples/${f}`, import.meta.url), "utf8").trim();
function parts(file) {
  const env = xdr.TransactionEnvelope.fromXDR(load(file), "base64");
  const size = Buffer.from(load(file), "base64").length;
  const instr = Number(env.v1().tx().ext().sorobanData().resources().instructions());
  return { size, instr, cpu: cdiv(instr * P.cpu, 10_000), bw: cdiv(size * P.bw, 1024), hist: cdiv((size + 300) * P.hist, 1024) };
}
const ed = parts("pq-signed-ed25519.xdr"), pq = parts("pq-signed-ml-dsa.xdr");
const charged = (l) => auth.results.find((r) => r.label === l).fee_charged_stroops;
const actualDelta = charged("ml_dsa_65_account") - charged("ed25519_account");
const model = { cpu: pq.cpu - ed.cpu, bandwidth: pq.bw - ed.bw, historical: pq.hist - ed.hist };
const predicted = model.cpu + model.bandwidth + model.historical;
const out = {
  network_fee_params: { fee_rate_per_instructions_increment: P.cpu, fee_tx_size1_kb: P.bw, fee_historical1_kb: P.hist },
  ed25519: { ...ed, fee_charged: charged("ed25519_account") },
  ml_dsa_65: { ...pq, fee_charged: charged("ml_dsa_65_account") },
  delta_fee_charged_actual: actualDelta,
  delta_model: { ...model, total: predicted },
  model_error_stroops: predicted - actualDelta,
  share_of_delta_from_size_percent: +(((model.bandwidth + model.historical) / predicted) * 100).toFixed(1),
  caveat: "Model yalnızca iki işlem arasındaki fark içindir; ortak kalemler (taban ücret, ledger girdileri, olaylar) farkı etkilemez. Parametreler ağ yönetişimiyle değişebilir.",
};
console.log(JSON.stringify(out, null, 2));
