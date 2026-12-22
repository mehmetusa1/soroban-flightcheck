import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../src/cli.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const root = new URL("../../../", import.meta.url);
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, FLIGHTCHECK_LANG: "", ...env } });

const mlDsaXdr = new URL("docs/examples/pq-signed-ml-dsa.xdr", root);
const xdrFile = mlDsaXdr.pathname.replace(/^\/([A-Za-z]:)/, "$1");

test("cli decode: varsayılan İngilizce, --lang tr Türkçe", () => {
  const en = run(["decode", "--xdr", `@${xdrFile}`, "--pq", "true"]);
  assert.equal(en.status, 0, en.stderr);
  assert.match(en.stdout, /pre-signing analysis/);
  assert.match(en.stdout, /Verdict: ✅ No hidden risk found/);
  assert.doesNotMatch(en.stdout, /[çğıöşüÇĞİÖŞÜ]/);
  const tr = run(["decode", "--xdr", `@${xdrFile}`, "--pq", "true", "--lang", "tr"]);
  assert.equal(tr.status, 0, tr.stderr);
  assert.match(tr.stdout, /imza öncesi analiz/);
  assert.match(tr.stdout, /Karar: ✅ Gizli risk bulunmadı/);
});

test("cli: ortam değişkeni FLIGHTCHECK_LANG=tr dili belirler; --lang onu geçersiz kılar", () => {
  const viaEnv = run(["decode", "--xdr", `@${xdrFile}`], { FLIGHTCHECK_LANG: "tr" });
  assert.match(viaEnv.stdout, /Karar:/);
  const override = run(["decode", "--xdr", `@${xdrFile}`, "--lang", "en"], { FLIGHTCHECK_LANG: "tr" });
  assert.match(override.stdout, /Verdict:/);
});

test("cli: geçersiz dil ve mainnet reddi iki dilde anlaşılır hata verir (çıkış 2)", () => {
  const bad = run(["decode", "--xdr", "x", "--lang", "de"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /invalid --lang value/);
  const mainEn = run(["decode", "--xdr", "x", "--network", "mainnet", "--lang", "en"]);
  assert.equal(mainEn.status, 2);
  assert.match(mainEn.stderr, /^error: Network "mainnet" is not allowed/);
  const mainTr = run(["decode", "--xdr", "x", "--network", "mainnet", "--lang", "tr"]);
  assert.equal(mainTr.status, 2);
  assert.match(mainTr.stderr, /^hata: Ağ "mainnet" izinli değil/);
});

test("cli diff: İngilizce markdown, eşik aşımı çıkış kodu 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-cli-"));
  const f = (name: string, cpu: number) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify({ version: 1, sdk: "t", wasm_size_bytes: 100, functions: { deposit: { cpu, mem: 1000, read_entries: 1, write_entries: 1, write_bytes: 10 } } }));
    return p;
  };
  const r = run(["diff", "--base", f("base.json", 1000), "--head", f("head.json", 2000), "--config", join(dir, "none.toml")]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Result: ❌/);
  assert.match(r.stdout, /Function \| CPU \(instructions\)/);
});

const labPath = (n: string) => new URL(`docs/examples/lab/${n}`, root).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const lab3 = ["decode", "--xdr", `@${labPath("3-clean.xdr")}`, "--simulation", labPath("3-clean.simulation.json")];

test("cli decode: etki tablosu metinde ve --json çıktısında", () => {
  const text = run(lab3);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Impact table/);
  assert.match(text.stdout, /Balance\(/);
  const json = JSON.parse(run([...lab3, "--json", "true"]).stdout);
  assert.equal(json.impact.coverage, "args+simulation");
});

test("cli --intent: uyuşmayan niyet çıkış 1, bozuk niyet çıkış 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-intent-"));
  const file = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p; };
  const wrong = run([...lab3, "--intent", file("w.json", JSON.stringify({ contract: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM", fn: "swap" }))]);
  assert.equal(wrong.status, 1, wrong.stderr);
  assert.match(wrong.stdout, /Does not match the declared intent/);
  const broken = run([...lab3, "--intent", file("b.json", "{}")]);
  assert.equal(broken.status, 2);
  assert.match(broken.stderr, /invalid intent/);
});

test("cli --decimals ve --receipt", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-receipt-"));
  const out = join(dir, "r.html");
  const r = run([...lab3, "--receipt", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(out, "utf8"), /Impact table/);
  const bad = run([...lab3, "--decimals", "7"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--decimals/);
});

test("cli --intent boş değer: kontrol sessizce atlanmaz", () => {
  assert.equal(run([...lab3, "--intent", ""]).status, 2);
});
