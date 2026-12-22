// @flightcheck/core: Soroban işlem + yetki ağacı (SorobanAuthorizationEntry) çözücü ve risk motoru.
// DEMO / TESTNET ONLY. Ağ erişimi yok; yalnızca verilen XDR'ı çözümler.
import { Address, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";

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
  const safe = raw.replace(/[^\x20-\x7e…]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
  return safe.length > MAX_KEY_CHARS ? `${safe.slice(0, MAX_KEY_CHARS)}…` : safe;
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
          `${who} klasik bir hesap; yetkisi Ed25519 imzasına dayanır. Klasik hesaplar için kuantuma dayanıklı imzacı hedefi 2027 (Stellar planı), şu an yalnızca kontrat hesaplarıyla mümkün.`,
          `${who} is a classic account; its authorization relies on an Ed25519 signature. The quantum-resistant signer target for classic accounts is 2027 (Stellar plan); today it is only possible with contract accounts.`),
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
  const findings = [...base.findings, ...analyzeSimulation(sim, opts.lang)];
  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, info: 3 };
  findings.sort((x, y) => rank[x.severity] - rank[y.severity]);
  const verdict: Verdict = findings.some((f) => f.severity === "critical") ? "block" : findings.some((f) => f.severity === "high") ? "review" : "ok";
  return { verdict, findings };
}
