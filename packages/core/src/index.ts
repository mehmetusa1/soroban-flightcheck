// @flightcheck/core: Soroban işlem + yetki ağacı (SorobanAuthorizationEntry) çözücü ve risk motoru.
// DEMO / TESTNET ONLY. Ağ erişimi yok; yalnızca verilen XDR'ı çözümler.
import { Address, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-base";

export const NETWORKS = {
  testnet: "Test SDF Network ; September 2015",
  local: "Standalone Network ; February 2017",
} as const;
export type AllowedNetwork = keyof typeof NETWORKS;

export function passphraseFor(network: string): string {
  if (network in NETWORKS) return NETWORKS[network as AllowedNetwork];
  throw new Error(`Ağ "${network}" desteklenmiyor (yalnızca testnet, local). Bu demo mainnet'i desteklemez.`);
}

export interface Invocation {
  contract: string;
  fn: string;
  args: unknown[];
  depth: number;
  /** Kökten bu çağrıya fonksiyon adları yolu, örn. "claim > approve" */
  path: string;
  subs: Invocation[];
}

export interface AuthEntry {
  credential: "source_account" | "address";
  address?: string;
  expirationLedger?: number;
  /** İmza alanının türü ve (bayt ise) uzunluğu; henüz imzalanmamışsa "scvVoid". */
  signature?: { type: string; bytes?: number };
  root: Invocation;
}

export interface DecodedTx {
  source: string;
  /** İşlem karması (hex): donanım cüzdanı ekranında görünmesi gereken değer. */
  txHash: string;
  hostFunction:
    | { type: "invoke_contract"; invocation: Invocation }
    | { type: "upload_wasm" }
    | { type: "create_contract" };
  auth: AuthEntry[];
}

// ---------- çözümleme ----------

const asText = (v: unknown): string => (typeof v === "string" ? v : new TextDecoder().decode(v as Uint8Array));
const toHex = (u: Uint8Array): string => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");

function display(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return "0x" + toHex(v);
  if (Array.isArray(v)) return v.map(display);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, display(x)]));
  return v;
}

function argToNative(a: xdr.ScVal): unknown {
  try {
    return display(scValToNative(a));
  } catch {
    return `<ScVal:${a.switch().name}>`;
  }
}

function walkInvocation(inv: xdr.SorobanAuthorizedInvocation, depth: number, parentPath: string): Invocation {
  const fnDef = inv.function();
  const kind = fnDef.switch().name;
  if (kind !== "sorobanAuthorizedFunctionTypeContractFn") {
    // Kontrat oluşturma yetkisi: yan etkisi büyük, ayrı bir görünür düğüm olarak göster.
    const name = "<create_contract>";
    return {
      contract: "-", fn: name, args: [], depth,
      path: parentPath ? `${parentPath} > ${name}` : name,
      subs: inv.subInvocations().map((s) => walkInvocation(s, depth + 1, parentPath ? `${parentPath} > ${name}` : name)),
    };
  }
  const c = fnDef.contractFn();
  const fn = asText(c.functionName());
  const path = parentPath ? `${parentPath} > ${fn}` : fn;
  return {
    contract: Address.fromScAddress(c.contractAddress()).toString(),
    fn,
    args: c.args().map(argToNative),
    depth,
    path,
    subs: inv.subInvocations().map((s) => walkInvocation(s, depth + 1, path)),
  };
}

function decodeAuth(e: xdr.SorobanAuthorizationEntry): AuthEntry {
  const cred = e.credentials();
  const root = walkInvocation(e.rootInvocation(), 0, "");
  if (cred.switch().name === "sorobanCredentialsAddress") {
    const a = cred.address();
    const sig = a.signature();
    const type = sig.switch().name;
    return {
      credential: "address",
      address: Address.fromScAddress(a.address()).toString(),
      expirationLedger: a.signatureExpirationLedger(),
      signature: { type, bytes: type === "scvBytes" ? sig.bytes().length : undefined },
      root,
    };
  }
  return { credential: "source_account", root };
}

