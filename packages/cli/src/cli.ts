#!/usr/bin/env node
// flightcheck snapshot --bench bench.json [--out flightcheck.snapshot.json]
// flightcheck diff --base base.snapshot.json --head head.bench.json|head.snapshot.json
//                  [--config flightcheck.toml] [--md out.md] [--network testnet]
// flightcheck decode --xdr <base64|@dosya> [--network testnet|local] [--expected-recipient G...] [--simulation sim.json] [--fail-on block|review] [--pq true] [--json]
// Çıkış kodu: 0 = eşik aşılmadı, 1 = eşik aşıldı, 2 = kullanım hatası.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  assertNetworkAllowed, diffSnapshots, renderMarkdown, snapshotFromBench,
  thresholdsFromToml, DEFAULT_THRESHOLDS,
} from "./lib.ts";
import type { BenchReport, Snapshot } from "./lib.ts";
import { analyzeWithSimulation, decodeTransaction, renderReport } from "@flightcheck/core";

function parseArgs(argv: string[]): { cmd: string; opts: Record<string, string> } {
  const [cmd = "", ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) throw new Error(`beklenmeyen argüman: ${a}`);
    const v = rest[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${a} bir değer bekliyor`);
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

function main(): number {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const configPath = opts["config"] ?? "flightcheck.toml";
  const configText = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  assertNetworkAllowed(configText, opts["network"] ?? "testnet");

  if (cmd === "snapshot") {
    if (!opts["bench"]) throw new Error("--bench gerekli");
    const snap = snapshotFromBench(readJson<BenchReport>(opts["bench"]));
    const out = opts["out"] ?? "flightcheck.snapshot.json";
    writeFileSync(out, JSON.stringify(snap, null, 2) + "\n");
    console.error(`snapshot yazıldı: ${out} (${Object.keys(snap.functions).length} fonksiyon)`);
    return 0;
  }

  if (cmd === "diff") {
    if (!opts["base"] || !opts["head"]) throw new Error("--base ve --head gerekli");
    const th = configText ? thresholdsFromToml(configText) : DEFAULT_THRESHOLDS;
    const result = diffSnapshots(loadSnapshot(opts["base"]), loadSnapshot(opts["head"]), th);
    const md = renderMarkdown(result, th, { base: "base", head: "head" });
    if (opts["md"]) writeFileSync(opts["md"], md);
    console.log(md);
    return result.failed ? 1 : 0;
  }

  if (cmd === "decode") {
    const raw = opts["xdr"];
    if (!raw) throw new Error("--xdr gerekli (base64 veya @dosya)");
    const xdrText = (raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw).trim();
    const tx = decodeTransaction(xdrText, opts["network"] ?? "testnet");
    const sim = opts["simulation"] ? JSON.parse(readFileSync(opts["simulation"], "utf8")) : {};
    const result = analyzeWithSimulation(tx, sim, { expectedRecipients: opts["expected-recipient"] ? opts["expected-recipient"].split(",") : undefined, pqReadiness: opts["pq"] === "true" });
    console.log(opts["json"] === "true" ? JSON.stringify({ tx, ...result }, null, 2) : renderReport(tx, result));
    const failOn = opts["fail-on"] ?? "block";
    return result.verdict === "block" || (failOn === "review" && result.verdict === "review") ? 1 : 0;
  }

  console.error("kullanım: flightcheck <snapshot|diff|decode> ...");
  return 2;
}

try {
  process.exit(main());
} catch (e) {
  console.error(`hata: ${(e as Error).message}`);
  process.exit(2);
}
