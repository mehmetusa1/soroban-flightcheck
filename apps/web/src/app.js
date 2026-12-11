// FlightCheck web arayüzü. Güvenlik: işlem içeriği (semboller, argümanlar) güvenilmezdir;
// yalnızca textContent ile DOM'a yazılır, asla innerHTML kullanılmaz.
import { analyzeWithSimulation, decodeTransaction } from "./core.js";
import { EXAMPLES } from "./examples.js";
import { createLedgerSigner, createSimulatedSigner, signIfSafe } from "./signer.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const short = (a) => (typeof a === "string" && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : String(a));
const isAddr = (x) => typeof x === "string" && /^[GC][A-Z2-7]{55}$/.test(x);

const VERDICT = {
  block: { cls: "block", icon: "🛑", title: "İMZALAMA", sub: "Gizli/tehlikeli bir yetki ya da etki bulundu." },
  review: { cls: "review", icon: "⚠️", title: "İNCELE", sub: "Doğrulamadan imzalamayın." },
  ok: { cls: "ok", icon: "✅", title: "Gizli risk bulunmadı", sub: "Bilinen kurallara göre temiz. Yine de çağrıyı kendiniz okuyun." },
};
const SEV = { critical: "KRİTİK", high: "YÜKSEK", medium: "ORTA", info: "BİLGİ" };

let currentHash = "";
let current = null; // { xdr, result }
let signer = null;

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
  if (tx.hostFunction.type === "invoke_contract") addTree("Üst düzey çağrı", tx.hostFunction.invocation);
  else box.append(el("p", null, `İşlem tipi: ${tx.hostFunction.type}`));
  tx.auth.forEach((a, i) => {
    const who = a.credential === "address" ? short(a.address) : "kaynak hesap";
    addTree(`İmza yetkisi #${i + 1} · ${who}${a.expirationLedger ? ` · ledger ${a.expirationLedger}'e kadar` : ""}`, a.root);
  });
}

function renderFindings(findings) {
  const ul = $("findings");
  ul.replaceChildren();
  if (!findings.length) {
    ul.append(el("li", "muted", "Bulgu yok."));
    return;
  }
  for (const f of findings) {
    const li = el("li", `finding ${f.severity}`);
    li.append(el("span", "sev", SEV[f.severity]), el("strong", null, ` ${f.title}`), el("p", null, f.detail), el("code", "path", f.path));
    ul.append(li);
  }
}

function checkDeviceHash() {
  const out = $("hash-check");
  const v = $("device-hash").value.trim().toLowerCase().replace(/^0x/, "").replace(/\s+/g, "");
  out.className = "muted";
  if (!currentHash || !v) { out.textContent = "Cihazdaki karmayı yazarsanız burada karşılaştırılır."; return; }
  if (v.length < 8) { out.textContent = "En az 8 karakter girin."; return; }
  const full = currentHash;
  const match = v.length === 64 ? v === full : full.startsWith(v) || full.endsWith(v);
  out.className = match ? "ok-text" : "error-text";
  out.textContent = match ? "✅ Cihazdaki karma bu analizle eşleşiyor." : "❌ EŞLEŞMİYOR: cihazın imzalayacağı işlem burada analiz edilenden farklı. İMZALAMAYIN.";
}

function analyze() {
  const err = $("error");
  err.hidden = true;
  try {
    const xdr = $("xdr").value.trim();
    if (!xdr) throw new Error("XDR boş.");
    const simText = $("sim").value.trim();
    const sim = simText ? JSON.parse(simText) : {};
    const rec = $("recipients").value.split(",").map((s) => s.trim()).filter(Boolean);
    const tx = decodeTransaction(xdr, "testnet");
    const result = analyzeWithSimulation(tx, sim, { expectedRecipients: rec.length ? rec : undefined, pqReadiness: $("pq").checked });

    const v = VERDICT[result.verdict];
    const box = $("verdict");
    box.className = `verdict ${v.cls}`;
    const text = el("div");
    text.append(el("strong", null, v.title), el("span", null, v.sub));
    box.replaceChildren(el("span", "icon", v.icon), text);
    currentHash = tx.txHash;
    current = { xdr, result };
    $("device-screen").hidden = true;
    $("signed").hidden = true;
    $("signed-label").hidden = true;
    $("hash").textContent = tx.txHash;
    renderTree(tx);
    renderFindings(result.findings);
    $("empty").hidden = true;
    $("result").hidden = false;
    checkDeviceHash();
    updateSignState();
  } catch (e) {
    err.textContent = `Hata: ${e instanceof Error ? e.message : String(e)}`;
    err.hidden = false;
  }
}

