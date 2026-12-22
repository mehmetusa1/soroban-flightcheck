// FlightCheck web arayüzü (TR/EN). Güvenlik: işlem içeriği (semboller, argümanlar) güvenilmezdir;
// yalnızca textContent ile DOM'a yazılır, asla innerHTML kullanılmaz. Dil metinleri i18n.js'tedir.
import { analyzeWithSimulation, decodeTransaction, impactNotes, impactSections, parseIntent, renderReceipt, summarizeImpact } from "./core.js";
import { EXAMPLES } from "./examples.js";
import { createLedgerSigner, createSimulatedSigner, signIfSafe } from "./signer.js";
import { LANGS, STRINGS, pickInitialLang, translateMessage } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const short = (a) => (typeof a === "string" && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : String(a));
const isAddr = (x) => typeof x === "string" && /^[GC][A-Z2-7]{55}$/.test(x);

// ---------- dil ----------
let lang = "en";
const t = (key, ...args) => {
  const v = STRINGS[lang][key];
  return typeof v === "function" ? v(...args) : v;
};
const msgOf = (e) => translateMessage(e instanceof Error ? e.message : String(e), lang);

// Dile bağlı dinamik durum satırları: dil değişince aynı işlev yeniden çağrılır.
const statuses = new Map();
function setStatus(id, cls, fn) {
  statuses.set(id, { cls, fn });
  const n = $(id);
  n.className = cls;
  n.textContent = fn();
}
function refreshStatuses() {
  for (const [id, s] of statuses) $(id).textContent = s.fn();
}

const VERDICT = {
  block: { cls: "block", icon: "🛑", title: "verdictBlock", sub: "verdictBlockSub" },
  review: { cls: "review", icon: "⚠️", title: "verdictReview", sub: "verdictReviewSub" },
  ok: { cls: "ok", icon: "✅", title: "verdictOk", sub: "verdictOkSub" },
};
const SEV = { critical: "sevCritical", high: "sevHigh", medium: "sevMedium", info: "sevInfo" };

let currentHash = "";
let current = null; // { xdr, tx, sim, opts, result }
let signer = null;
let screenState = null; // { kind } cihaz ekranı görünür mü

function renderInvocation(inv) {
  const li = el("li");
  const row = el("div", "call");
  const create = inv.fn === "<create_contract>";
  row.append(el("span", "contract", create ? "" : short(inv.contract)), el("span", "dot", create ? "" : "."), el("span", "fn", inv.fn));
  const args = inv.args.map((a) => (isAddr(a) ? short(a) : JSON.stringify(a))).join(", ");
  row.append(el("span", "args", `(${args})`));
  li.append(row);
  if (inv.subs.length) {
    const ul = el("ul");
    inv.subs.forEach((s) => ul.append(renderInvocation(s)));
    li.append(ul);
  }
  return li;
}

function renderTree(tx) {
  const box = $("tree");
  box.replaceChildren();
  const addTree = (title, inv) => {
    box.append(el("h4", null, title));
    const ul = el("ul", "tree");
    ul.append(renderInvocation(inv));
    box.append(ul);
  };
  if (tx.hostFunction.type === "invoke_contract") addTree(t("topCall"), tx.hostFunction.invocation);
  else box.append(el("p", null, t("txType", tx.hostFunction.type)));
  tx.auth.forEach((a, i) => {
    const who = a.credential === "address" ? short(a.address) : a.credential === "unknown" ? t("unknownCredential", a.credentialType) : t("sourceAccount");
    addTree(t("authN", i + 1, who, a.expirationLedger), a.root);
  });
}

function renderFindings(findings) {
  const ul = $("findings");
  ul.replaceChildren();
  if (!findings.length) {
    ul.append(el("li", "muted", t("noFindings")));
    return;
  }
  for (const f of findings) {
    const li = el("li", `finding ${f.severity}`);
    li.append(el("span", "sev", t(SEV[f.severity])), el("strong", null, ` ${f.title}`), el("p", null, f.detail), el("code", "path", f.path));
    ul.append(li);
  }
}

function renderImpact() {
  const impact = summarizeImpact(current.tx, current.sim);
  const box = $("impact");
  box.replaceChildren();
  const list = (cls, lines) => {
    const ul = el("ul", cls);
    lines.forEach((l) => ul.append(el("li", null, l)));
    return ul;
  };
  for (const s of impactSections(impact, lang)) box.append(el("h4", null, s.title), list("impact", s.lines.length ? s.lines : [t("noneSeen")]));
  box.append(list("impact muted", impactNotes(impact, lang)));
}

