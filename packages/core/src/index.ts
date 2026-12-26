// @flightcheck/core: Soroban işlem + yetki ağacı (SorobanAuthorizationEntry) çözücü ve risk motoru.
// DEMO / TESTNET ONLY. Ağ erişimi yok; yalnızca verilen XDR'ı çözümler.
import { Address, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";

/** Hata iletisi Türkçe kalır (geriye uyum); `en` alanı İngilizce karşılığını taşır. CLI dile göre seçer. */
export class LocalizedError extends Error {
  readonly en: string;
  constructor(tr: string, en: string) {
    super(tr);
    this.name = "LocalizedError";
    this.en = en;
  }
  /** İstenen dilde ileti. */
  text(lang: "tr" | "en" | undefined): string {
    return lang === "en" ? this.en : this.message;
  }
}

export const NETWORKS = {
  testnet: "Test SDF Network ; September 2015",
  local: "Standalone Network ; February 2017",
} as const;
export type AllowedNetwork = keyof typeof NETWORKS;

export function passphraseFor(network: string): string {
  if (network in NETWORKS) return NETWORKS[network as AllowedNetwork];
  throw new LocalizedError(
    `Ağ "${network}" desteklenmiyor (yalnızca testnet, local). Bu demo mainnet'i desteklemez.`,
    `Network "${network}" is not supported (testnet and local only). This demo does not support mainnet.`,
  );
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

/** Protokol 27 (CAP-0071) delege imzası: bir kontrat hesabının yetkisini başka adreslere bağlayan ağaç düğümü. */
export interface DelegateInfo {
  address: string;
  signature: { type: string; bytes?: number };
  nested: DelegateInfo[];
}

export interface AuthEntry {
  /** "unknown": bu sürümün tanımadığı kimlik türü; kaynak hesap gibi GÖSTERİLMEZ, REVIEW verir. */
  credential: "source_account" | "address" | "unknown";
  /** XDR'daki kimlik türü adı: "unknown" için tanınmayan tür, Protokol 27 için "sorobanCredentialsAddressV2" / "sorobanCredentialsAddressWithDelegates". Klasik adres türünde boş. */
  credentialType?: string;
  address?: string;
  expirationLedger?: number;
  /** İmza alanının türü ve (bayt ise) uzunluğu; henüz imzalanmamışsa "scvVoid". */
  signature?: { type: string; bytes?: number };
  /** Yalnızca ADDRESS_WITH_DELEGATES: delege imza ağacı. */
  delegates?: DelegateInfo[];
  root: Invocation;
}

/** İşlemin kendi içinde geri yüklediği arşivlenmiş (süresi dolmuş) bir kayıt. */
export interface ArchivedEntry {
  /** readWrite footprint'indeki sıra. */
  index: number;
  kind: "data" | "instance" | "code" | "missing" | "other";
  contract?: string;
  /** "data": kayıt anahtarı (yazdırılabilir ASCII'ye kaçışlanmış ve kısaltılmış). */
  key?: string;
  wasmHash?: string;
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
  /** Yalnızca işlem arşivlenmiş kayıt geri yüklüyorsa (SorobanTransactionData.ext.v1). */
  archivedRestore?: { entries: ArchivedEntry[]; resourceFee: string };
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

function sigInfo(sig: xdr.ScVal): { type: string; bytes?: number } {
  const type = sig.switch().name;
  return { type, bytes: type === "scvBytes" ? sig.bytes().length : undefined };
}

function walkDelegates(d: xdr.SorobanDelegateSignature): DelegateInfo {
  return {
    address: Address.fromScAddress(d.address()).toString(),
    signature: sigInfo(d.signature()),
    nested: d.nestedDelegates().map(walkDelegates),
  };
}

function addressEntry(a: xdr.SorobanAddressCredentials, root: Invocation, extra: Partial<AuthEntry> = {}): AuthEntry {
  return {
    credential: "address",
    address: Address.fromScAddress(a.address()).toString(),
    expirationLedger: a.signatureExpirationLedger(),
    signature: sigInfo(a.signature()),
    ...extra,
    root,
  };
}

function decodeAuth(e: xdr.SorobanAuthorizationEntry): AuthEntry {
  const cred = e.credentials();
  const root = walkInvocation(e.rootInvocation(), 0, "");
  const credType = cred.switch().name;
  if (credType === "sorobanCredentialsAddress") return addressEntry(cred.address(), root);
  // Protokol 27: V2 aynı anlamdadır (imza yükü adrese bağlanır); adres yetkisi olarak gösterilir, tür adı korunur.
  if (credType === "sorobanCredentialsAddressV2") return addressEntry(cred.addressV2(), root, { credentialType: credType });
  if (credType === "sorobanCredentialsAddressWithDelegates") {
    const w = cred.addressWithDelegates();
    return addressEntry(w.addressCredentials(), root, { credentialType: credType, delegates: w.delegates().map(walkDelegates) });
  }
  // Yalnızca açıkça tanınan tür "kaynak hesap" sayılır; diğer her şey "unknown" (sessiz yanlış etiket yok).
  if (credType === "sorobanCredentialsSourceAccount") return { credential: "source_account", root };
  return { credential: "unknown", credentialType: credType, root };
}

const MAX_KEY_CHARS = 60;

// Kayıt anahtarı kontratın seçtiği veridir: kontrol ve yön değiştirme karakterleri rapora ham girmez.
function keyText(key: xdr.ScVal): string {
  const v = argToNative(key);
  const part = (x: unknown) => (typeof x === "string" && /^[GC][A-Z2-7]{55}$/.test(x) ? short(x) : JSON.stringify(x));
  const raw = Array.isArray(v) && typeof v[0] === "string" ? `${v[0]}(${v.slice(1).map(part).join(", ")})` : part(v);
  return safeText(raw);
}

/** Kontratın ya da kullanıcının seçtiği metin: ASCII dışı her şey kaçışlanır, uzunsa kısaltılır. */
export function safeText(raw: string, max = MAX_KEY_CHARS): string {
  const safe = raw.replace(/[^\x20-\x7e…]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
  return safe.length > max ? `${safe.slice(0, max)}…` : safe;
}

function archivedEntry(key: xdr.LedgerKey | undefined, index: number): ArchivedEntry {
  if (!key) return { index, kind: "missing" };
  const type = key.switch().name;
  if (type === "contractCode") return { index, kind: "code", wasmHash: toHex(key.contractCode().hash()) };
  if (type !== "contractData") return { index, kind: "other" };
  const cd = key.contractData();
  const contract = Address.fromScAddress(cd.contract()).toString();
  return cd.key().switch().name === "scvLedgerKeyContractInstance"
    ? { index, kind: "instance", contract }
    : { index, kind: "data", contract, key: keyText(cd.key()) };
}

/** İşlem, footprint'indeki hangi kayıtları geri yükleyeceğini kendisi beyan eder; ağa sormaya gerek yoktur. */
function archivedRestoreOf(envelope: xdr.TransactionEnvelope): DecodedTx["archivedRestore"] {
  if (envelope.switch().name !== "envelopeTypeTx") return undefined;
  const ext = envelope.v1().tx().ext();
  if (Number(ext.switch()) !== 1) return undefined;
  const data = ext.sorobanData();
  if (Number(data.ext().switch()) !== 1) return undefined;
  const indexes = data.ext().resourceExt().archivedSorobanEntries();
  if (indexes.length === 0) return undefined;
  const readWrite = data.resources().footprint().readWrite();
  return { entries: indexes.map((i) => archivedEntry(readWrite[i], i)), resourceFee: data.resourceFee().toString() };
}

/**
 * Kütüphanenin tanımadığı bir XDR türü (ör. gelecekteki bir protokolün eklediği yetki kimlik türü) işlemin hiç çözülememesine yol açar.
 * Bu ham hatayı, ne olduğunu ve ne yapılacağını söyleyen bir iletiye çevirir. İşlem YİNE de çözülmez/imzalanmaz.
 * (Protokol 27'nin ADDRESS_V2 ve ADDRESS_WITH_DELEGATES türleri artık tanınır ve çözülür.)
 */

function explainXdrError(e: unknown): never {
  const m = e instanceof Error ? /^XDR Read Error: unknown (\w+) member for value (-?\d+)/.exec(e.message) : null;
  if (!m) throw e;
  const what = `${m[1]} = ${m[2]}`;
  throw new LocalizedError(
    `İşlemde bu sürümün tanımadığı bir tür var: ${what}. İşlem güvenle çözümlenemedi (bu, yeni bir protokol özelliği olabilir); İMZALAMA. FlightCheck'i ve @stellar/stellar-sdk'yı güncelleyin.`,
    `The transaction contains a type this version does not recognize: ${what}. It could not be decoded safely (this may be a new protocol feature); DO NOT SIGN. Update FlightCheck and @stellar/stellar-sdk.`,
  );
}

export function decodeTransaction(envelopeXdr: string, network: string = "testnet"): DecodedTx {
  const passphrase = passphraseFor(network);
  let tx: ReturnType<typeof TransactionBuilder.fromXDR>;
  try { tx = TransactionBuilder.fromXDR(envelopeXdr, passphrase); } catch (e) { explainXdrError(e); }
  const inner = "innerTransaction" in tx ? (tx as { innerTransaction: typeof tx }).innerTransaction : tx;
  const ops = (inner as unknown as { operations: { type: string; func?: xdr.HostFunction; auth?: xdr.SorobanAuthorizationEntry[] }[] }).operations;
  const op = ops.find((o) => o.type === "invokeHostFunction");
  if (!op || !op.func) throw new LocalizedError(
    "İşlemde invokeHostFunction işlemi yok (bu araç yalnızca Soroban işlemlerini çözer).",
    "The transaction has no invokeHostFunction operation (this tool only decodes Soroban transactions).",
  );
  const auth = (op.auth ?? []).map(decodeAuth);
  const hf = op.func;
  const kind = hf.switch().name;
  const source = (inner as unknown as { source: string }).source;
  const txHash = toHex(tx.hash());
  const archivedRestore = archivedRestoreOf((inner as unknown as { toEnvelope(): xdr.TransactionEnvelope }).toEnvelope());
  const base = { source, txHash, auth, ...(archivedRestore ? { archivedRestore } : {}) };

  if (kind === "hostFunctionTypeInvokeContract") {
    const c = hf.invokeContract();
    const fn = asText(c.functionName());
    return {
      ...base,
      hostFunction: {
        type: "invoke_contract",
        invocation: {
          contract: Address.fromScAddress(c.contractAddress()).toString(),
          fn, args: c.args().map(argToNative), depth: 0, path: fn, subs: [],
        },
      },
    };
  }
  if (kind === "hostFunctionTypeUploadContractWasm") return { ...base, hostFunction: { type: "upload_wasm" } };
  return { ...base, hostFunction: { type: "create_contract" } };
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

/** Bulgu metinlerinin dili. Varsayılan "tr"; "en" İngilizce metin üretir. Karar mantığı dilden bağımsızdır. */
export type Lang = "tr" | "en";
const L = (lang: Lang | undefined, tr: string, en: string): string => (lang === "en" ? en : tr);

export interface AnalyzeOptions {
  /** Beklenen alıcı adresleri (yalnızca transfer alıcıları için kontrol). */
  expectedRecipients?: string[];
  /** Verilirse, bu listede olmayan kontratlara yapılan iç içe çağrılar işaretlenir. */
  knownContracts?: string[];
  /** Güncel ledger; verilirse çok uzun ömürlü imza süreleri işaretlenir. */
  latestLedger?: number;
  /** Açıksa kuantum hazırlık notları (yalnızca bilgi, karara etki etmez) eklenir. */
  pqReadiness?: boolean;
  /** Bulgu başlık/ayrıntı dili (varsayılan "tr"). */
  lang?: Lang;
  /** Beyan edilen niyet; verilirse işlemle uyuşmayan her şey BLOCK verir (analyzeWithSimulation). */
  intent?: Intent;
}

// NIST FIPS 204 (ML-DSA) kodlanmış imza uzunlukları. Uzunluk bir PARMAK İZİDİR, kanıt değil.
export const ML_DSA_SIGNATURE_BYTES: Record<number, string> = { 2420: "ML-DSA-44", 3309: "ML-DSA-65", 4627: "ML-DSA-87" };

/** Yetki girdilerinin kuantum dayanıklılığı hakkında bilgi notları (CAP-0087). */
export function pqReadinessFindings(auth: AuthEntry[], lang?: Lang): Finding[] {
  const out: Finding[] = [];
  for (const a of auth) {
    if (a.credential !== "address" || !a.address) continue;
    const who = `${a.address.slice(0, 4)}…${a.address.slice(-4)}`;
    if (a.address.startsWith("G")) {
      out.push({
        id: "pq-classic-ed25519", severity: "info",
        title: L(lang, "Klasik hesap: Ed25519 (kuantuma dayanıklı değil)", "Classic account: Ed25519 (not quantum-resistant)"),
        detail: L(lang,
          `${who} klasik bir hesap; yetkisi Ed25519 imzasına dayanır. Klasik hesaplar için kuantuma dayanıklı imzacı hedefi 2027'nin ilk çeyreği (Stellar planı, Aralık 2026; değişebilir), şu an yalnızca kontrat hesaplarıyla mümkün.`,
          `${who} is a classic account; its authorization relies on an Ed25519 signature. The quantum-resistant signer target for classic accounts is Q1 2027 (Stellar plan, December 2026; may change); today it is only possible with contract accounts.`),
        path: a.root.path,
      });
    } else if (a.address.startsWith("C") && a.signature?.type === "scvBytes" && a.signature.bytes !== undefined) {
      const alg = ML_DSA_SIGNATURE_BYTES[a.signature.bytes];
      if (alg) {
        out.push({
          id: "pq-contract-account", severity: "info",
          title: L(lang, `Kontrat hesabı: ${alg} imzası (uzunluğa göre)`, `Contract account: ${alg} signature (by length)`),
          detail: L(lang,
            `${who} kontrat hesabı ${a.signature.bytes} baytlık imza taşıyor (${alg} uzunluğu). Not: işlem zarfının kendisi hâlâ Ed25519 ile imzalanır; yalnızca bu hesabın yetkilendirmesi kuantuma dayanıklı olabilir. Uzunluk bir parmak izidir, doğrulamayı kontratın __check_auth kodu yapar.`,
            `The ${who} contract account carries a ${a.signature.bytes}-byte signature (${alg} length). Note: the transaction envelope itself is still signed with Ed25519; only this account's authorization may be quantum-resistant. Length is a fingerprint, not proof; verification is done by the contract's __check_auth code.`),
          path: a.root.path,
        });
      } else if (a.signature.bytes === 64) {
        out.push({
          id: "pq-contract-account-ed25519", severity: "info",
          title: L(lang, "Kontrat hesabı: 64 baytlık imza (büyük olasılıkla Ed25519)", "Contract account: 64-byte signature (most likely Ed25519)"),
          detail: L(lang, `${who} kontrat hesabının imzası Ed25519 uzunluğunda; kuantuma dayanıklı değil.`, `The signature of the ${who} contract account has Ed25519 length; not quantum-resistant.`),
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
  const lang = opts.lang;
  const where = nested ? L(lang, `iç çağrı (derinlik ${inv.depth})`, `inner call (depth ${inv.depth})`) : L(lang, "üst düzey çağrı", "top-level call");

  if (inv.fn === "approve") {
    const amount = tryBig(inv.args[2]);
    const unlimited = amount !== undefined && amount >= UNLIMITED_THRESHOLD;
    out.push({
      id: "approve",
      severity: unlimited ? "critical" : nested && top !== "approve" ? "high" : "medium",
      title: unlimited
        ? L(lang, "Sınırsız token harcama yetkisi (approve)", "Unlimited token spending allowance (approve)")
        : L(lang, "Token harcama yetkisi (approve)", "Token spending allowance (approve)"),
      detail: L(lang,
        `${where}: ${inv.contract} üzerinde harcayıcı ${String(inv.args[1])} için miktar ${amount?.toString() ?? "?"}. Yetki, imzaladığınız işlemin amacı dışında verilmiş olabilir.`,
        `${where}: on ${inv.contract}, spender ${String(inv.args[1])}, amount ${amount?.toString() ?? "?"}. The allowance may be granted for a purpose other than the one you are signing for.`),
      path: inv.path,
    });
  }
  if (UPGRADE_FNS.has(inv.fn)) {
    out.push({
      id: "upgrade", severity: "critical",
      title: L(lang, "Kontrat kodu değiştirme yetkisi", "Permission to change contract code"),
      detail: L(lang, `${where}: ${inv.fn} çağrısı ${inv.contract} kontratının kodunu değiştirebilir.`, `${where}: the ${inv.fn} call can change the code of contract ${inv.contract}.`),
      path: inv.path,
    });
  }
  if (ADMIN_FNS.has(inv.fn)) {
    out.push({
      id: "admin-change", severity: "high",
      title: L(lang, "Yönetici / yetki devri", "Admin / ownership transfer"),
      detail: L(lang, `${where}: ${inv.fn}(${inv.args.map(String).join(", ")}) yönetim yetkisini değiştirir.`, `${where}: ${inv.fn}(${inv.args.map(String).join(", ")}) changes administrative authority.`),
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
      title: unexpected
        ? L(lang, "Beklenmeyen alıcıya iç içe token hareketi", "Nested token movement to an unexpected recipient")
        : L(lang, "İç içe token hareketi", "Nested token movement"),
      detail: L(lang,
        `${where}: ${inv.fn}${to ? ` → ${to}` : ""} (${inv.contract}). Üst düzey işlem "${top}" bunu açıkça belirtmiyor olabilir.`,
        `${where}: ${inv.fn}${to ? ` → ${to}` : ""} (${inv.contract}). The top-level action "${top}" may not state this explicitly.`),
      path: inv.path,
    });
  }
  if (nested && opts.knownContracts && !opts.knownContracts.includes(inv.contract) && inv.contract !== "-") {
    out.push({
      id: "unknown-contract", severity: "medium",
      title: L(lang, "Bilinmeyen kontrata iç çağrı", "Inner call to an unknown contract"),
      detail: L(lang, `${where}: ${inv.contract}.${inv.fn} bilinen kontrat listesinde değil.`, `${where}: ${inv.contract}.${inv.fn} is not in the known-contract list.`),
      path: inv.path,
    });
  }
  if (inv.fn === "<create_contract>") {
    out.push({
      id: "create-contract", severity: "high",
      title: L(lang, "Yetkilendirilmiş kontrat oluşturma", "Authorized contract creation"),
      detail: L(lang, `${where}: işlem yeni bir kontrat dağıtımını yetkilendiriyor.`, `${where}: the transaction authorizes deploying a new contract.`),
      path: inv.path,
    });
  }
  if (inv.depth > 3) {
    out.push({ id: "deep-nesting", severity: "info", title: L(lang, "Derin iç içe çağrı", "Deeply nested call"), detail: L(lang, `${where}: derinlik ${inv.depth}.`, `${where}: depth ${inv.depth}.`), path: inv.path });
  }
  return out;
}

// Delege ağacı için FlightCheck'in kendi eşiği (protokol sınırı değil): bundan derin ağaç elle incelenir.
const MAX_DELEGATE_DEPTH = 3;

function flattenDelegates(ds: DelegateInfo[], depth = 1): { address: string; depth: number }[] {
  return ds.flatMap((d) => [{ address: d.address, depth }, ...flattenDelegates(d.nested, depth + 1)]);
}

/** Protokol 27 delege ağacı: kim adına kimin imzaladığını gösterir; tekrar eden adres (döngü) ve aşırı derinlik elle inceleme ister. */
function delegateFindings(a: AuthEntry, lang: Lang | undefined): Finding[] {
  const flat = flattenDelegates(a.delegates ?? []);
  if (flat.length === 0) return [];
  const out: Finding[] = [];
  const list = flat.map((d) => short(d.address)).join(", ");
  const deepest = Math.max(...flat.map((d) => d.depth));
  out.push({
    id: "delegated-auth", severity: "medium",
    title: L(lang, "Yetki delege imzalarına bağlı", "Authorization relies on delegate signatures"),
    detail: L(lang,
      `${short(a.address ?? "?")} hesabının yetkisi ${flat.length} delege adrese dayanıyor (en derin seviye ${deepest}): ${list}. Kimin neyi imzaladığını doğrulayın.`,
      `The authorization of ${short(a.address ?? "?")} relies on ${flat.length} delegate address(es) (deepest level ${deepest}): ${list}. Verify who signs what.`),
    path: a.root.path,
  });
  const seen = new Set<string>(a.address ? [a.address] : []);
  const repeated = new Set<string>();
  for (const d of flat) { if (seen.has(d.address)) repeated.add(d.address); seen.add(d.address); }
  if (repeated.size > 0 || deepest > MAX_DELEGATE_DEPTH) {
    const why = [
      repeated.size > 0 ? L(lang, `tekrar eden adres (${[...repeated].map(short).join(", ")})`, `repeated address (${[...repeated].map(short).join(", ")})`) : "",
      deepest > MAX_DELEGATE_DEPTH ? L(lang, `derinlik ${deepest} > ${MAX_DELEGATE_DEPTH}`, `depth ${deepest} > ${MAX_DELEGATE_DEPTH}`) : "",
    ].filter(Boolean).join("; ");
    out.push({
      id: "delegate-anomaly", severity: "high",
      title: L(lang, "Olağandışı delege ağacı", "Unusual delegate tree"),
      detail: L(lang, `Delege ağacı olağandışı: ${why}. İmzalamadan önce elle inceleyin.`, `The delegate tree is unusual: ${why}. Review it manually before signing.`),
      path: a.root.path,
    });
  }
  return out;
}

const MAX_LISTED_ENTRIES = 4;
const STROOPS_PER_XLM = 10_000_000n;

/** 69842788 → en: "69,842,788 stroops (6.9842788 XLM)", tr: "69.842.788 stroop (6,9842788 XLM)". */
function feeText(stroops: string, lang: Lang | undefined): string {
  const n = BigInt(stroops);
  const [thousands, decimal] = lang === "en" ? [",", "."] : [".", ","];
  const grouped = n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
  const fraction = (n % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  const xlm = `${n / STROOPS_PER_XLM}${fraction ? decimal + fraction : ""}`;
  return `${grouped} ${L(lang, "stroop", "stroops")} (${xlm} XLM)`;
}

function entryText(e: ArchivedEntry, lang: Lang | undefined): string {
  if (e.kind === "data") return `${short(e.contract!)} → ${e.key}`;
  if (e.kind === "instance") return `${short(e.contract!)} → ${L(lang, "kontrat örneği", "contract instance")}`;
  if (e.kind === "code") return `${L(lang, "kontrat kodu", "contract code")} ${e.wasmHash!.slice(0, 8)}…`;
  if (e.kind === "missing") return `#${e.index} (${L(lang, "footprint'te yok", "not in the footprint")})`;
  return `#${e.index} (${L(lang, "diğer kayıt türü", "other entry type")})`;
}

/** Bilgi notu: geri yükleme tek başına saldırı değildir, karara etki etmez; ama ücreti çok yükseltebilir. */
function archivedRestoreFinding(r: NonNullable<DecodedTx["archivedRestore"]>, lang: Lang | undefined): Finding {
  const count = r.entries.length;
  const rest = count - MAX_LISTED_ENTRIES;
  const list = r.entries.slice(0, MAX_LISTED_ENTRIES).map((e) => entryText(e, lang)).join("; ")
    + (rest > 0 ? L(lang, `; +${rest} tane daha`, `; +${rest} more`) : "");
  return {
    id: "archived-restore", severity: "info",
    title: L(lang, "Arşivlenmiş kayıt geri yükleniyor", "Archived entry is being restored"),
    detail: L(lang,
      `Bu işlem süresi dolmuş ${count} kaydı geri yüklüyor: ${list}. Geri yükleme ücreti yükseltir. İşlemin beyan ettiği toplam kaynak ücreti: ${feeText(r.resourceFee, lang)}.`,
      `This transaction restores ${count} expired ${count === 1 ? "entry" : "entries"}: ${list}. Restoring raises the fee. Total resource fee declared by the transaction: ${feeText(r.resourceFee, lang)}.`),
    path: "footprint.readWrite",
  };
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
      title: tx.hostFunction.type === "upload_wasm" ? L(opts.lang, "WASM yükleme", "WASM upload") : L(opts.lang, "Kontrat oluşturma", "Contract creation"),
      detail: L(opts.lang, "İşlem yeni kod yüklüyor/dağıtıyor.", "The transaction uploads/deploys new code."), path: tx.hostFunction.type,
    });
  }
  for (const a of tx.auth) {
    if (a.credential === "unknown") {
      findings.push({
        id: "unknown-credential", severity: "high",
        title: L(opts.lang, "Tanınmayan yetki kimliği türü", "Unrecognized authorization credential type"),
        detail: L(opts.lang,
          `Yetki girdisinin kimlik türü (${a.credentialType ?? "?"}) bu sürümde tanınmıyor; kimin yetkilendirdiği doğrulanamadı. İmzalamadan önce elle inceleyin.`,
          `The authorization entry's credential type (${a.credentialType ?? "?"}) is not recognized by this version; who authorizes could not be verified. Review it manually before signing.`),
        path: a.root.path,
      });
    }
    for (const inv of flatten(a.root)) findings.push(...judge(inv, a.root.fn, opts));
    findings.push(...delegateFindings(a, opts.lang));
    if (a.expirationLedger !== undefined && opts.latestLedger !== undefined && a.expirationLedger - opts.latestLedger > 2 * DAY_IN_LEDGERS) {
      findings.push({
        id: "long-lived-auth", severity: "medium",
        title: L(opts.lang, "Uzun ömürlü imza yetkisi", "Long-lived signing authorization"),
        detail: L(opts.lang,
          `Yetki ${a.expirationLedger - opts.latestLedger} ledger (~${((a.expirationLedger - opts.latestLedger) / DAY_IN_LEDGERS).toFixed(1)} gün) geçerli.`,
          `The authorization is valid for ${a.expirationLedger - opts.latestLedger} ledgers (~${((a.expirationLedger - opts.latestLedger) / DAY_IN_LEDGERS).toFixed(1)} days).`),
        path: a.root.path,
      });
    }
  }

  if (tx.archivedRestore) findings.push(archivedRestoreFinding(tx.archivedRestore, opts.lang));

  if (opts.pqReadiness) {
    findings.push({
      id: "pq-envelope-ed25519", severity: "info",
      title: L(opts.lang, "İşlem zarfı: Ed25519 (protokol gereği)", "Transaction envelope: Ed25519 (required by the protocol)"),
      detail: L(opts.lang,
        `İşlemi gönderen hesap ${tx.source.slice(0, 4)}…${tx.source.slice(-4)}; zarf imzası Ed25519'dur. Protokol 30'da kuantuma dayanıklı yetkilendirme yalnızca kontrat hesaplarının __check_auth adımındadır, zarfta değil.`,
        `The account submitting the transaction is ${tx.source.slice(0, 4)}…${tx.source.slice(-4)}; the envelope signature is Ed25519. In protocol 30, quantum-resistant authorization exists only in contract accounts' __check_auth step, not in the envelope.`),
      path: "(zarf)",
    });
    findings.push(...pqReadinessFindings(tx.auth, opts.lang));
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

export function renderReport(tx: DecodedTx, result: Analysis, lang?: Lang): string {
  const icon = {
    block: L(lang, "🛑 İMZALAMA (BLOCK)", "🛑 DO NOT SIGN (BLOCK)"),
    review: L(lang, "⚠️ İNCELE (REVIEW)", "⚠️ REVIEW"),
    ok: L(lang, "✅ Gizli risk bulunmadı (OK)", "✅ No hidden risk found (OK)"),
  }[result.verdict];
  const lines: string[] = [L(lang, "✈️ FlightCheck, imza öncesi analiz", "✈️ FlightCheck, pre-signing analysis"), ""];
  lines.push(`${L(lang, "Kaynak hesap : ", "Source account: ")}${short(tx.source)}`);
  lines.push(`${L(lang, "İşlem karması: ", "Tx hash       : ")}${tx.txHash}`);
  if (tx.hostFunction.type === "invoke_contract") {
    lines.push(`${L(lang, "Çağrı        : ", "Call          : ")}${renderTree(tx.hostFunction.invocation)}`);
  } else {
    lines.push(`${L(lang, "İşlem tipi   : ", "Tx type       : ")}${tx.hostFunction.type}`);
  }
  const own = L(lang, "kaynak hesap", "source account");
  const unknownWho = (a: AuthEntry) => L(lang, `tanınmayan tür (${a.credentialType ?? "?"})`, `unrecognized type (${a.credentialType ?? "?"})`);
  tx.auth.forEach((a, i) => {
    const until = a.expirationLedger ? L(lang, ` (ledger ${a.expirationLedger}'e kadar)`, ` (until ledger ${a.expirationLedger})`) : "";
    const tag = a.credentialType === "sorobanCredentialsAddressV2" ? " [V2]" : a.delegates?.length ? L(lang, ` [+${flattenDelegates(a.delegates).length} delege]`, ` [+${flattenDelegates(a.delegates).length} delegate(s)]`) : "";
    lines.push(`${L(lang, `Yetki #${i + 1}     : `, `Auth #${i + 1}       : `)}${a.credential === "address" ? short(a.address!) + tag : a.credential === "unknown" ? unknownWho(a) : own}${until}`);
    lines.push(renderTree(a.root, "   "));
  });
  lines.push("");
  lines.push(`${L(lang, "Karar: ", "Verdict: ")}${icon}`);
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

export function analyzeSimulation(sim: SimulationResult, lang?: Lang): Finding[] {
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
        title: L(lang, "Kontrat kodu değişiyor (simülasyon)", "Contract code changes (simulation)"),
        detail: L(lang,
          `${after.contract} kontratının WASM karması ${before.wasm.slice(0, 8)}… → ${after.wasm.slice(0, 8)}… olarak değişiyor. Bu, yetki ağacında görünmeyen bir kod güncellemesidir.`,
          `The WASM hash of contract ${after.contract} changes from ${before.wasm.slice(0, 8)}… to ${after.wasm.slice(0, 8)}…. This is a code update that does not appear in the authorization tree.`),
        path: "stateChanges",
      });
    }
    for (const [k, v] of after.storage) {
      const old = before.storage.get(k);
      if (ADMIN_STORAGE_KEYS.test(k) && old !== undefined && JSON.stringify(old) !== JSON.stringify(v)) {
        out.push({
          id: "admin-storage-changed", severity: "high",
          title: L(lang, "Yönetici/sahip kaydı değişiyor (simülasyon)", "Admin/owner record changes (simulation)"),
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
  const impact = summarizeImpact(tx, sim);
  const findings = [
    ...base.findings,
    ...analyzeSimulation(sim, opts.lang),
    ...unexplainedOutflows(impact, opts.lang),
    ...(opts.intent ? intentFindings(tx, impact, opts.intent, opts.lang) : []),
  ];
  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, info: 3 };
  findings.sort((x, y) => rank[x.severity] - rank[y.severity]);
  const verdict: Verdict = findings.some((f) => f.severity === "critical") ? "block" : findings.some((f) => f.severity === "high") ? "review" : "ok";
  return { verdict, findings };
}

// ---------- etki özeti ----------
// "Bu işlem sonunda hesabından ne çıkar, ne girer, hangi yetki verilir, hangi kayıt değişir?"
// İki kaynak AYRI tutulur ve toplanmaz: "args" (yetki ağacındaki çağrı argümanları, SEP-41 adlarına göre)
// ve "simulation" (kullanıcının verdiği stateChanges; bu işleme ait olduğu doğrulanmaz).

export interface Movement {
  direction: "out" | "in" | "other";
  source: "args" | "simulation";
  /** Etkilenen hesap ("out"/"in" ise sizin hesabınız). */
  account: string;
  counterparty: string | null;
  /** Ham birim; okunamıyorsa null (tahmin edilmez). */
  amount: string | null;
  /** "args": token kontratı. */
  contract?: string;
  /** "simulation": klasik varlık kodu. */
  asset?: string;
  decimals?: number;
  decimalsFrom?: "user" | "classic";
  fn?: string;
  path: string;
}
export interface Permission {
  kind: "allowance" | "authorization" | "admin" | "upgrade" | "create";
  account: string | null;
  contract: string;
  grantee: string | null;
  amount: string | null;
  unlimited: boolean;
  expirationLedger?: number;
  /** Simülasyonun latestLedger değerine göre kalan ledger. */
  ledgersLeft?: number;
  fn: string;
  path: string;
}
export interface RecordChange {
  kind: "code" | "admin" | "instance" | "data";
  change: "created" | "updated" | "removed";
  contract: string;
  key?: string;
  before?: string;
  after?: string;
}
export interface Impact {
  /** "args-only": simülasyon yok, özet KISMİ. */
  coverage: "args+simulation" | "args-only";
  yours: string[];
  movements: Movement[];
  permissions: Permission[];
  records: RecordChange[];
  /** Çözülemeyen simülasyon kaydı sayısı. */
  unreadable: number;
}
export interface ImpactOptions {
  /** Token kontratı → ondalık sayısı (kullanıcı beyanı). */
  decimals?: Record<string, number>;
}

const isAddress = (v: unknown): v is string => typeof v === "string" && /^[GCM][A-Z2-7]{55,68}$/.test(v);
const addressAt = (inv: Invocation, i: number): string | null => (isAddress(inv.args[i]) ? (inv.args[i] as string) : null);
// BigInt("") 0 verir, "0x.." baytları sayı gibi okunur: yalnızca düz tam sayı kabul edilir.
const amountAt = (inv: Invocation, i: number): string | null => {
  const v = inv.args[i];
  if (typeof v === "number") return Number.isSafeInteger(v) ? String(v) : null;
  return typeof v === "string" && /^-?\d+$/.test(v) ? v : null;
};

// SEP-41 / SAC argüman sıraları: [kimden, kime, miktar] konumları.
const MOVE_SHAPES: Record<string, { from?: number; to?: number; amount: number; args: number }> = {
  transfer: { from: 0, to: 1, amount: 2, args: 3 },
  transfer_from: { from: 1, to: 2, amount: 3, args: 4 },
  burn: { from: 0, amount: 1, args: 2 },
  burn_from: { from: 1, amount: 2, args: 3 },
  clawback: { from: 0, amount: 1, args: 2 },
  mint: { to: 0, amount: 1, args: 2 },
};

function movementOf(inv: Invocation, yours: Set<string>): Movement | undefined {
  const shape = MOVE_SHAPES[inv.fn];
  if (!shape || inv.args.length !== shape.args) return undefined;
  const from = shape.from === undefined ? null : addressAt(inv, shape.from);
  const to = shape.to === undefined ? null : addressAt(inv, shape.to);
  if ((shape.from !== undefined && !from) || (shape.to !== undefined && !to)) return undefined;
  const direction = from && yours.has(baseAccount(from)) ? "out" : to && yours.has(baseAccount(to)) ? "in" : "other";
  return {
    direction, source: "args",
    account: direction === "in" ? to! : (from ?? to)!,
    counterparty: direction === "in" ? from : from ? to : null,
    amount: amountAt(inv, shape.amount), contract: inv.contract, fn: inv.fn, path: inv.path,
  };
}

function permissionOf(inv: Invocation): Permission | undefined {
  const p = (kind: Permission["kind"], account: string | null, grantee: string | null, amount: string | null = null): Permission =>
    ({ kind, account, contract: inv.contract, grantee, amount, unlimited: false, fn: safeText(inv.fn), path: inv.path });
  if (inv.fn === "approve") {
    const amount = amountAt(inv, 2);
    const expiration = typeof inv.args[3] === "number" ? inv.args[3] : undefined;
    return {
      ...p("allowance", addressAt(inv, 0), addressAt(inv, 1), amount),
      unlimited: amount !== null && BigInt(amount) >= UNLIMITED_THRESHOLD,
      ...(expiration === undefined ? {} : { expirationLedger: expiration }),
    };
  }
  if (inv.fn === "set_authorized") return p("authorization", null, addressAt(inv, 0));
  if (UPGRADE_FNS.has(inv.fn)) return p("upgrade", null, null);
  if (ADMIN_FNS.has(inv.fn)) return p("admin", null, addressAt(inv, 0));
  if (inv.fn === "<create_contract>") return p("create", null, null);
  return undefined;
}

/** Muxed (M…) adres, altındaki G hesabıyla aynı hesaptır. */
function baseAccount(a: string): string {
  return a.startsWith("M") ? StrKey.encodeEd25519PublicKey(StrKey.decodeMed25519PublicKey(a).subarray(0, 32)) : a;
}

/**
 * Etki için bakılacak çağrılar. Üst düzey çağrı yetki kökü olarak da göründüyse bir kez sayılır.
 * Aynı imzacının iki özdeş çağrısı (aynı ağaçta ya da ayrı girdilerde) iki ayrı etkidir;
 * yalnızca FARKLI imzacıların ağaçlarında tekrarlanan aynı düğüm bir kez sayılır.
 */
function effectiveCalls(tx: DecodedTx): Invocation[] {
  const idOf = (i: Invocation) => JSON.stringify([i.contract, i.fn, i.args]);
  const calls: Invocation[] = [];
  const counted = new Map<string, number>();
  const bySigner = new Map<string, number>();
  tx.auth.forEach((a, index) => {
    const signer = a.address ? baseAccount(a.address) : a.credential === "source_account" ? baseAccount(tx.source) : `#${index}`;
    for (const inv of flatten(a.root)) {
      const k = `${inv.path}|${idOf(inv)}`;
      const mine = `${signer}|${k}`;
      const n = (bySigner.get(mine) ?? 0) + 1;
      bySigner.set(mine, n);
      if (n > (counted.get(k) ?? 0)) { counted.set(k, n); calls.push(inv); }
    }
  });
  if (tx.hostFunction.type === "invoke_contract") {
    const top = tx.hostFunction.invocation;
    if (!tx.auth.some((a) => idOf(a.root) === idOf(top))) calls.unshift(top);
  }
  return calls;
}

function yourAccounts(tx: DecodedTx): string[] {
  return [...new Set([tx.source, ...tx.auth.flatMap((a) => (a.address ? [a.address] : []))].map(baseAccount))];
}

const valueText = (v: xdr.ScVal): string => safeText(JSON.stringify(argToNative(v)) ?? "?");

function classicBalance(data: xdr.LedgerEntryData): { account: string; asset: string; balance: bigint } | undefined {
  const type = data.switch().name;
  if (type === "account") {
    const a = data.account();
    return { account: StrKey.encodeEd25519PublicKey(a.accountId().ed25519()), asset: "XLM", balance: BigInt(a.balance().toString()) };
  }
  if (type !== "trustline") return undefined;
  const t = data.trustLine();
  const asset = t.asset();
  const kind = asset.switch().name;
  const code = kind === "assetTypeCreditAlphanum4" ? asset.alphaNum4().assetCode() : kind === "assetTypeCreditAlphanum12" ? asset.alphaNum12().assetCode() : undefined;
  return {
    account: StrKey.encodeEd25519PublicKey(t.accountId().ed25519()),
    asset: code ? safeText(asText(code).replace(/\0+$/, ""), 12) : "pool-share",
    balance: BigInt(t.balance().toString()),
  };
}

function applyStateChange(sc: SimStateChange, yours: Set<string>, out: Impact): void {
  const read = (x: string | null | undefined) => (x ? xdr.LedgerEntry.fromXDR(x, "base64").data() : undefined);
  const before = read(sc.before);
  const after = read(sc.after);
  const any = after ?? before;
  if (!any) throw new Error("empty state change");
  const change: RecordChange["change"] = !before ? "created" : !after ? "removed" : "updated";

  const b = before && classicBalance(before);
  const a = after && classicBalance(after);
  if (a || b) {
    const delta = (a?.balance ?? 0n) - (b?.balance ?? 0n);
    if (delta === 0n) return;
    const who = (a ?? b)!;
    out.movements.push({
      direction: yours.has(who.account) ? (delta < 0n ? "out" : "in") : "other", source: "simulation",
      account: who.account, counterparty: null, amount: (delta < 0n ? -delta : delta).toString(),
      asset: who.asset, decimals: 7, decimalsFrom: "classic", path: "stateChanges",
    });
    return;
  }
  if (any.switch().name !== "contractData") return;
  const cd = any.contractData();
  const contract = Address.fromScAddress(cd.contract()).toString();

  if (cd.key().switch().name === "scvLedgerKeyContractInstance") {
    const old = instanceOf(sc.before);
    const now = instanceOf(sc.after);
    if (!old || !now) { out.records.push({ kind: "instance", change, contract }); return; }
    if (old.wasm !== now.wasm) out.records.push({ kind: "code", change, contract, before: old.wasm ?? "-", after: now.wasm ?? "-" });
    for (const k of new Set([...old.storage.keys(), ...now.storage.keys()])) {
      const x = JSON.stringify(old.storage.get(k));
      const y = JSON.stringify(now.storage.get(k));
      if (x === y) continue;
      out.records.push({
        kind: ADMIN_STORAGE_KEYS.test(k) ? "admin" : "instance",
        change: x === undefined ? "created" : y === undefined ? "removed" : "updated",
        contract, key: safeText(k), before: x === undefined ? undefined : safeText(x), after: y === undefined ? undefined : safeText(y),
      });
    }
    return;
  }
  const oldVal = before && before.contractData().val();
  const newVal = after && after.contractData().val();
  if (oldVal && newVal && oldVal.toXDR("base64") === newVal.toXDR("base64")) return;
  out.records.push({
    kind: ADMIN_STORAGE_KEYS.test(JSON.stringify(argToNative(cd.key()))) ? "admin" : "data",
    change, contract, key: keyText(cd.key()),
    before: oldVal && valueText(oldVal), after: newVal && valueText(newVal),
  });
}

export function summarizeImpact(tx: DecodedTx, sim: SimulationResult = {}, opts: ImpactOptions = {}): Impact {
  const yours = new Set(yourAccounts(tx));
  const hasSim = Array.isArray(sim.stateChanges);
  const latest = (sim as { latestLedger?: unknown }).latestLedger;
  const out: Impact = {
    coverage: hasSim ? "args+simulation" : "args-only",
    yours: [...yours], movements: [], permissions: [], records: [], unreadable: 0,
  };
  for (const inv of effectiveCalls(tx)) {
    const m = movementOf(inv, yours);
    if (m) {
      const d = opts.decimals?.[m.contract!];
      out.movements.push(d === undefined ? m : { ...m, decimals: d, decimalsFrom: "user" });
    }
    const p = permissionOf(inv);
    if (p) {
      if (p.expirationLedger !== undefined && typeof latest === "number") p.ledgersLeft = p.expirationLedger - latest;
      out.permissions.push(p);
    }
  }
  for (const sc of sim.stateChanges ?? []) {
    try {
      applyStateChange(sc, yours, out);
    } catch {
      out.unreadable++;
    }
  }
  return out;
}

/** Tablo ile kurallar çelişmesin: simülasyonda bakiyeniz düşüyor ama hiçbir yetkili çağrı bunu açıklamıyorsa REVIEW. */
function unexplainedOutflows(impact: Impact, lang: Lang | undefined): Finding[] {
  // Her argüman toplamı (hesap + token) en çok BİR simülasyon düşüşünü, o da en fazla kendi tutarı kadar açıklar.
  const totals = new Map<string, bigint>();
  for (const m of impact.movements) {
    if (m.source !== "args" || m.direction !== "out" || m.amount === null || m.amount.startsWith("-")) continue;
    const k = `${baseAccount(m.account)}|${m.contract}`;
    totals.set(k, (totals.get(k) ?? 0n) + BigInt(m.amount));
  }
  const free = [...totals].map(([k, amount]) => ({ account: k.split("|")[0]!, amount }));
  return impact.movements
    .filter((m) => m.source === "simulation" && m.direction === "out")
    .sort((x, y) => (BigInt(y.amount!) > BigInt(x.amount!) ? 1 : -1))
    .filter((m) => {
      // En küçük yeterli toplam kullanılır.
      const fits = free.filter((t) => t.account === m.account && t.amount >= BigInt(m.amount!)).sort((x, y) => (x.amount > y.amount ? 1 : -1))[0];
      if (!fits) return true;
      free.splice(free.indexOf(fits), 1);
      return false;
    })
    .map((m) => ({
      id: "unexplained-outflow", severity: "high" as const,
      title: L(lang, "Açıklanmayan bakiye düşüşü (simülasyon)", "Unexplained balance decrease (simulation)"),
      detail: L(lang,
        `${short(m.account)} hesabından ${amountText(m, lang)} ${m.asset} çıkıyor, ama yetki ağacındaki çağrılar bunu açıklamıyor.`,
        `${amountText(m, lang)} ${m.asset} leaves ${short(m.account)}, but the calls in the authorization tree do not account for it.`),
      path: "stateChanges",
    }));
}

function amountText(m: { amount: string | null; decimals?: number; decimalsFrom?: string }, lang: Lang | undefined): string {
  if (m.amount === null) return L(lang, "okunamayan miktar", "unreadable amount");
  if (m.decimals === undefined) return `${m.amount} ${L(lang, "(ham birim)", "(raw units)")}`;
  const sign = m.amount.startsWith("-") ? "-" : "";
  const digits = m.amount.replace("-", "").padStart(m.decimals + 1, "0");
  const whole = digits.slice(0, digits.length - m.decimals);
  const frac = digits.slice(digits.length - m.decimals).replace(/0+$/, "");
  const value = `${sign}${whole}${frac ? "." + frac : ""}`;
  return m.decimalsFrom === "user"
    ? `${value} ${L(lang, `(${m.decimals} ondalık, sizin verdiğiniz)`, `(${m.decimals} decimals, given by you)`)}`
    : value;
}

export interface ImpactSection {
  title: string;
  lines: string[];
}

/** Etki tablosu, CLI, web ve fiş için ortak metin satırları. */
export function impactSections(i: Impact, lang?: Lang): ImpactSection[] {
  const what = (m: Movement) => (m.source === "simulation" ? `${m.asset}` : `token ${short(m.contract!)}`);
  const from = (m: Movement) => (m.source === "simulation" ? L(lang, "simülasyon", "simulation") : `${L(lang, "argümanlar", "arguments")}: ${safeText(m.path)}`);
  const move = (m: Movement) => {
    const to = m.counterparty ? ` ${m.direction === "in" ? L(lang, "gönderen", "from") : L(lang, "alıcı", "to")} ${short(m.counterparty)}` : "";
    return `${short(m.account)}: ${amountText(m, lang)} ${what(m)}${to} [${from(m)}]`;
  };
  const kinds: Record<Permission["kind"], string> = {
    allowance: L(lang, "harcama yetkisi", "spending allowance"),
    authorization: L(lang, "token yetkilendirme durumu", "token authorization flag"),
    admin: L(lang, "yönetici/sahip yetkisi", "admin/owner authority"),
    upgrade: L(lang, "kontrat kodunu değiştirme", "change contract code"),
    create: L(lang, "kontrat oluşturma", "contract creation"),
  };
  const permission = (p: Permission) => {
    let s = `${kinds[p.kind]} (${p.fn}, ${p.contract === "-" ? "-" : short(p.contract)})`;
    if (p.grantee) s += ` → ${short(p.grantee)}`;
    if (p.kind === "allowance") {
      s += `: ${p.unlimited ? L(lang, "SINIRSIZ", "UNLIMITED") : amountText({ amount: p.amount }, lang)}`;
      if (p.ledgersLeft !== undefined) {
        const days = (p.ledgersLeft / DAY_IN_LEDGERS).toFixed(1);
        s += L(lang, `, ${p.ledgersLeft} ledger daha geçerli (~${days} gün, ledger başına ~5 sn varsayımı)`, `, valid for ${p.ledgersLeft} more ledgers (~${days} days, assuming ~5 s per ledger)`);
      } else if (p.expirationLedger !== undefined) {
        s += L(lang, `, ledger ${p.expirationLedger}'e kadar`, `, until ledger ${p.expirationLedger}`);
      }
    }
    return s;
  };
  const changes = { created: L(lang, "oluşturuluyor", "created"), updated: L(lang, "değişiyor", "changed"), removed: L(lang, "siliniyor", "removed") };
  const record = (r: RecordChange) => {
    const name = r.kind === "code" ? L(lang, "KONTRAT KODU", "CONTRACT CODE") : r.kind === "admin" ? L(lang, "YÖNETİCİ kaydı", "ADMIN record") : r.kind === "instance" ? L(lang, "kontrat örneği", "contract instance") : L(lang, "kontrat kaydı", "contract record");
    const cut = (v: string) => (r.kind === "code" ? v.slice(0, 8) + "…" : v);
    const values = r.before !== undefined && r.after !== undefined ? `: ${cut(r.before)} → ${cut(r.after)}` : r.after !== undefined ? `: ${cut(r.after)}` : "";
    return `${short(r.contract)} ${name}${r.key ? ` ${r.key}` : ""} ${changes[r.change]}${values}`;
  };
  const of = (d: Movement["direction"]) => i.movements.filter((m) => m.direction === d).map(move);
  const sections: ImpactSection[] = [
    { title: L(lang, "Hesabınızdan çıkan", "Leaves your account"), lines: of("out") },
    { title: L(lang, "Hesabınıza giren", "Comes into your account"), lines: of("in") },
    { title: L(lang, "Verilen yetki", "Permission given"), lines: i.permissions.map(permission) },
    { title: L(lang, "Değişen kayıt", "Records changed"), lines: i.records.map(record) },
  ];
  const others = of("other");
  if (others.length) sections.push({ title: L(lang, "Başkaları arasındaki hareket", "Movements between others"), lines: others });
  return sections;
}

/** Tablonun sınırlarını söyleyen notlar. */
export function impactNotes(i: Impact, lang?: Lang): string[] {
  const notes = [
    i.coverage === "args-only"
      ? L(lang, "KISMİ özet: simülasyon yok, yalnızca çağrı argümanlarından.", "PARTIAL summary: no simulation, from call arguments only.")
      : L(lang, "Simülasyon dosyasını siz verdiniz; bu işleme ait olduğu doğrulanmadı.", "You supplied the simulation file; it was not verified to belong to this transaction."),
  ];
  if (i.unreadable) notes.push(L(lang, `${i.unreadable} simülasyon kaydı okunamadı.`, `${i.unreadable} simulation record(s) could not be read.`));
  notes.push(L(lang, "Kural tabanlıdır; kontrat kodunu denetlemez. Listede olmaması güvenli demek değildir.", "Rule based; it does not audit contract code. Not being listed does not mean it is safe."));
  return notes;
}

export function formatImpact(i: Impact, lang?: Lang): string {
  const lines = [L(lang, "Etki tablosu", "Impact table")];
  for (const s of impactSections(i, lang)) {
    lines.push(`  ${s.title}:`);
    for (const l of s.lines.length ? s.lines : [L(lang, "(görülen yok)", "(none seen)")]) lines.push(`    ${l}`);
  }
  for (const n of impactNotes(i, lang)) lines.push(`  * ${n}`);
  return lines.join("\n");
}

// ---------- çevrimdışı niyet kontrolü ----------

export interface Intent {
  contract: string;
  fn: string;
  recipients?: string[];
  /** Toplam çıkış üst sınırı, ham birim. */
  maxAmount?: string;
  token?: string;
}

/** Niyet JSON'u sıkı okunur: boş, bozuk ya da bilinmeyen anahtarlı niyet hiçbir zaman "geçti" sayılmaz. */
export function parseIntent(json: string): Intent {
  const bad = (tr: string, en: string): never => {
    throw new LocalizedError(`geçersiz niyet: ${tr}`, `invalid intent: ${en}`);
  };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    bad("JSON okunamadı", "not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("bir JSON nesnesi olmalı", "must be a JSON object");
  const o = raw as Record<string, unknown>;
  const unknown = Object.keys(o).filter((k) => !["contract", "fn", "recipients", "maxAmount", "token"].includes(k));
  if (unknown.length) bad(`bilinmeyen anahtar: ${safeText(unknown.join(", "))}`, `unknown key: ${safeText(unknown.join(", "))}`);
  if (!isAddress(o["contract"])) bad('"contract" bir adres olmalı', '"contract" must be an address');
  if (typeof o["fn"] !== "string" || !o["fn"]) bad('"fn" gerekli', '"fn" is required');
  const intent: Intent = { contract: o["contract"] as string, fn: o["fn"] as string };
  if (o["recipients"] !== undefined) {
    const r = o["recipients"];
    if (!Array.isArray(r) || !r.every(isAddress)) bad('"recipients" adres listesi olmalı', '"recipients" must be a list of addresses');
    intent.recipients = r as string[];
  }
  if (o["maxAmount"] !== undefined) {
    const m = o["maxAmount"];
    const ok = typeof m === "number" ? Number.isSafeInteger(m) && m >= 0 : typeof m === "string" && /^\d+$/.test(m);
    if (!ok) bad('"maxAmount" negatif olmayan tam sayı (ham birim) olmalı', '"maxAmount" must be a non-negative integer (raw units)');
    intent.maxAmount = String(m);
  }
  if (o["token"] !== undefined) {
    if (!isAddress(o["token"])) bad('"token" bir adres olmalı', '"token" must be an address');
    intent.token = o["token"] as string;
  }
  return intent;
}

function intentFindings(tx: DecodedTx, impact: Impact, intent: Intent, lang: Lang | undefined): Finding[] {
  const out: Finding[] = [];
  const miss = (tr: string, en: string, path: string) => out.push({
    id: "intent-mismatch", severity: "critical",
    title: L(lang, "Beyan edilen niyetle uyuşmuyor", "Does not match the declared intent"),
    detail: L(lang, tr, en), path,
  });
  const declared = (contract: string, fn: string) => contract === intent.contract && fn === intent.fn;
  const wanted = `${short(intent.contract)}.${safeText(intent.fn)}`;
  const top = tx.hostFunction.type === "invoke_contract" ? tx.hostFunction.invocation : undefined;
  if (!top || !declared(top.contract, top.fn)) {
    const actual = top ? `${short(top.contract)}.${safeText(top.fn)}` : tx.hostFunction.type;
    miss(`Üst çağrı ${actual}; beyan edilen ${wanted}.`, `The top-level call is ${actual}; declared was ${wanted}.`, actual);
  }

  const yours = new Set(impact.yours);
  const allowed = (a: string | null) => a !== null && !!intent.recipients?.includes(a);
  const over = (amount: string | null) => amount === null || intent.maxAmount === undefined || BigInt(amount) < 0n || BigInt(amount) > BigInt(intent.maxAmount);
  for (const inv of effectiveCalls(tx)) {
    const root = inv.depth === 0 && declared(inv.contract, inv.fn);
    const move = movementOf(inv, yours);
    // "other": sizin yetkinizle yapılan ama sizin bakiyenizden çıkmayan hareket (mint, başkasının fonu) → alıcısı beyan edilmiş olmalı.
    if (move && (move.direction !== "other" || allowed(move.fn === "mint" ? move.account : move.counterparty))) continue;
    if (inv.fn === "approve" && root && allowed(addressAt(inv, 1)) && !over(amountAt(inv, 2))) continue;
    if (root && !permissionOf(inv)) continue;
    miss(`Niyette olmayan çağrı ya da yetki: ${safeText(inv.path)}.`, `A call or permission that is not in the intent: ${safeText(inv.path)}.`, inv.path);
  }

  const totals = new Map<string, bigint>();
  for (const m of impact.movements.filter((m) => m.source === "args" && m.direction === "out")) {
    const destroysAsDeclared = m.counterparty === null && declared(m.contract!, m.fn!);
    if (!destroysAsDeclared && !allowed(m.counterparty)) {
      const to = m.counterparty ? short(m.counterparty) : L(lang, "(yakma/geri alma)", "(burn/clawback)");
      miss(`Beyan edilmemiş alıcı: ${to}.`, `Undeclared recipient: ${to}.`, m.path);
    }
    if (m.amount === null || m.amount.startsWith("-")) miss("Çıkan miktar okunamıyor.", "An outgoing amount cannot be read.", m.path);
    else totals.set(m.contract!, (totals.get(m.contract!) ?? 0n) + BigInt(m.amount));
    if (m.contract !== (intent.token ?? intent.contract)) miss(`Beyan edilmemiş token: ${short(m.contract!)}.`, `Undeclared token: ${short(m.contract!)}.`, m.path);
  }
  if (totals.size > 1) miss("Birden fazla token çıkıyor; niyet tek bir üst sınır veriyor.", "More than one token leaves; the intent declares a single maximum.", "intent");
  for (const [token, total] of totals) {
    if (over(total.toString())) {
      const max = intent.maxAmount ?? L(lang, "yok", "none");
      miss(`${short(token)} toplam çıkışı ${total}; beyan edilen üst sınır ${max}.`, `Total outflow of ${short(token)} is ${total}; the declared maximum is ${max}.`, "intent");
    }
  }

  if (impact.records.some((r) => r.kind === "code" || r.kind === "admin")) miss("Simülasyon kontrat kodu ya da yönetici kaydı değişimi gösteriyor.", "The simulation shows a contract code or admin record change.", "stateChanges");
  if (unexplainedOutflows(impact, lang).length) miss("Simülasyonda niyette olmayan bakiye düşüşü var.", "The simulation shows a balance decrease that is not in the intent.", "stateChanges");
  if (impact.unreadable) miss("Simülasyonun bir kısmı okunamadığı için niyet doğrulanamadı.", "Part of the simulation could not be read, so the intent could not be verified.", "stateChanges");

  const seen = new Set<string>();
  return out.filter((f) => !seen.has(f.detail) && !!seen.add(f.detail));
}

// ---------- çevrimdışı HTML fiş ----------

// Kontrol ve yön değiştirme karakterleri görünür kaçışa çevrilir (metni ters gösterme hilesi), sonra HTML kaçışı.
const html = (s: string): string =>
  s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Tek dosyalık fiş: betik ve dış kaynak yok, zaman damgası yok (aynı girdi → aynı çıktı). */
export function renderReceipt(tx: DecodedTx, result: Analysis, impact: Impact, lang?: Lang): string {
  const verdict = {
    block: L(lang, "İMZALAMA (BLOCK)", "DO NOT SIGN (BLOCK)"),
    review: L(lang, "İNCELE (REVIEW)", "REVIEW"),
    ok: L(lang, "Gizli risk bulunmadı (OK)", "No hidden risk found (OK)"),
  }[result.verdict];
  const list = (items: string[]) => `<ul>${(items.length ? items : [L(lang, "(görülen yok)", "(none seen)")]).map((i) => `<li>${html(i)}</li>`).join("")}</ul>`;
  const title = L(lang, "FlightCheck fişi", "FlightCheck receipt");
  return [
    "<!doctype html>",
    `<html lang="${lang === "en" ? "en" : "tr"}">`,
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    "<style>body{font:15px/1.5 system-ui,sans-serif;background:#f3e9d2;color:#3d1224;max-width:760px;margin:24px auto;padding:0 16px}h1,h2,h3{color:#a82a55;margin:20px 0 6px}code{word-break:break-all}li{overflow-wrap:anywhere}.v{border:3px solid #a82a55;background:#fbf5e6;padding:12px;font-weight:700}</style>",
    "</head>",
    "<body>",
    `<h1>${title}</h1>`,
    `<p>${L(lang, "Testnet/yerel demo. Güvenlik garantisi değildir.", "Testnet/local demo. Not a security guarantee.")}</p>`,
    `<p class="v">${verdict}</p>`,
    `<h2>${L(lang, "İşlem karması", "Transaction hash")}</h2><p><code>${html(tx.txHash)}</code></p>`,
    `<h2>${L(lang, "Etki tablosu", "Impact table")}</h2>`,
    ...impactSections(impact, lang).map((s) => `<h3>${html(s.title)}</h3>${list(s.lines)}`),
    list(impactNotes(impact, lang)),
    `<h2>${L(lang, "Bulgular", "Findings")}</h2>`,
    list(result.findings.map((f) => `[${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`)),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