const ex = document.querySelector(".examples");
for (const e of EXAMPLES) {
  const b = el("button", "ghost", e.title);
  b.type = "button";
  b.addEventListener("click", () => {
    $("xdr").value = e.xdr;
    $("sim").value = JSON.stringify(e.simulation);
    $("recipients").value = "";
    analyze();
  });
  ex.append(b);
}
$("analyze").addEventListener("click", analyze);
$("device-hash").addEventListener("input", checkDeviceHash);

// ---------- Ledger / simüle cihaz ----------
const mode = () => document.querySelector('input[name="mode"]:checked').value;

function updateSignState() {
  const btn = $("sign");
  const note = $("sign-note");
  const v = current?.result.verdict;
  const ready = Boolean(signer && current);
  btn.disabled = !ready || v === "block" || (v === "review" && !$("accept-risk").checked);
  if (!current) note.textContent = "Önce bir işlemi analiz edin.";
  else if (v === "block") note.textContent = "BLOCK kararı: imza engellendi.";
  else if (!signer) note.textContent = "Önce cihaza bağlanın.";
  else if (v === "review" && !$("accept-risk").checked) note.textContent = "İNCELE kararı: imzalamak için riski anladığınızı işaretleyin.";
  else note.textContent = "İmza çevrimdışı üretilir, ağa gönderilmez.";
}

async function connect() {
  const info = $("device-info");
  info.className = "muted";
  try {
    if (mode() === "simulated") {
      signer = createSimulatedSigner();
      info.textContent = `${signer.label} · adres: ${short(await signer.getAddress())}`;
    } else {
      if (!("hid" in navigator)) throw new Error("Bu tarayıcı WebHID desteklemiyor (Chrome/Edge kullanın) ya da sayfa güvenli bağlamda değil.");
      const { connectLedgerStr } = await import("./ledger.js");
      const { str } = await connectLedgerStr();
      signer = createLedgerSigner(str);
      const addr = await signer.getAddress();
      let cfg = "";
      try {
        const c = await str.getAppConfiguration();
        cfg = ` · Stellar uygulaması v${c.version}${c.hashSigningEnabled === undefined ? "" : c.hashSigningEnabled ? " · hash imzalama AÇIK" : " · hash imzalama KAPALI"}`;
      } catch { /* yapılandırma okunamadı: kritik değil */ }
      info.textContent = `${signer.label} · adres: ${short(addr)}${cfg}`;
    }
  } catch (e) {
    signer = null;
    info.className = "error";
    info.textContent = `Bağlanılamadı: ${e instanceof Error ? e.message : String(e)}`;
  }
  updateSignState();
}

async function sign() {
  if (!signer || !current) return;
  const screen = $("device-screen");
  const note = $("sign-note");
  try {
    screen.hidden = false;
    screen.textContent = "";
    screen.append(el("strong", null, signer.kind === "simulated" ? "Simüle cihaz ekranı" : "Cihazınızın ekranını kontrol edin"), el("p", null, "İmzalanacak işlem karması:"), el("code", null, currentHash));
    if (signer.kind === "ledger") screen.append(el("p", "muted", "Cihaz bir karma gösteriyorsa yukarıdaki kutuyla karşılaştırın ve yalnızca eşleşirse cihazda onaylayın."));
    note.textContent = signer.kind === "ledger" ? "Cihazda onay bekleniyor…" : "İmzalanıyor…";
    const r = await signIfSafe(signer, current.xdr, current.result, { acceptRisk: $("accept-risk").checked });
    if (r.txHash !== currentHash) throw new Error("İmzalanan işlemin karması analiz edilenden farklı: işlem reddedildi.");
    $("signed").value = r.signedXdr;
    $("signed").hidden = false;
    $("signed-label").hidden = false;
    note.className = "ok-text";
    note.textContent = `✅ İmzalandı (${short(r.address)}). İmza çevrimdışı üretildi, gönderilmedi. `;
    if (r.warnings.length) { note.className = "error-text"; note.textContent += " ⚠️ " + r.warnings.join(" ⚠️ "); }
  } catch (e) {
    note.className = "error-text";
    note.textContent = `İmza başarısız: ${e instanceof Error ? e.message : String(e)}`;
  }
}

$("connect").addEventListener("click", connect);
$("sign").addEventListener("click", sign);
$("accept-risk").addEventListener("change", updateSignState);
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", () => { signer = null; $("device-info").className = "muted"; $("device-info").textContent = "Henüz bağlı değil."; updateSignState(); }));
