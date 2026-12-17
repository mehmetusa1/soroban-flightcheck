// Gerçek __check_auth yolu: PQ (ML-DSA-65) ve Ed25519 kontrat hesabından native SAC transferi.
// İşlem zarfını demo hesabı (Ed25519) öder/imzalar; hesabın YETKİSİ yetki girdisindeki imzayla doğrulanır.
// SADECE TESTNET. Gizli anahtar okunmaz; imza/gönderim için `stellar` CLI kullanılır.
// Kullanım: node scripts/testnet-auth.mjs --pq <C...> --ed <C...> --source <alias> [--fund true] [--send true] [--out dosya.json]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Address, Networks, hash, xdr } from "@stellar/stellar-sdk/base";

const NETWORK = "testnet";
const PASS = Networks.TESTNET;
const RPC = "https://soroban-testnet.stellar.org";
const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith("--") ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
for (const k of ["pq", "ed", "source"]) if (!a[k]) throw new Error(`--${k} gerekli`);
const sh = (cmd, args, input) => execFileSync(cmd, args, { input, maxBuffer: 1 << 26, stdio: ["pipe", "pipe", "ignore"] }).toString().trim();
const stellar = (args, input) => sh("stellar", args, input);
const BIN = "target/release/measure.exe";
const NATIVE = stellar(["contract", "id", "asset", "--asset", "native", "--network", NETWORK]);
const demoG = stellar(["keys", "address", a.source]);
const AMOUNT = "10000000"; // 1 XLM (testnet, değersiz)

async function rpc(method, params) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
}

if (a.fund === "true") {
  for (const id of [a.pq, a.ed]) {
    stellar(["contract", "invoke", "--id", NATIVE, "--source-account", a.source, "--network", NETWORK, "--", "transfer", "--from", demoG, "--to", id, "--amount", "100000000"]);
  }
}

async function flow(label, accountId, signMode, tamper) {
  const raw = stellar(["contract", "invoke", "--id", NATIVE, "--source-account", a.source, "--network", NETWORK, "--build-only", "--", "transfer", "--from", accountId, "--to", demoG, "--amount", AMOUNT]).split("\n").pop();
  const sim1 = await rpc("simulateTransaction", { transaction: raw });
  if (sim1.error) return { label, ok: false, stage: "kayıt simülasyonu", error: String(sim1.error).slice(0, 300) };
  const entries = sim1.results[0].auth.map((b) => xdr.SorobanAuthorizationEntry.fromXDR(b, "base64"));
  const exp = (await rpc("getLatestLedger", {})).sequence + 300;
  let signed = 0;
  let payloadHex = "";
  for (const e of entries) {
    if (e.credentials().switch().name !== "sorobanCredentialsAddress") continue;
    const c = e.credentials().address();
    if (Address.fromScAddress(c.address()).toString() !== accountId) continue;
    c.signatureExpirationLedger(exp);
    const pre = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({ networkId: hash(Buffer.from(PASS)), nonce: c.nonce(), signatureExpirationLedger: exp, invocation: e.rootInvocation() }),
    );
    payloadHex = hash(pre.toXDR()).toString("hex");
    const sig = Buffer.from(sh(BIN, [signMode, payloadHex]), "hex");
    if (tamper) sig[100] ^= 1;
    c.signature(xdr.ScVal.scvBytes(sig));
    signed++;
  }
  if (signed !== 1) return { label, ok: false, stage: "yetki girdisi", error: `${signed} girdi imzalandı (1 bekleniyordu)` };

  const env = xdr.TransactionEnvelope.fromXDR(raw, "base64");
  env.v1().tx().operations()[0].body().invokeHostFunctionOp().auth(entries);
  const sim2 = await rpc("simulateTransaction", { transaction: env.toXDR("base64"), authMode: "enforce" });
  if (sim2.error) return { label, ok: false, stage: "imzalı simülasyon (enforce)", error: String(sim2.error).slice(0, 300) };
  const tx = env.v1().tx();
  tx.ext(new xdr.TransactionExt(1, xdr.SorobanTransactionData.fromXDR(sim2.transactionData, "base64")));
  tx.fee(100 + Number(sim2.minResourceFee) + 20000);
  const signedXdr = stellar(["tx", "sign", "--sign-with-key", a.source, "--network", NETWORK], env.toXDR("base64")).split("\n").pop();
  const sizeBytes = Buffer.from(signedXdr, "base64").length;
  const out = {
    label, ok: true, payload: payloadHex, tx_bytes: sizeBytes,
    signature_bytes: signMode === "sign-pq" ? 3309 : 64,
    min_resource_fee_stroops: Number(sim2.minResourceFee),
    xdr: signedXdr,
  };
  if (a.send === "true") {
    const sent = await rpc("sendTransaction", { transaction: signedXdr });
    out.send_status = sent.status;
    let r;
    for (let i = 0; i < 30; i++) {
      r = await rpc("getTransaction", { hash: sent.hash });
      if (r.status !== "NOT_FOUND") break;
      await new Promise((res) => setTimeout(res, 2000));
    }
    out.tx_hash = sent.hash;
    out.final_status = r.status;
    if (r.resultXdr) out.fee_charged_stroops = Number(JSON.parse(stellar(["xdr", "decode", "--type", "TransactionResult", "--input", "single-base64", "--output", "json"], r.resultXdr)).fee_charged);
  }
  return out;
}

const results = [
  await flow("ed25519_account", a.ed, "sign-ed", false),
  await flow("ml_dsa_65_account", a.pq, "sign-pq", false),
  await flow("ml_dsa_65_account_tampered", a.pq, "sign-pq", true),
];
const summary = { network: NETWORK, native_sac: NATIVE, note: "Gerçek __check_auth yolu. DEMO/TESTNET.", results: results.map(({ xdr: _x, ...r }) => r) };
if (a.out) writeFileSync(a.out, JSON.stringify(summary, null, 2) + "\n");
writeFileSync(`${process.env.TEMP ?? "."}/pq-auth-xdrs.json`, JSON.stringify(Object.fromEntries(results.filter((r) => r.xdr).map((r) => [r.label, r.xdr]))));
console.log(JSON.stringify(summary, null, 2));
