#!/usr/bin/env node
// flightcheck snapshot --bench bench.json [--out flightcheck.snapshot.json]
// flightcheck diff --base base.snapshot.json --head head.bench.json|head.snapshot.json
//                  [--config flightcheck.toml] [--md out.md] [--network testnet]
// flightcheck decode --xdr <base64|@file> [--network testnet|local] [--expected-recipient G...] [--simulation sim.json] [--fail-on block|review] [--pq true] [--json true]
//                   [--intent intent.json] [--decimals C...=7,C...=6] [--receipt out.html]
// Her komutta: [--lang en|tr]  (varsayılan en; ortam değişkeni FLIGHTCHECK_LANG de olur)
// Çıkış kodu: 0 = eşik aşılmadı, 1 = eşik aşıldı, 2 = kullanım hatası.
// Exit code:  0 = no threshold exceeded, 1 = threshold exceeded, 2 = usage error.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  assertNetworkAllowed, diffSnapshots, errorText, LocalizedError, renderMarkdown, snapshotFromBench,
  thresholdsFromToml, DEFAULT_THRESHOLDS,
} from "./lib.ts";
import type { BenchReport, Lang, Snapshot } from "./lib.ts";
import { analyzeWithSimulation, decodeTransaction, formatImpact, parseIntent, renderReceipt, renderReport, summarizeImpact } from "@flightcheck/core";

/** Dil: --lang, yoksa FLIGHTCHECK_LANG, yoksa "en". Geçersiz değer sessizce yutulmaz. */
function detectLang(argv: string[]): Lang {
  const i = argv.indexOf("--lang");
  const raw = i >= 0 ? argv[i + 1] : process.env["FLIGHTCHECK_LANG"];
  if (raw === undefined || raw === "") return "en";
  if (raw === "tr" || raw === "en") return raw;
  throw new LocalizedError(`geçersiz --lang değeri: "${raw}" (tr veya en)`, `invalid --lang value: "${raw}" (use tr or en)`);
}

function parseArgs(argv: string[]): { cmd: string; opts: Record<string, string> } {
  const [cmd = "", ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) throw new LocalizedError(`beklenmeyen argüman: ${a}`, `unexpected argument: ${a}`);
    const v = rest[i + 1];
    if (v === undefined || v.startsWith("--")) throw new LocalizedError(`${a} bir değer bekliyor`, `${a} expects a value`);
    opts[a.slice(2)] = v;
    i++;
  }
  return { cmd, opts };
}

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;

function loadSnapshot(p: string): Snapshot {
  const j = readJson<Snapshot | BenchReport>(p);
  return "scenarios" in j ? snapshotFromBench(j) : j;
}

const need = (opts: Record<string, string>, k: string, tr: string, en: string): string => {
  const v = opts[k];
  if (!v) throw new LocalizedError(tr, en);
  return v;
};

/** "C...=7,C...=6": ondalık sayısı token başına verilir; tek bir sayı her tokena uygulanmaz. */
function parseDecimals(raw: string | undefined): Record<string, number> {
  if (raw === undefined) return {};
  return Object.fromEntries(raw.split(",").map((pair) => {
    const m = /^(C[A-Z2-7]{55})=(\d{1,2})$/.exec(pair.trim());
    if (!m || Number(m[2]) > 38) throw new LocalizedError("--decimals KONTRAT=sayı biçiminde olmalı", "--decimals must look like CONTRACT=number");
    return [m[1]!, Number(m[2])];
  }));
}

function main(lang: Lang): number {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const configPath = opts["config"] ?? "flightcheck.toml";
  const configText = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  assertNetworkAllowed(configText, opts["network"] ?? "testnet");

  if (cmd === "snapshot") {
    const bench = need(opts, "bench", "--bench gerekli", "--bench is required");
    const snap = snapshotFromBench(readJson<BenchReport>(bench));
    const out = opts["out"] ?? "flightcheck.snapshot.json";
    writeFileSync(out, JSON.stringify(snap, null, 2) + "\n");
    const count = Object.keys(snap.functions).length;
    console.error(lang === "en" ? `snapshot written: ${out} (${count} functions)` : `snapshot yazıldı: ${out} (${count} fonksiyon)`);
    return 0;
  }

  if (cmd === "diff") {
    if (!opts["base"] || !opts["head"]) throw new LocalizedError("--base ve --head gerekli", "--base and --head are required");
    const th = configText ? thresholdsFromToml(configText) : DEFAULT_THRESHOLDS;
    const result = diffSnapshots(loadSnapshot(opts["base"]), loadSnapshot(opts["head"]), th, lang);
    const md = renderMarkdown(result, th, { base: "base", head: "head" }, lang);
    if (opts["md"]) writeFileSync(opts["md"], md);
    console.log(md);
    return result.failed ? 1 : 0;
  }

  if (cmd === "decode") {
    const raw = need(opts, "xdr", "--xdr gerekli (base64 veya @dosya)", "--xdr is required (base64 or @file)");
    const xdrText = (raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw).trim();
    const tx = decodeTransaction(xdrText, opts["network"] ?? "testnet");
    const sim = opts["simulation"] ? JSON.parse(readFileSync(opts["simulation"], "utf8")) : {};
    const result = analyzeWithSimulation(tx, sim, {
      expectedRecipients: opts["expected-recipient"] ? opts["expected-recipient"].split(",") : undefined,
      pqReadiness: opts["pq"] === "true",
      lang,
      intent: opts["intent"] !== undefined ? parseIntent(readFileSync(opts["intent"], "utf8")) : undefined,
    });
    const impact = summarizeImpact(tx, sim, { decimals: parseDecimals(opts["decimals"]) });
    if (opts["receipt"]) writeFileSync(opts["receipt"], renderReceipt(tx, result, impact, lang));
    console.log(opts["json"] === "true" ? JSON.stringify({ tx, ...result, impact }, null, 2) : `${renderReport(tx, result, lang)}\n\n${formatImpact(impact, lang)}`);
    const failOn = opts["fail-on"] ?? "block";
    return result.verdict === "block" || (failOn === "review" && result.verdict === "review") ? 1 : 0;
  }

  console.error(lang === "en" ? "usage: flightcheck <snapshot|diff|decode> ... [--lang en|tr]" : "kullanım: flightcheck <snapshot|diff|decode> ... [--lang en|tr]");
  return 2;
}

let lang: Lang = "en";
try {
  lang = detectLang(process.argv.slice(2));
  // --lang ayrıca opts içinde de görünür; main() onu yok sayar (bilinmeyen seçenekler zaten yok sayılır).
  process.exit(main(lang));
} catch (e) {
  console.error(`${lang === "en" ? "error" : "hata"}: ${errorText(e, lang)}`);
  process.exit(2);
}
