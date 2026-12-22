// Derleme: core'u TypeScript'ten JS'e çevirir (Node tip silme), Ledger kütüphanelerini esbuild ile
// paketler, Stellar "/base" tarayıcı paketini üretir, Attack Lab örneklerini gömer.
// Çıktı: apps/web/dist (statik, sunucu gerekmez).
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const dist = new URL("dist/", import.meta.url);
const p = (u, rel) => new URL(rel, u);

rmSync(dist, { recursive: true, force: true });
mkdirSync(p(dist, "vendor/"), { recursive: true });

// 1) core (TS → JS), Stellar içe aktarımını yerel shim'e yönlendir.
const ts = readFileSync(p(root, "packages/core/src/index.ts"), "utf8");
const js = stripTypeScriptTypes(ts, { mode: "strip" }).replace('from "@stellar/stellar-sdk/base"', 'from "./stellar-base-shim.js"');
writeFileSync(p(dist, "core.js"), js);

// 1b) imzalayıcılar (TS → JS)
const sg = readFileSync(p(root, "packages/core/src/signer.ts"), "utf8");
writeFileSync(
  p(dist, "signer.js"),
  stripTypeScriptTypes(sg, { mode: "strip" })
    .replace('from "@stellar/stellar-sdk/base"', 'from "./stellar-base-shim.js"')
    .replace('from "./index.ts"', 'from "./core.js"'),
);

// 1c) gerçek Ledger taşıma katmanı (esbuild ile paketlenir)
await build({
  entryPoints: [fileURLToPath(new URL("src/ledger-entry.js", import.meta.url))],
  outfile: fileURLToPath(new URL("dist/ledger.js", import.meta.url)),
  bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, legalComments: "none",
  define: { global: "globalThis" },
  inject: [fileURLToPath(new URL("src/buffer-shim.js", import.meta.url))],
  logLevel: "warning",
});

// 2) Stellar tarayıcı paketi: yalnızca "@stellar/stellar-sdk/base" alt yolu (ağ/RPC kodu YOK) esbuild ile paketlenir.
//    Lisanslar: SDK (Apache-2.0) ve pakete giren bağımlılıkların bildirimi vendor/ altına yazılır.
const sdk = new URL("node_modules/@stellar/stellar-sdk/", root);
const sdkVersion = JSON.parse(readFileSync(p(sdk, "package.json"), "utf8")).version;
const base = await build({
  entryPoints: [fileURLToPath(new URL("src/stellar-base-entry.js", import.meta.url))],
  outfile: fileURLToPath(new URL("dist/vendor/stellar-sdk-base.min.js", import.meta.url)),
  bundle: true, format: "iife", globalName: "StellarBase", platform: "browser", target: "es2022", minify: true, legalComments: "none",
  define: { global: "globalThis" },
  inject: [fileURLToPath(new URL("src/buffer-shim.js", import.meta.url))],
  metafile: true, logLevel: "warning", absWorkingDir: fileURLToPath(new URL("./", import.meta.url)),
});
copyFileSync(p(sdk, "LICENSE"), p(dist, "vendor/STELLAR-SDK-LICENSE.txt"));
const bundled = new Map(); // paket adı -> kök klasör (depo köküne göre)
for (const input of Object.keys(base.metafile.inputs)) {
  const f = input.replace(/\\/g, "/");
  const m = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(f);
  if (m && !bundled.has(m[2])) bundled.set(m[2], m[1]);
}
const notices = [...bundled.entries()].sort(([a], [c]) => a.localeCompare(c)).map(([name, dir]) => {
  let pkg = JSON.parse(readFileSync(new URL(dir + "/package.json", import.meta.url), "utf8"));
  // SDK'nın içine gömdüğü kopyanın package.json'ı bilgisiz olabilir (@stellar/js-xdr): aynı adlı kök paketten okunur.
  if (!pkg.name) pkg = JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), "utf8"));
  return `${pkg.name}@${pkg.version}  ${typeof pkg.license === "string" ? pkg.license : JSON.stringify(pkg.license)}`;
});
writeFileSync(p(dist, "vendor/THIRD-PARTY-NOTICES.txt"),
  `Bu pakette birlikte dağıtılan açık kaynak bileşenler (esbuild ile vendor/stellar-sdk-base.min.js içine paketlenmiştir).\n\n` + notices.join("\n") + "\n");
writeFileSync(p(dist, "stellar-base-shim.js"),
  `// @stellar/stellar-sdk ${sdkVersion} "/base" (Apache-2.0) tarayıcı paketi window.StellarBase olarak yüklenir.\nconst SB = globalThis.StellarBase;\nexport const { Address, Keypair, StrKey, TransactionBuilder, hash, scValToNative, xdr } = SB;\n`);

// 3) Attack Lab örnekleri (gerçek testnet simülasyonundan)
const lab = (n) => readFileSync(p(root, `docs/examples/lab/${n}`), "utf8");
const examples = [
  ["1-hidden-drainer", "1 · Gizli drainer (Airdrop Claim)"],
  ["2-admin-hijack", "2 · Admin Hijack (bakım görünümlü kod değişimi)"],
  ["3-clean", "3 · Temiz işlem (deposit)"],
  ["4-archived-restore", "4 · Arşivlenmiş kayıt geri yükleme (yüksek ücret)"],
].map(([id, title]) => ({ id, title, xdr: lab(`${id}.xdr`).trim(), simulation: JSON.parse(lab(`${id}.simulation.json`)) }));
writeFileSync(p(dist, "examples.js"), `export const EXAMPLES = ${JSON.stringify(examples, null, 1)};\n`);

// 4) statik dosyalar
for (const f of ["index.html", "app.js", "i18n.js", "style.css"]) copyFileSync(p(new URL("src/", import.meta.url), f), p(dist, f));
console.log("dist hazır: apps/web/dist");
