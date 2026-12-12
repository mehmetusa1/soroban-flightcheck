// FlightCheck: snapshot, diff ve eşik mantığı. Sıfır bağımlılık, Node >=22.18
// (TypeScript tip silme ile doğrudan çalışır). DEMO / TESTNET ONLY.

export type Lang = "tr" | "en";
const L = (lang: Lang | undefined, tr: string, en: string): string => (lang === "en" ? en : tr);

/** İleti Türkçe kalır (geriye uyum); `en` İngilizce karşılığı taşır. Bağımlılık eklememek için burada tanımlıdır. */
export class LocalizedError extends Error {
  readonly en: string;
  constructor(tr: string, en: string) {
    super(tr);
    this.name = "LocalizedError";
    this.en = en;
  }
}
/** Herhangi bir hatadan istenen dildeki iletiyi seçer. */
export function errorText(e: unknown, lang: Lang | undefined): string {
  if (e instanceof Error) {
    const en = (e as { en?: unknown }).en;
    return lang === "en" && typeof en === "string" ? en : e.message;
  }
  return String(e);
}

export interface BenchResources {
  instructions: number;
  mem_bytes: number;
  memory_read_entries: number;
  write_entries: number;
  write_bytes: number;
  [k: string]: number;
}

export interface BenchReport {
  sdk: string;
  wasm_file: string;
  wasm_size_bytes: number;
  scenarios: { function: string; native?: BenchResources; wasm: BenchResources }[];
}

export interface FnMetrics {
  cpu: number;
  mem: number;
  read_entries: number;
  write_entries: number;
  write_bytes: number;
}

export interface Snapshot {
  version: 1;
  sdk: string;
  wasm_size_bytes: number;
  // Ücret/rent alanları bilerek yok: test ortamı başlangıç TTL'ine bağlı, gösterge niteliğinde.
  functions: Record<string, FnMetrics>;
}

export interface Thresholds {
  cpu_increase_pct: number;
  memory_increase_pct: number;
  fail_on_new_function: boolean;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  cpu_increase_pct: 10,
  memory_increase_pct: 15,
  fail_on_new_function: false,
};

export function snapshotFromBench(b: BenchReport): Snapshot {
  const functions: Record<string, FnMetrics> = {};
  for (const s of b.scenarios) {
    functions[s.function] = {
      cpu: s.wasm.instructions,
      mem: s.wasm.mem_bytes,
      read_entries: s.wasm.memory_read_entries,
      write_entries: s.wasm.write_entries,
      write_bytes: s.wasm.write_bytes,
    };
  }
  return { version: 1, sdk: b.sdk, wasm_size_bytes: b.wasm_size_bytes, functions };
}

/** flightcheck.toml içindeki basit alt kümeyi okur: [bölüm], anahtar = değer, # yorum. */
export function parseToml(text: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      section = sec[1]!.trim();
      out[section] ??= {};
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!kv) throw new LocalizedError(`TOML satırı anlaşılamadı: ${raw}`, `Could not parse TOML line: ${raw}`);
    const v = kv[2]!.trim();
    let val: unknown;
    if (v === "true" || v === "false") val = v === "true";
    else if (/^-?\d+(\.\d+)?$/.test(v)) val = Number(v);
    else if (v.startsWith("[")) val = JSON.parse(v);
    else if (/^".*"$/.test(v)) val = JSON.parse(v);
    else throw new LocalizedError(`TOML değeri anlaşılamadı: ${raw}`, `Could not parse TOML value: ${raw}`);
    (out[section] ??= {})[kv[1]!] = val;
  }
  return out;
}

export function thresholdsFromToml(text: string): Thresholds {
  const t = parseToml(text)["thresholds"] ?? {};
  return {
    cpu_increase_pct: num(t["cpu_increase_pct"], DEFAULT_THRESHOLDS.cpu_increase_pct),
    memory_increase_pct: num(t["memory_increase_pct"], DEFAULT_THRESHOLDS.memory_increase_pct),
    fail_on_new_function: t["fail_on_new_function"] === true,
  };
}

/** Ağ politikası: bu demo yalnızca testnet/local ile çalışır. */
export function assertNetworkAllowed(tomlText: string, requested: string): void {
  const allowed = (parseToml(tomlText)["network"]?.["allowed"] as string[] | undefined) ?? ["testnet", "local"];
  if (!allowed.includes(requested)) {
    throw new LocalizedError(
      `Ağ "${requested}" izinli değil (izinli: ${allowed.join(", ")}). Bu demo mainnet'i desteklemez.`,
      `Network "${requested}" is not allowed (allowed: ${allowed.join(", ")}). This demo does not support mainnet.`,
    );
  }
}

