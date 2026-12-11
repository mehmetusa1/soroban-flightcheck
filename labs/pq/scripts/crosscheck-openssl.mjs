// Bağımsız uygulama çapraz kontrolü: denetlenmemiş RustCrypto `ml-dsa` ile OpenSSL 3.5 (ayrı kod tabanı) karşılıklı doğrulanır.
//   A) RustCrypto imzası  -> OpenSSL doğrular
//   B) OpenSSL imzası     -> Soroban host fonksiyonu (CAP-87) doğrular
//   C) Her iki yönde tek bit bozulmuş imza reddedilir
// Gerekli: OpenSSL >= 3.5 (ML-DSA). Gizli anahtar yalnızca geçici dizinde tutulur ve silinir. DEMO/TESTNET.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONTEXT = "flightcheck-pq-lab:v1";
const BIN = "target/release/measure.exe";
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts }).toString().trim();
const tryRun = (cmd, args) => { try { run(cmd, args); return true; } catch { return false; } };
const hex = (b) => Buffer.from(b).toString("hex");

const ver = run("openssl", ["version"]);
if (!/OpenSSL 3\.(?:[5-9]|\d{2,})/.test(ver) && !/OpenSSL [4-9]\./.test(ver)) throw new Error(`ML-DSA için OpenSSL >= 3.5 gerekir: ${ver}`);

const dir = mkdtempSync(join(tmpdir(), "pqx-"));
const f = (n) => join(dir, n);
// ML-DSA-65 SubjectPublicKeyInfo DER öneki (OID 2.16.840.1.101.3.4.3.18) + 1952 bayt ham anahtar
const SPKI_PREFIX = Buffer.from("308207b2300b0609608648016503040312038207a100", "hex");
const toPem = (raw) => {
  const der = Buffer.concat([SPKI_PREFIX, raw]);
  return `-----BEGIN PUBLIC KEY-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
};
const osslVerify = (pubPem, msg, sig) => {
  writeFileSync(f("pub.pem"), pubPem); writeFileSync(f("m.bin"), msg); writeFileSync(f("s.bin"), sig);
  return tryRun("openssl", ["pkeyutl", "-verify", "-pubin", "-inkey", f("pub.pem"), "-rawin", "-in", f("m.bin"), "-sigfile", f("s.bin"), "-pkeyopt", `context-string:${CONTEXT}`]);
};
// Soroban host'u başarısız doğrulamada işlemi iptal eder (CAP-87); release profilinde bu süreci sonlandırır.
// Yalnızca açıkça "failed verification" ise REJECTED sayılır; başka çökme hata olarak yükseltilir.
const hostVerify = (pk, msg, sig) => {
  try {
    return run(BIN, ["host-verify", hex(pk), hex(msg), hex(sig)]);
  } catch (e) {
    if (String(e.stderr ?? "").includes("failed verification")) return "REJECTED";
    throw e;
  }
};
const flip = (b) => { const c = Buffer.from(b); c[100] ^= 1; return c; };

const results = {};
try {
  // A) RustCrypto -> OpenSSL
  const gen = JSON.parse(run(BIN, ["gen"]));
  const pk = Buffer.from(gen.pq_pk, "hex"), msg = Buffer.from(gen.payload, "hex"), sig = Buffer.from(gen.pq_sig, "hex");
  results.A_rustcrypto_sig_verified_by_openssl = osslVerify(toPem(pk), msg, sig);
  results.C1_tampered_rustcrypto_sig_rejected_by_openssl = !osslVerify(toPem(pk), msg, flip(sig));
  results.C1b_wrong_context_rejected_by_openssl = !(() => { writeFileSync(f("pub.pem"), toPem(pk)); writeFileSync(f("m.bin"), msg); writeFileSync(f("s.bin"), sig); return tryRun("openssl", ["pkeyutl", "-verify", "-pubin", "-inkey", f("pub.pem"), "-rawin", "-in", f("m.bin"), "-sigfile", f("s.bin"), "-pkeyopt", "context-string:baska-uygulama"]); })();

  // B) OpenSSL -> Soroban host
  run("openssl", ["genpkey", "-algorithm", "ML-DSA-65", "-out", f("sk.pem")]);
  run("openssl", ["pkey", "-in", f("sk.pem"), "-pubout", "-outform", "DER", "-out", f("pub.der")]);
  const der = readFileSync(f("pub.der"));
  if (!der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX) || der.length !== SPKI_PREFIX.length + 1952) throw new Error("beklenmeyen SPKI biçimi");
  const opk = der.subarray(SPKI_PREFIX.length);
  const omsg = Buffer.from("flightcheck-openssl-imza-testi-32b!!".padEnd(32, "x").slice(0, 32));
  writeFileSync(f("om.bin"), omsg);
  run("openssl", ["pkeyutl", "-sign", "-inkey", f("sk.pem"), "-rawin", "-in", f("om.bin"), "-out", f("os.bin"), "-pkeyopt", `context-string:${CONTEXT}`]);
  const osig = readFileSync(f("os.bin"));
  results.openssl_signature_bytes = osig.length;
  results.B_openssl_sig_accepted_by_soroban_host = hostVerify(opk, omsg, osig) === "ACCEPTED";
  results.C2_tampered_openssl_sig_rejected_by_soroban_host = hostVerify(opk, omsg, flip(osig)) === "REJECTED";
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const ok = Object.entries(results).filter(([k]) => /^[ABC]/.test(k)).every(([, v]) => v === true);
console.log(JSON.stringify({ openssl: ver, results, all_passed: ok }, null, 2));
process.exit(ok ? 0 : 1);
