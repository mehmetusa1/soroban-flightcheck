// Depoda gizli anahtar sızıntısı var mı? (Stellar gizli anahtarı, PEM özel anahtar, seed cümlesi benzeri)
// Kullanım: node scripts/check-secrets.mjs   (bulgu varsa çıkış kodu 1)
// Bilinçli istisna: sabit tohumlu, değersiz TEST anahtarları kodda bulunur; bunlar gizli anahtar BİÇİMİNDE saklanmaz.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const SKIP_DIRS = new Set(["node_modules", "target", "dist", ".git"]);
const SKIP_EXT = /\.(wasm|png|jpg|jpeg|gif|ico|lock|bak)$/i;
const RULES = [
  { name: "Stellar gizli anahtarı (S…)", re: /\bS[A-Z2-7]{55}\b/ },
  { name: "PEM özel anahtar", re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  { name: "Seed cümlesi (seed phrase) ifadesi", re: /\b(?:seed phrase|mnemonic)\s*[:=]\s*["'`]?(?:[a-z]{3,8}\s+){11,}/i },
];

function* walk(dir) {
  for (const n of readdirSync(dir)) {
    if (SKIP_DIRS.has(n)) continue;
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (st.size < 2_000_000 && !SKIP_EXT.test(n)) yield p;
  }
}

export function scanText(text) {
  return RULES.filter((r) => r.re.test(text)).map((r) => r.name);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}`) {
  const hits = [];
  let files = 0;
  for (const f of walk(ROOT)) {
    files++;
    const found = scanText(readFileSync(f, "utf8"));
    for (const name of found) hits.push(`${relative(ROOT, f)}: ${name}`);
  }
  console.log(`${files} dosya tarandı, ${hits.length} bulgu`);
  for (const h of hits) console.log(" -", h);
  process.exit(hits.length ? 1 : 0);
}
