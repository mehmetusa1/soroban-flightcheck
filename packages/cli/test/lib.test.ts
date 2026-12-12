import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSnapshots, parseToml, thresholdsFromToml, assertNetworkAllowed } from "../src/lib.ts";
import type { Snapshot, Thresholds } from "../src/lib.ts";

const m = (cpu: number, mem = 1000) => ({ cpu, mem, read_entries: 1, write_entries: 1, write_bytes: 10 });
const snap = (fns: Record<string, ReturnType<typeof m>>): Snapshot => ({ version: 1, sdk: "t", wasm_size_bytes: 100, functions: fns });
const th: Thresholds = { cpu_increase_pct: 10, memory_increase_pct: 15, fail_on_new_function: false };

test("eşik altı artış geçer", () => {
  const r = diffSnapshots(snap({ a: m(1000) }), snap({ a: m(1090) }), th);
  assert.equal(r.failed, false);
  assert.equal(r.rows[0]!.status, "ok");
});

test("CPU eşiği aşılırsa CI kırılır", () => {
  const r = diffSnapshots(snap({ a: m(1000) }), snap({ a: m(1200) }), th);
  assert.equal(r.failed, true);
  assert.equal(r.rows[0]!.status, "exceeded");
});

test("RAM eşiği ayrı değerlendirilir", () => {
  const r = diffSnapshots(snap({ a: m(1000, 1000) }), snap({ a: m(1000, 1200) }), th);
  assert.equal(r.failed, true);
});

test("yeni fonksiyon yalnızca fail_on_new_function ile kırar", () => {
  const base = snap({ a: m(1000) });
  const head = snap({ a: m(1000), b: m(500) });
  assert.equal(diffSnapshots(base, head, th).failed, false);
  assert.equal(diffSnapshots(base, head, { ...th, fail_on_new_function: true }).failed, true);
});

test("iyileşme ve kaldırılan fonksiyon raporlanır, kırmaz", () => {
  const r = diffSnapshots(snap({ a: m(1000), b: m(10) }), snap({ a: m(500) }), th);
  assert.equal(r.failed, false);
  assert.deepEqual(r.rows.map((x) => x.status), ["improved", "removed"]);
});

test("toml: bölüm, sayı, bool, liste, yorum", () => {
  const t = parseToml('[network]\nallowed = ["testnet", "local"] # not\n[thresholds]\ncpu_increase_pct = 5\nfail_on_new_function = true\n');
  assert.deepEqual(t["network"]!["allowed"], ["testnet", "local"]);
  const th2 = thresholdsFromToml('[thresholds]\ncpu_increase_pct = 5\nfail_on_new_function = true\n');
  assert.equal(th2.cpu_increase_pct, 5);
  assert.equal(th2.memory_increase_pct, 15);
  assert.equal(th2.fail_on_new_function, true);
});

test("mainnet reddedilir, testnet/local geçer", () => {
  const cfg = '[network]\nallowed = ["testnet", "local"]\n';
  assert.throws(() => assertNetworkAllowed(cfg, "mainnet"), /mainnet/);
  assert.doesNotThrow(() => assertNetworkAllowed(cfg, "testnet"));
  assert.doesNotThrow(() => assertNetworkAllowed(cfg, "local"));
});

import { sharedModuleCost } from "../src/lib.ts";
import type { DiffRow } from "../src/lib.ts";

const row = (name: string, b: number, h: number): DiffRow => ({
  name, status: "ok", reasons: [],
  base: { cpu: b, mem: 1, write_entries: 0, write_bytes: 0 } as never,
  head: { cpu: h, mem: 1, write_entries: 0, write_bytes: 0 } as never,
});

test("ortak modül maliyeti: dokunulmayan fonksiyonların sabit artışı ayrılır, özgün artış kalır", () => {
  const rows = [row("a", 1000, 1100), row("b", 2000, 2100), row("c", 3000, 3100), row("hot", 4000, 4600)];
  const r = sharedModuleCost(rows, { base: 100, head: 160 })!;
  assert.equal(r.cpuDelta, 100);
  assert.deepEqual(r.specific, [{ name: "hot", cpuDelta: 500 }]);
});

test("ortak modül maliyeti: boyut değişmediyse, az fonksiyon varsa veya biri ucuzladıysa raporlanmaz", () => {
  const rows = [row("a", 1000, 1100), row("b", 2000, 2100), row("c", 3000, 3100)];
  assert.equal(sharedModuleCost(rows, { base: 100, head: 100 }), undefined);
  assert.equal(sharedModuleCost(rows.slice(0, 2), { base: 100, head: 120 }), undefined);
  assert.equal(sharedModuleCost([...rows, row("fast", 500, 400)], { base: 100, head: 120 }), undefined);
});

// ---------- dil (tr / en) ----------
import { errorText, renderMarkdown } from "../src/lib.ts";

test("lang: markdown iki dilde üretilir; marker, sayılar ve karar dilden bağımsızdır", () => {
  const base = snap({ deposit: m(1000), get: m(500) });
  const head = snap({ deposit: m(1600), get: m(500) });
  const tr = diffSnapshots(base, head, th, "tr");
  const en = diffSnapshots(base, head, th, "en");
  assert.equal(tr.failed, true);
  assert.equal(en.failed, true);
  const mdTr = renderMarkdown(tr, th, { base: "base", head: "head" }, "tr");
  const mdEn = renderMarkdown(en, th, { base: "base", head: "head" }, "en");
  assert.ok(mdTr.includes("<!-- flightcheck-diff -->") && mdEn.includes("<!-- flightcheck-diff -->"));
  assert.match(mdTr, /eşik aşıldı/);
  assert.match(mdTr, /Sonuç: ❌ 1 fonksiyon/);
  assert.match(mdEn, /threshold exceeded/);
  assert.match(mdEn, /Result: ❌ 1 function\(s\) exceeded the threshold → CI failed/);
  assert.match(mdEn, /CPU \+60\.0% \(threshold \+10%\)/);
  assert.doesNotMatch(mdEn, /[çğıöşüÇĞİÖŞÜ]/);
  // varsayılan (lang verilmezse) Türkçe kalır: eski çağıranlar bozulmaz
  assert.match(renderMarkdown(diffSnapshots(base, head, th), th, { base: "b", head: "h" }), /Sonuç:/);
});

test("lang: hata iletileri iki dilde, ileti (message) Türkçe kalır", () => {
  let err: unknown;
  try { assertNetworkAllowed("", "mainnet"); } catch (e) { err = e; }
  assert.match(errorText(err, "tr"), /izinli değil/);
  assert.match(errorText(err, "en"), /is not allowed/);
  assert.match((err as Error).message, /izinli değil/);
  assert.equal(errorText(new Error("plain"), "en"), "plain");
});