export function decodeTransaction(envelopeXdr: string, network: string = "testnet"): DecodedTx {
  const tx = TransactionBuilder.fromXDR(envelopeXdr, passphraseFor(network));
  const inner = "innerTransaction" in tx ? (tx as { innerTransaction: typeof tx }).innerTransaction : tx;
  const ops = (inner as unknown as { operations: { type: string; func?: xdr.HostFunction; auth?: xdr.SorobanAuthorizationEntry[] }[] }).operations;
  const op = ops.find((o) => o.type === "invokeHostFunction");
  if (!op || !op.func) throw new Error("İşlemde invokeHostFunction işlemi yok (bu araç yalnızca Soroban işlemlerini çözer).");
  const auth = (op.auth ?? []).map(decodeAuth);
  const hf = op.func;
  const kind = hf.switch().name;
  const source = (inner as unknown as { source: string }).source;
  const txHash = toHex(tx.hash());

  if (kind === "hostFunctionTypeInvokeContract") {
    const c = hf.invokeContract();
    const fn = asText(c.functionName());
    return {
      source,
      txHash,
      hostFunction: {
        type: "invoke_contract",
        invocation: {
          contract: Address.fromScAddress(c.contractAddress()).toString(),
          fn, args: c.args().map(argToNative), depth: 0, path: fn, subs: [],
        },
      },
      auth,
    };
  }
  if (kind === "hostFunctionTypeUploadContractWasm") return { source, txHash, hostFunction: { type: "upload_wasm" }, auth };
  return { source, txHash, hostFunction: { type: "create_contract" }, auth };
}

// ---------- risk motoru ----------

export type Severity = "critical" | "high" | "medium" | "info";
export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  path: string;
}
export type Verdict = "block" | "review" | "ok";

export interface AnalyzeOptions {
  /** Beklenen alıcı adresleri (yalnızca transfer alıcıları için kontrol). */
  expectedRecipients?: string[];
  /** Verilirse, bu listede olmayan kontratlara yapılan iç içe çağrılar işaretlenir. */
  knownContracts?: string[];
  /** Güncel ledger; verilirse çok uzun ömürlü imza süreleri işaretlenir. */
  latestLedger?: number;
  /** Açıksa kuantum hazırlık notları (yalnızca bilgi, karara etki etmez) eklenir. */
  pqReadiness?: boolean;
}

// NIST FIPS 204 (ML-DSA) kodlanmış imza uzunlukları. Uzunluk bir PARMAK İZİDİR, kanıt değil.
export const ML_DSA_SIGNATURE_BYTES: Record<number, string> = { 2420: "ML-DSA-44", 3309: "ML-DSA-65", 4627: "ML-DSA-87" };

/** Yetki girdilerinin kuantum dayanıklılığı hakkında bilgi notları (CAP-0087). */
export function pqReadinessFindings(auth: AuthEntry[]): Finding[] {
  const out: Finding[] = [];
  for (const a of auth) {
    if (a.credential !== "address" || !a.address) continue;
    const who = `${a.address.slice(0, 4)}…${a.address.slice(-4)}`;
    if (a.address.startsWith("G")) {
      out.push({
        id: "pq-classic-ed25519", severity: "info",
        title: "Klasik hesap: Ed25519 (kuantuma dayanıklı değil)",
        detail: `${who} klasik bir hesap; yetkisi Ed25519 imzasına dayanır. Klasik hesaplar için kuantuma dayanıklı imzacı hedefi 2027 (Stellar planı), şu an yalnızca kontrat hesaplarıyla mümkün.`,
        path: a.root.path,
      });
    } else if (a.address.startsWith("C") && a.signature?.type === "scvBytes" && a.signature.bytes !== undefined) {
      const alg = ML_DSA_SIGNATURE_BYTES[a.signature.bytes];
      if (alg) {
        out.push({
          id: "pq-contract-account", severity: "info",
          title: `Kontrat hesabı: ${alg} imzası (uzunluğa göre)`,
          detail: `${who} kontrat hesabı ${a.signature.bytes} baytlık imza taşıyor (${alg} uzunluğu). Not: işlem zarfının kendisi hâlâ Ed25519 ile imzalanır; yalnızca bu hesabın yetkilendirmesi kuantuma dayanıklı olabilir. Uzunluk bir parmak izidir, doğrulamayı kontratın __check_auth kodu yapar.`,
          path: a.root.path,
        });
      } else if (a.signature.bytes === 64) {
        out.push({
          id: "pq-contract-account-ed25519", severity: "info",
          title: "Kontrat hesabı: 64 baytlık imza (büyük olasılıkla Ed25519)",
          detail: `${who} kontrat hesabının imzası Ed25519 uzunluğunda; kuantuma dayanıklı değil.`,
          path: a.root.path,
        });
      }
    }
  }
  return out;
}