function num(v: unknown, d: number): number {
  return typeof v === "number" ? v : d;
}

export type RowStatus = "ok" | "improved" | "exceeded" | "new" | "removed";

export interface DiffRow {
  name: string;
  status: RowStatus;
  base?: FnMetrics;
  head?: FnMetrics;
  cpuPct?: number;
  memPct?: number;
  reasons: string[];
}

export interface DiffResult {
  rows: DiffRow[];
  failed: boolean;
  wasmSize: { base: number; head: number };
  /** WASM boyutu değiştiyse ve her ortak fonksiyon pahalandıysa: ortak (modül yükleme) payı ve fonksiyona özgü artışlar. */
  shared?: { cpuDelta: number; specific: { name: string; cpuDelta: number }[] };
}

/** Modül büyüyünce her çağrıya binen yükleme maliyetini, fonksiyona özgü artıştan ayırır (yalnızca bilgi). */
export function sharedModuleCost(rows: DiffRow[], wasmSize: { base: number; head: number }): DiffResult["shared"] {
  if (wasmSize.base === wasmSize.head) return undefined;
  const both = rows.filter((r) => r.base && r.head);
  if (both.length < 3) return undefined;
  const deltas = both.map((r) => ({ name: r.name, d: r.head!.cpu - r.base!.cpu }));
  const shared = Math.min(...deltas.map((x) => x.d));
  if (shared <= 0) return undefined;
  return {
    cpuDelta: shared,
    specific: deltas.filter((x) => x.d - shared > 0).map((x) => ({ name: x.name, cpuDelta: x.d - shared })).sort((a, b) => b.cpuDelta - a.cpuDelta),
  };
}

function pct(base: number, head: number): number {
  if (base === 0) return head === 0 ? 0 : Infinity;
  return ((head - base) / base) * 100;
}

export function diffSnapshots(base: Snapshot, head: Snapshot, th: Thresholds, lang?: Lang): DiffResult {
  const names = [...new Set([...Object.keys(base.functions), ...Object.keys(head.functions)])].sort();
  const rows: DiffRow[] = [];
  for (const name of names) {
    const b = base.functions[name];
    const h = head.functions[name];
    if (!b && h) {
      rows.push({
        name, status: "new", head: h,
        reasons: th.fail_on_new_function ? [L(lang, "yeni fonksiyon (fail_on_new_function)", "new function (fail_on_new_function)")] : [],
      });
      continue;
    }
    if (b && !h) {
      rows.push({ name, status: "removed", base: b, reasons: [] });
      continue;
    }
    const cpuPct = pct(b!.cpu, h!.cpu);
    const memPct = pct(b!.mem, h!.mem);
    const reasons: string[] = [];
    if (cpuPct > th.cpu_increase_pct) reasons.push(`CPU ${fmtPct(cpuPct)} (${L(lang, "eşik", "threshold")} +${th.cpu_increase_pct}%)`);
    if (memPct > th.memory_increase_pct) reasons.push(`RAM ${fmtPct(memPct)} (${L(lang, "eşik", "threshold")} +${th.memory_increase_pct}%)`);
    const status: RowStatus = reasons.length ? "exceeded" : cpuPct < -1 || memPct < -1 ? "improved" : "ok";
    rows.push({ name, status, base: b, head: h, cpuPct, memPct, reasons });
  }
  const failed = rows.some(
    (r) => r.status === "exceeded" || (r.status === "new" && th.fail_on_new_function),
  );
  const wasmSize = { base: base.wasm_size_bytes, head: head.wasm_size_bytes };
  return { rows, failed, wasmSize, shared: sharedModuleCost(rows, wasmSize) };
}

const n = (x: number) => x.toLocaleString("en-US");
function fmtPct(p: number): string {
  if (!Number.isFinite(p)) return "∞%";
  return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
}

function cell(b: number, h: number, p: number): string {
  if (b === h) return `${n(b)} (0%)`;
  return `${n(b)} → ${n(h)} (${fmtPct(p)})`;
}

export const COMMENT_MARKER = "<!-- flightcheck-diff -->";