// Fiş tek dosya olarak indirilir; ağ isteği yoktur.
function downloadReceipt() {
  if (!current) return;
  const html = renderReceipt(current.tx, current.result, summarizeImpact(current.tx, current.sim), lang);
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = el("a");
  a.href = url;
  a.download = `flightcheck-${currentHash.slice(0, 8)}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderResult() {
  const v = VERDICT[current.result.verdict];
  const box = $("verdict");
  box.className = `verdict ${v.cls}`;
  const text = el("div");
  text.append(el("strong", null, t(v.title)), el("span", null, t(v.sub)));
  box.replaceChildren(el("span", "icon", v.icon), text);
  renderTree(current.tx);
  renderImpact();
  renderFindings(current.result.findings);
}

function checkDeviceHash() {
  const v = $("device-hash").value.trim().toLowerCase().replace(/^0x/, "").replace(/\s+/g, "");
  let cls = "muted";
  let key = "hashHint";
  if (currentHash && v) {
    if (v.length < 8) key = "hashShort";
    else {
      const match = v.length === 64 ? v === currentHash : currentHash.startsWith(v) || currentHash.endsWith(v);
      cls = match ? "ok-text" : "error-text";
      key = match ? "hashMatch" : "hashMismatch";
    }
  }
  setStatus("hash-check", cls, () => t(key));
}

function showError(fn) {
  setStatus("error", "error", fn);
  $("error").hidden = false;
}

function analyze() {
  $("error").hidden = true;
  statuses.delete("error");
  try {
    const xdr = $("xdr").value.trim();
    if (!xdr) throw new Error("__xdr_empty__");
    const simText = $("sim").value.trim();
    const sim = simText ? JSON.parse(simText) : {};
    const rec = $("recipients").value.split(",").map((s) => s.trim()).filter(Boolean);
    const tx = decodeTransaction(xdr, "testnet");
    const intentText = $("intent").value.trim();
    const opts = { expectedRecipients: rec.length ? rec : undefined, pqReadiness: $("pq").checked, intent: intentText ? parseIntent(intentText) : undefined };
    const result = analyzeWithSimulation(tx, sim, { ...opts, lang });

    currentHash = tx.txHash;
    current = { xdr, tx, sim, opts, result };
    screenState = null;
    $("device-screen").hidden = true;
    $("signed").hidden = true;
    $("signed-label").hidden = true;
    $("hash").textContent = tx.txHash;
    renderResult();
    $("empty").hidden = true;
    $("result").hidden = false;
    checkDeviceHash();
    updateSignState();
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    // Hata sonrası eski sonuç ekranda ya da imzalanabilir kalmasın.
    current = null;
    currentHash = "";
    $("result").hidden = true;
    $("empty").hidden = false;
    updateSignState();
    // core hataları iki dili de taşır (LocalizedError.text).
    showError(() => `${t("errorPrefix")}: ${raw === "__xdr_empty__" ? t("xdrEmpty") : typeof e?.text === "function" ? e.text(lang) : translateMessage(raw, lang)}`);
  }
}

// ---------- örnekler ----------
const ex = document.querySelector(".examples");
const exButtons = EXAMPLES.map((e, i) => {
  const b = el("button", "ghost");
  b.type = "button";
  b.addEventListener("click", () => {
    $("xdr").value = e.xdr;
    $("sim").value = JSON.stringify(e.simulation);
    $("recipients").value = "";
    $("intent").value = "";
    analyze();
  });
  ex.append(b);
  return [b, `ex${i + 1}`];
});
$("analyze").addEventListener("click", analyze);
$("receipt").addEventListener("click", downloadReceipt);
$("device-hash").addEventListener("input", checkDeviceHash);

// ---------- Ledger / simüle cihaz ----------
const mode = () => document.querySelector('input[name="mode"]:checked').value;
const deviceLabel = (s) => (s.kind === "simulated" ? t("simLabelDevice") : s.label);

function updateSignState() {
  const btn = $("sign");
  const v = current?.result.verdict;
  const ready = Boolean(signer && current);
  btn.disabled = !ready || v === "block" || (v === "review" && !$("accept-risk").checked);
  let key = "offlineNote";
  if (!current) key = "needAnalyze";
  else if (v === "block") key = "blockedNote";
  else if (!signer) key = "needConnect";
  else if (v === "review" && !$("accept-risk").checked) key = "needAccept";
  setStatus("sign-note", "muted", () => t(key));
}

function renderScreen() {
  const screen = $("device-screen");
  if (!screenState || !signer) { screen.hidden = true; return; }
  screen.hidden = false;
  screen.textContent = "";
  screen.append(el("strong", null, signer.kind === "simulated" ? t("simScreen") : t("ledgerScreen")), el("p", null, t("toSign")), el("code", null, currentHash));
  if (signer.kind === "ledger") screen.append(el("p", "muted", t("compareHint")));
}

async function connect() {
  try {
    if (mode() === "simulated") {
      signer = createSimulatedSigner();
      const addr = short(await signer.getAddress());
      const s = signer;
      setStatus("device-info", "muted", () => `${deviceLabel(s)} · ${t("addr")}: ${addr}`);
    } else {
      if (!("hid" in navigator)) throw new Error("__no_webhid__");
      const { connectLedgerStr } = await import("./ledger.js");
      const { str } = await connectLedgerStr();
      signer = createLedgerSigner(str);
      const s = signer;
      const addr = short(await signer.getAddress());
      let cfg = null;
      try {
        const c = await str.getAppConfiguration();
        cfg = { version: c.version, hash: c.hashSigningEnabled };
      } catch { /* yapılandırma okunamadı: kritik değil */ }
      setStatus("device-info", "muted", () => `${deviceLabel(s)} · ${t("addr")}: ${addr}${cfg ? t("appVersion", cfg.version, cfg.hash) : ""}`);
    }
  } catch (e) {
    signer = null;
    const raw = e instanceof Error ? e.message : String(e);
    setStatus("device-info", "error", () => `${t("connectFail")}: ${raw === "__no_webhid__" ? t("noWebHid") : translateMessage(raw, lang)}`);
  }
  updateSignState();
}

async function sign() {
  if (!signer || !current) return;
  try {
    screenState = { kind: signer.kind };
    renderScreen();
    setStatus("sign-note", "muted", () => (signer.kind === "ledger" ? t("waitingDevice") : t("signing")));
    const r = await signIfSafe(signer, current.xdr, current.result, { acceptRisk: $("accept-risk").checked });
    if (r.txHash !== currentHash) throw new Error("__hash_differs__");
    $("signed").value = r.signedXdr;
    $("signed").hidden = false;
    $("signed-label").hidden = false;
    const addr = short(r.address);
    const warnings = r.warnings;
    setStatus("sign-note", warnings.length ? "error-text" : "ok-text", () =>
      t("signedOk", addr) + (warnings.length ? " ⚠️ " + warnings.map((w) => translateMessage(w, lang)).join(" ⚠️ ") : ""));
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    setStatus("sign-note", "error-text", () => `${t("signFail")}: ${raw === "__hash_differs__" ? t("hashDiffers") : translateMessage(raw, lang)}`);
  }
}

$("connect").addEventListener("click", connect);
$("sign").addEventListener("click", sign);
$("accept-risk").addEventListener("change", updateSignState);
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", () => {
  signer = null;
  screenState = null;
  renderScreen();
  setStatus("device-info", "muted", () => t("notConnected"));
  updateSignState();
}));

// ---------- dil değiştirme ----------
function applyLang(next) {
  lang = LANGS.includes(next) ? next : "en";
  document.documentElement.lang = lang;
  document.title = t("docTitle");
  document.querySelectorAll("[data-i18n]").forEach((n) => { n.textContent = t(n.dataset.i18n); });
  document.querySelectorAll("[data-i18n-ph]").forEach((n) => { n.placeholder = t(n.dataset.i18nPh); });
  document.querySelectorAll("[data-i18n-aria]").forEach((n) => n.setAttribute("aria-label", t(n.dataset.i18nAria)));
  document.querySelector(".brand-mark").setAttribute("aria-label", t("logoLabel"));
  exButtons.forEach(([b, key]) => { b.textContent = t(key); });
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
  if (current) {
    // Bulgu metinleri dile bağlıdır: aynı işlemi yeni dilde yeniden çözümle (imza durumuna dokunma).
    current.result = analyzeWithSimulation(current.tx, current.sim, { ...current.opts, lang });
    renderResult(); // imza notu ve düğme durumu dilden bağımsızdır; notlar refreshStatuses ile yenilenir
  }
  renderScreen();
  refreshStatuses();
}

function chooseLang(next) {
  applyLang(next);
  try { localStorage.setItem("flightcheck-lang", lang); } catch { /* depolama kapalı: sorun değil */ }
}
document.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => chooseLang(b.dataset.lang)));

let stored = null;
try { stored = localStorage.getItem("flightcheck-lang"); } catch { /* yoksay */ }
setStatus("device-info", "muted", () => t("notConnected"));
checkDeviceHash();
updateSignState();
applyLang(pickInitialLang(location.search, stored, navigator.languages ?? [navigator.language]));