const I128_MAX = (1n << 127n) - 1n;
const UNLIMITED_THRESHOLD = I128_MAX / 2n; // pratikte "sınırsız" sayılır
const UPGRADE_FNS = new Set(["update_current_contract_wasm", "upgrade", "upgrade_wasm", "set_wasm"]);
const ADMIN_FNS = new Set(["set_admin", "change_admin", "transfer_ownership", "set_owner", "set_authorized", "grant_role", "add_signer", "set_signers", "set_pending_admin"]);
const MOVE_FNS = new Set(["transfer", "transfer_from", "burn", "burn_from", "clawback"]);
const DAY_IN_LEDGERS = 17_280;

function* flatten(inv: Invocation): Generator<Invocation> {
  yield inv;
  for (const s of inv.subs) yield* flatten(s);
}

const tryBig = (v: unknown): bigint | undefined => {
  try {
    return typeof v === "string" || typeof v === "number" || typeof v === "bigint" ? BigInt(v) : undefined;
  } catch {
    return undefined;
  }
};

function judge(inv: Invocation, top: string, opts: AnalyzeOptions): Finding[] {
  const out: Finding[] = [];
  const nested = inv.depth > 0;
  const where = nested ? `iç çağrı (derinlik ${inv.depth})` : "üst düzey çağrı";

  if (inv.fn === "approve") {
    const amount = tryBig(inv.args[2]);
    const unlimited = amount !== undefined && amount >= UNLIMITED_THRESHOLD;
    out.push({
      id: "approve",
      severity: unlimited ? "critical" : nested && top !== "approve" ? "high" : "medium",
      title: unlimited ? "Sınırsız token harcama yetkisi (approve)" : "Token harcama yetkisi (approve)",
      detail: `${where}: ${inv.contract} üzerinde harcayıcı ${String(inv.args[1])} için miktar ${amount?.toString() ?? "?"}. Yetki, imzaladığınız işlemin amacı dışında verilmiş olabilir.`,
      path: inv.path,
    });
  }
  if (UPGRADE_FNS.has(inv.fn)) {
    out.push({
      id: "upgrade", severity: "critical",
      title: "Kontrat kodu değiştirme yetkisi",
      detail: `${where}: ${inv.fn} çağrısı ${inv.contract} kontratının kodunu değiştirebilir.`,
      path: inv.path,
    });
  }
  if (ADMIN_FNS.has(inv.fn)) {
    out.push({
      id: "admin-change", severity: "high",
      title: "Yönetici / yetki devri",
      detail: `${where}: ${inv.fn}(${inv.args.map(String).join(", ")}) yönetim yetkisini değiştirir.`,
      path: inv.path,
    });
  }
  const expectedMove =
    (inv.fn === "transfer" || inv.fn === "transfer_from") &&
    opts.expectedRecipients?.includes(String(inv.args[inv.fn === "transfer" ? 1 : 2]));
  if (MOVE_FNS.has(inv.fn) && nested && !expectedMove) {
    const to = inv.fn === "transfer" || inv.fn === "transfer_from" ? String(inv.args[inv.fn === "transfer" ? 1 : 2]) : undefined;
    const unexpected = opts.expectedRecipients && to !== undefined && !opts.expectedRecipients.includes(to);
    out.push({
      id: "nested-transfer",
      severity: unexpected ? "high" : "medium",
      title: unexpected ? "Beklenmeyen alıcıya iç içe token hareketi" : "İç içe token hareketi",
      detail: `${where}: ${inv.fn}${to ? ` → ${to}` : ""} (${inv.contract}). Üst düzey işlem "${top}" bunu açıkça belirtmiyor olabilir.`,
      path: inv.path,
    });
  }
  if (nested && opts.knownContracts && !opts.knownContracts.includes(inv.contract) && inv.contract !== "-") {
    out.push({
      id: "unknown-contract", severity: "medium",
      title: "Bilinmeyen kontrata iç çağrı",
      detail: `${where}: ${inv.contract}.${inv.fn} bilinen kontrat listesinde değil.`,
      path: inv.path,
    });
  }
  if (inv.fn === "<create_contract>") {
    out.push({
      id: "create-contract", severity: "high",
      title: "Yetkilendirilmiş kontrat oluşturma",
      detail: `${where}: işlem yeni bir kontrat dağıtımını yetkilendiriyor.`,
      path: inv.path,
    });
  }
  if (inv.depth > 3) {
    out.push({ id: "deep-nesting", severity: "info", title: "Derin iç içe çağrı", detail: `${where}: derinlik ${inv.depth}.`, path: inv.path });
  }
  return out;
}