export function renderMarkdown(d: DiffResult, th: Thresholds, meta: { base: string; head: string }, lang?: Lang): string {
  const lines: string[] = [];
  lines.push(COMMENT_MARKER);
  lines.push(`### ✈️ FlightCheck Cost Diff (${meta.base} → ${meta.head})`);
  lines.push("");
  lines.push(L(lang, "_Ölçüm: derlenmiş WASM, Soroban host (yerel). Demo / testnet only._", "_Measured on the compiled WASM with the local Soroban host. Demo / testnet only._"));
  lines.push("");
  lines.push(L(lang, "| Fonksiyon | CPU (komut) | RAM (bayt) | Yazma (entry / bayt) | Durum |", "| Function | CPU (instructions) | RAM (bytes) | Writes (entries / bytes) | Status |"));
  lines.push("| :-- | :-- | :-- | :-- | :-- |");
  for (const r of d.rows) {
    const icon = {
      ok: "✅",
      improved: L(lang, "🟢 iyileşti", "🟢 improved"),
      exceeded: L(lang, "❌ eşik aşıldı", "❌ threshold exceeded"),
      new: L(lang, "🆕 yeni", "🆕 new"),
      removed: L(lang, "➖ kaldırıldı", "➖ removed"),
    }[r.status];
    if (r.base && r.head) {
      lines.push(
        `| \`${r.name}\` | ${cell(r.base.cpu, r.head.cpu, r.cpuPct!)} | ${cell(r.base.mem, r.head.mem, r.memPct!)} | ${r.base.write_entries}/${n(r.base.write_bytes)} → ${r.head.write_entries}/${n(r.head.write_bytes)} | ${icon} |`,
      );
    } else if (r.head) {
      lines.push(`| \`${r.name}\` | ${n(r.head.cpu)} | ${n(r.head.mem)} | ${r.head.write_entries}/${n(r.head.write_bytes)} | ${icon} |`);
    } else if (r.base) {
      lines.push(`| \`${r.name}\` | ${n(r.base.cpu)} → – | ${n(r.base.mem)} → – | – | ${icon} |`);
    }
  }
  lines.push("");
  const sizeDelta = d.wasmSize.head - d.wasmSize.base;
  lines.push(L(lang,
    `WASM boyutu: ${n(d.wasmSize.base)} → ${n(d.wasmSize.head)} bayt (${sizeDelta >= 0 ? "+" : ""}${n(sizeDelta)}).`,
    `WASM size: ${n(d.wasmSize.base)} → ${n(d.wasmSize.head)} bytes (${sizeDelta >= 0 ? "+" : ""}${n(sizeDelta)}).`));
  lines.push(L(lang,
    `Eşikler: CPU +${th.cpu_increase_pct}%, RAM +${th.memory_increase_pct}%.`,
    `Thresholds: CPU +${th.cpu_increase_pct}%, RAM +${th.memory_increase_pct}%.`));
  if (d.shared) {
    const top = d.shared.specific.slice(0, 5).map((x) => `\`${x.name}\` +${n(x.cpuDelta)}`).join(", ");
    lines.push("");
    lines.push(L(lang,
      `ℹ️ Ortak CPU artışı: her fonksiyonda en az +${n(d.shared.cpuDelta)} komut. WASM modülü ${n(Math.abs(sizeDelta))} bayt ${sizeDelta >= 0 ? "büyüdüğü" : "küçüldüğü"} için modül yükleme maliyeti her çağrıya yansır. Bu paydan arındırılmış, fonksiyona özgü artış: ${top || "yok"}.`,
      `ℹ️ Shared CPU increase: at least +${n(d.shared.cpuDelta)} instructions in every function. Because the WASM module ${sizeDelta >= 0 ? "grew" : "shrank"} by ${n(Math.abs(sizeDelta))} bytes, the module-load cost is added to every call. Function-specific increase after removing this share: ${top || "none"}.`));
  }
  lines.push("");
  const bad = d.rows.filter((r) => r.reasons.length);
  lines.push(
    d.failed
      ? L(lang, `**Sonuç: ❌ ${bad.length} fonksiyon eşiği aştı → CI başarısız.**`, `**Result: ❌ ${bad.length} function(s) exceeded the threshold → CI failed.**`)
      : L(lang, "**Sonuç: ✅ Eşik aşılmadı.**", "**Result: ✅ No threshold exceeded.**"),
  );
  for (const r of bad) lines.push(`- \`${r.name}\`: ${r.reasons.join("; ")}`);
  lines.push("");
  return lines.join("\n");
}