export interface Analysis {
  verdict: Verdict;
  findings: Finding[];
}

export function analyze(tx: DecodedTx, opts: AnalyzeOptions = {}): Analysis {
  const findings: Finding[] = [];
  const top =
    tx.hostFunction.type === "invoke_contract" ? tx.hostFunction.invocation.fn : tx.hostFunction.type;

  if (tx.hostFunction.type === "invoke_contract") {
    for (const inv of flatten(tx.hostFunction.invocation)) findings.push(...judge(inv, top, opts));
  } else {
    findings.push({
      id: "deploy", severity: "medium",
      title: tx.hostFunction.type === "upload_wasm" ? "WASM yükleme" : "Kontrat oluşturma",
      detail: "İşlem yeni kod yüklüyor/dağıtıyor.", path: tx.hostFunction.type,
    });
  }
  for (const a of tx.auth) {
    for (const inv of flatten(a.root)) findings.push(...judge(inv, a.root.fn, opts));
    if (a.expirationLedger !== undefined && opts.latestLedger !== undefined && a.expirationLedger - opts.latestLedger > 2 * DAY_IN_LEDGERS) {
      findings.push({
        id: "long-lived-auth", severity: "medium",
        title: "Uzun ömürlü imza yetkisi",
        detail: `Yetki ${a.expirationLedger - opts.latestLedger} ledger (~${((a.expirationLedger - opts.latestLedger) / DAY_IN_LEDGERS).toFixed(1)} gün) geçerli.`,
        path: a.root.path,
      });
    }
  }

  if (opts.pqReadiness) {
    findings.push({
      id: "pq-envelope-ed25519", severity: "info",
      title: "İşlem zarfı: Ed25519 (protokol gereği)",
      detail: `İşlemi gönderen hesap ${tx.source.slice(0, 4)}…${tx.source.slice(-4)}; zarf imzası Ed25519'dur. Protokol 30'da kuantuma dayanıklı yetkilendirme yalnızca kontrat hesaplarının __check_auth adımındadır, zarfta değil.`,
      path: "(zarf)",
    });
    findings.push(...pqReadinessFindings(tx.auth));
  }

  // Aynı bulguyu (id+path+detail) iki kez raporlama (üst düzey çağrı ve auth ağacı aynı düğümü içerebilir).
  const seen = new Set<string>();
  const unique = findings.filter((f) => {
    const k = `${f.id}|${f.path}|${f.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, info: 3 };
  unique.sort((x, y) => rank[x.severity] - rank[y.severity]);
  const verdict: Verdict = unique.some((f) => f.severity === "critical") ? "block" : unique.some((f) => f.severity === "high") ? "review" : "ok";
  return { verdict, findings: unique };
}

// ---------- insan diline çeviri ----------

const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

export function renderTree(inv: Invocation, indent = ""): string {
  const args = inv.args.map((x) => (typeof x === "string" && /^[GC][A-Z2-7]{55}$/.test(x) ? short(x) : JSON.stringify(x))).join(", ");
  const line = `${indent}${inv.fn === "<create_contract>" ? inv.fn : `${short(inv.contract)}.${inv.fn}(${args})`}`;
  return [line, ...inv.subs.map((s) => renderTree(s, indent + "  └ "))].join("\n");
}

export function renderReport(tx: DecodedTx, result: Analysis): string {
  const icon = { block: "🛑 İMZALAMA (BLOCK)", review: "⚠️ İNCELE (REVIEW)", ok: "✅ Gizli risk bulunmadı (OK)" }[result.verdict];
  const lines: string[] = ["✈️ FlightCheck, imza öncesi analiz", ""];
  lines.push(`Kaynak hesap : ${short(tx.source)}`);
  lines.push(`İşlem karması: ${tx.txHash}`);
  if (tx.hostFunction.type === "invoke_contract") {
    lines.push(`Çağrı        : ${renderTree(tx.hostFunction.invocation)}`);
  } else {
    lines.push(`İşlem tipi   : ${tx.hostFunction.type}`);
  }
  tx.auth.forEach((a, i) => {
    lines.push(`Yetki #${i + 1}     : ${a.credential === "address" ? short(a.address!) : "kaynak hesap"}${a.expirationLedger ? ` (ledger ${a.expirationLedger}'e kadar)` : ""}`);
    lines.push(renderTree(a.root, "   "));
  });
  lines.push("");
  lines.push(`Karar: ${icon}`);
  for (const f of result.findings) lines.push(`  [${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`);
  return lines.join("\n");
}

// ---------- simülasyon (stateChanges) analizi ----------
// Neden gerekli? Kontratın kendi kodunu güncellemesi (update_current_contract_wasm) bir host
// fonksiyonudur ve yetki ağacında AYRI bir düğüm olarak görünmez (testnet'te doğrulandı).
// Gerçek etki yalnızca simülasyonun `stateChanges` alanında (önce/sonra) görünür.

export interface SimStateChange {
  type: string;
  key: string; // base64 LedgerKey
  before?: string | null; // base64 LedgerEntry
  after?: string | null;
}
export interface SimulationResult {
  stateChanges?: SimStateChange[];
}

interface InstanceView {
  contract: string;
  wasm?: string;
  storage: Map<string, unknown>;
}

function instanceOf(entryB64: string | null | undefined): InstanceView | undefined {
  if (!entryB64) return undefined;
  const data = xdr.LedgerEntry.fromXDR(entryB64, "base64").data();
  if (data.switch().name !== "contractData") return undefined;
  const cd = data.contractData();
  if (cd.key().switch().name !== "scvLedgerKeyContractInstance") return undefined;
  const inst = cd.val().instance();
  const exe = inst.executable();
  const storage = new Map<string, unknown>();
  for (const e of inst.storage() ?? []) {
    try {
      storage.set(JSON.stringify(display(scValToNative(e.key()))), display(scValToNative(e.val())));
    } catch {
      /* okunamayan girdiyi atla */
    }
  }
  return {
    contract: Address.fromScAddress(cd.contract()).toString(),
    wasm: exe.switch().name === "contractExecutableWasm" ? toHex(exe.wasmHash()) : undefined,
    storage,
  };
}

const ADMIN_STORAGE_KEYS = /^\["?(admin|owner|authority|governor)"?\]$|^"?(admin|owner|authority)"?$/i;

export function analyzeSimulation(sim: SimulationResult): Finding[] {
  const out: Finding[] = [];
  for (const sc of sim.stateChanges ?? []) {
    let before: InstanceView | undefined, after: InstanceView | undefined;
    try {
      before = instanceOf(sc.before);
      after = instanceOf(sc.after);
    } catch {
      continue; // çözümlenemeyen kayıt: sessizce atla, diğerlerini incele
    }
    if (!before || !after) continue;
    if (before.wasm && after.wasm && before.wasm !== after.wasm) {
      out.push({
        id: "wasm-changed", severity: "critical",
        title: "Kontrat kodu değişiyor (simülasyon)",
        detail: `${after.contract} kontratının WASM karması ${before.wasm.slice(0, 8)}… → ${after.wasm.slice(0, 8)}… olarak değişiyor. Bu, yetki ağacında görünmeyen bir kod güncellemesidir.`,
        path: "stateChanges",
      });
    }
    for (const [k, v] of after.storage) {
      const old = before.storage.get(k);
      if (ADMIN_STORAGE_KEYS.test(k) && old !== undefined && JSON.stringify(old) !== JSON.stringify(v)) {
        out.push({
          id: "admin-storage-changed", severity: "high",
          title: "Yönetici/sahip kaydı değişiyor (simülasyon)",
          detail: `${after.contract}: ${k} ${JSON.stringify(old)} → ${JSON.stringify(v)}.`,
          path: "stateChanges",
        });
      }
    }
  }
  return out;
}

/** Yetki ağacı + simülasyon bulgularını tek karara birleştirir. */
export function analyzeWithSimulation(tx: DecodedTx, sim: SimulationResult, opts: AnalyzeOptions = {}): Analysis {
  const base = analyze(tx, opts);
  const findings = [...base.findings, ...analyzeSimulation(sim)];
  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, info: 3 };
  findings.sort((x, y) => rank[x.severity] - rank[y.severity]);
  const verdict: Verdict = findings.some((f) => f.severity === "critical") ? "block" : findings.some((f) => f.severity === "high") ? "review" : "ok";
  return { verdict, findings };
}
