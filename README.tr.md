<p align="center"><img src="assets/logo/flightcheck-logo.png" alt="Soroban FlightCheck" width="520"></p>

# Soroban FlightCheck

🌐 **Türkçe** · [English](README.md)

> **DEMO / TESTNET ONLY.** Bu proje bir demodur. Mainnet'e çıkarılmaz; tüm ölçümler, kontratlar ve işlemler **Stellar Testnet veya yerel (Quickstart) ağ** üzerindedir. Gerçek fon, gerçek anahtar kullanılmaz.

Soroban için iki parçalı güvenlik aracı:

1. **Geliştirici CI aracı:** derlenmiş WASM üzerinden maliyet ölçümü, PR'da snapshot + diff tablosu, eşik kontrolü, TTL zaman atlama testi.
2. **İmza öncesi Clear-Signing Firewall:** Soroban XDR / auth ağacı çözümü, Ledger hash doğrulaması, Attack Lab.

**Canlı demo (tarayıcıda, kurulum yok; sayfada TR/EN düğmesi var):** https://sorobanflightcheck.vercel.app/ (yedek adres: https://mehmetusa1.github.io/soroban-flightcheck/) — sayfanın ağ erişimi kapalıdır, yapıştırdığınız veri sayfadan çıkmaz, hiçbir şey ağa gönderilmez.

![FlightCheck demo: gizli drainer işlemi İMZALAMA kararı alır, temiz işlem geçer](docs/demo/flightcheck-demo.gif)

*Yukarıda: "Gizli drainer" örneği sınırsız token harcama yetkisi (approve) yüzünden **İMZALAMA** kararı alır; temiz bir `deposit` işlemi geçer. Demo konuşma metni: [docs/demo/DEMO.tr.md](docs/demo/DEMO.tr.md) (İngilizce: [DEMO.md](docs/demo/DEMO.md)).*

## Bilmeniz gerekenler (dürüst durum)

- **Gerçek Ledger cihazıyla denenmedi.** İmza akışı simüle cihazla ve testlerle doğrulandı; WebHID kodu yazıldı ama fiziksel cihaz yok.
- **Ölçümler yerel Soroban host'u ve testnet RPC'dir;** ana ağ ücretleri ölçülmedi. Ücret rakamı yalnızca RPC'den okunmalıdır.
- **Arşivlenmiş kayıt testnet'te yalnızca simülasyonla denendi (2026-12-22, protokol 30).** `extend_ttl` çağrılmayan kayıt 7 gün sonra arşivlendi. `restorePreamble` bekliyorduk; RPC bunun yerine kaydı aynı işlem içinde otomatik geri yüklenecek diye işaretledi (`archived_soroban_entries`) ve bakiye hâlâ okunabiliyordu. İlk ölçümde aynı `deposit_legacy` çağrısının simülasyondaki en düşük kaynak ücreti 166.340 stroop, kaydı canlı olan hesapta ise 8.328 stroop çıktı (yaklaşık 20 kat). **Rakam sabit değil:** aynı gün daha sonra 69.842.788 stroop çıktı (yaklaşık 7 XLM, 8.000 kattan fazla), canlı çağrı ise yine 8.328 stroop idi. Geri yükleme kira öder ve testnet'in kira fiyatı ağ durumunun büyüklüğüne bağlıdır. Geri yükleyen gerçek bir işlem gönderilmedi.
- **İmza öncesi arşiv uyarısı:** işlem arşivlenmiş bir kaydı geri yükleyeceğini beyan ediyorsa FlightCheck kaydı ve işlemin beyan ettiği toplam kaynak ücretini bilgi notu olarak gösterir. Kararı değiştirmez. Yalnızca işlemin kendi beyanını okur; simülasyonla hazırlanmamış bir işlemde not çıkmaz.
- **Protokol 27 yetki türleri çözülür.** `ADDRESS_V2` normal adres yetkisi olarak gösterilir; `ADDRESS_WITH_DELEGATES` için delege ağacı listelenir, tekrar eden adres ya da 3 seviyeden derin ağaç REVIEW verir (bu eşik FlightCheck'in kendi eşiğidir, protokol sınırı değil). İki tür de gerçek testnet işlemleriyle (protokol 30) denendi: FlightCheck'in işlem karması zincirdeki karmayla aynı çıktı ([sonuçlar](docs/examples/p27-testnet.json), [betik](packages/cli/scripts/testnet-p27.mjs)). Zincirde yalnız tek seviye ve tek delege denendi; iç içe ve olağandışı ağaçlar sentetik işlemlerle test edildi. Ana ağda denenmedi. Kütüphanenin tanımadığı türler yine açık bir "imzalama" iletisiyle reddedilir. Çözümleme `@stellar/stellar-sdk` 16.4.1 (`/base`) ile yapılır.
- npm paketi hazırlandı ama **yayınlanmadı**.
- **Dil:** web sayfası, CLI çıktısı ve GitHub Action PR yorumu iki dillidir (varsayılan İngilizce; Türkçe için `--lang tr` / Action girdisi `lang: tr`). `docs/` altındaki uzun belgeler hem İngilizce hem Türkçe sunulur (Türkçeler `*.tr.md`); `docs/examples/lab` altındaki örnek raporların Türkçesi `*.report.tr.txt` dosyalarıdır.

## Etki tablosu, niyet kontrolü ve fiş (yol haritası, 2. ayak)

`decode` ve web sayfası artık şunları da söyler: hesabından ne çıkıyor, ne giriyor, hangi yetkiyi veriyorsun, hangi kayıt değişiyor.

```
flightcheck decode --xdr @tx.xdr --simulation sim.json --intent intent.json --receipt fis.html --lang tr
```

- **İki kaynak, hiçbir zaman toplanmaz:** çağrı argümanları (SEP-41 fonksiyon adları) ve simülasyonun `stateChanges` alanı. Simülasyon yoksa özet KISMİ olarak etiketlenir.
- **Tutarlar ham birimdir.** Bir tokenı biçimlemek için `--decimals KONTRAT=7` verin. Yalnızca simülasyondaki klasik bakiyeler sabit 7 ondalıkla gösterilir.
- **Çevrimdışı niyet kontrolü:** `{"contract":"C…","fn":"swap","recipients":["G…"],"maxAmount":"100","token":"C…"}`. Bunun dışındaki her çağrı, yetki, alıcı, token ya da toplam BLOCK verir. `token` yazılmazsa yalnızca niyetteki kontratın kendi tokenı çıkabilir. Bozuk ya da tanınmayan niyet hata verir, asla "geçti" sayılmaz.
- **Fiş:** tek HTML dosyası; betik ve dış kaynak yok; aynı girdi aynı dosyayı verir.
- **Sınırlar:** kural tabanlıdır, kontrat kodunu denetlemez. Kontratın kendi kayıtları (örneğin "Balance") token girişi değil, kayıt olarak gösterilir. Simülasyon dosyası sizindir, bu işleme ait olduğu doğrulanmaz. Adı ya da argüman sırası farklı bir token fonksiyonu hareket olarak tanınmaz. Yetki girdilerindeki her imzacı "hesabınız" sayılır (her satır hangisi olduğunu yazar).

## Durum

| Adım | İçerik | Durum |
| :--- | :--- | :--- |
| 1 | Monorepo iskeleti, MIT lisansı | ✅ |
| 2 | `contracts/demo-lab` kontratı (4 test, WASM 2.9 KB) | ✅ |
| 3 | `crates/flightcheck-bench` (WASM ölçümü, `docs/examples/bench-demo-lab.json`) | ✅ |
| 4 | TTL zaman atlama testi (`flightcheck-bench ttl`, `docs/examples/ttl-time-travel-demo-lab.json`) | ✅ |
| 5a | snapshot / diff / eşik CLI (`packages/cli`, `docs/examples/pr-diff-example.tr.md`) | ✅ |
| 5b | GitHub Action + PR yorumu (`action.yml`): **GitHub'da gerçek PR üzerinde çalıştırıldı** (özel test deposu): tablo yorumu düştü, `deposit` +%55,1 ile eşiği aştı ve kontrol başarısız oldu, yeniden çalışınca yorum çoğalmadı | ✅ |
| 5c | Testnet RPC çapraz kontrol (`docs/examples/testnet-crosscheck.json`): TTL ve CPU doğrulandı; arşivlenmiş kayıt otomatik geri yükleniyor, `restorePreamble` dönmüyor (simülasyon, 2026-12-22) | ✅ |
| 6a | `@flightcheck/core`: XDR + yetki ağacı çözücü, risk motoru, `flightcheck decode` (9 test; yalnızca sentetik örnek işlemlerle denendi) | ✅ |
| 6b | Gerçek testnet simülasyonuyla doğrulama + Attack Lab kontratları (`contracts/attack-lab`, `docs/examples/lab`, 12 core testi) | ✅ |
| 6c | Web arayüzü (`apps/web`: derle `node build.mjs`, sun `node serve.mjs`; gerçek tarayıcıda denendi, ağ erişimi CSP ile kapalı, cihaz karması karşılaştırma alanı) | ✅ |
| 6d | Ledger imza akışı: cihazsız (simüle cihaz) mod tarayıcıda ve testlerle doğrulandı; gerçek Ledger (WebHID) kodu yazıldı, paket tarayıcıda yükleniyor ama **fiziksel cihazla denenmedi** | 🟡 |
| 5d | Genel senaryo modu (JSON ile herhangi bir WASM'ı ölç) + Action'ın ölçüm aracını kendi klasöründen derlemesi | ✅ yerelde ve GitHub'da denendi |
| 5e | Senaryo modunda struct / map / enum argümanları ve yan kontratlar (`scenarios/arg-lab.json`, `contracts/arg-lab`, 4 yeni test) | ✅ test kontratıyla ve resmi `liquidity_pool` örneğinde denendi (yerel ölçüm; RPC ile karşılaştırılmadı); mevcut ölçümler bayt bayt aynı |
| 8 | Gerçek proje raporu: resmi `stellar/soroban-examples` token'ı ölçüldü, testnet'e dağıtılıp RPC ile karşılaştırıldı (`docs/examples/real-project-report.tr.md`) | ✅ iki kontrat (`token`, `liquidity_pool`); çıkarımlar raporda işaretli |
| 9 | İşlem arşivlenmiş kayıt geri yüklüyorsa imza öncesi uyarı (core, CLI, web; 4. Attack Lab örneği) | ✅ sentetik işlemlerle ve bir gerçek testnet simülasyonuyla denendi |

## Yapı

```text
LICENSE  README.md  README.tr.md  Cargo.toml  package.json  flightcheck.toml  vercel.json
crates/      Rust: flightcheck-bench
contracts/   Soroban: demo-lab, attack-lab, arg-lab (test kontratı)
labs/        Soroban: pq (post-quantum kontrat hesapları)
packages/    TypeScript: core, cli
apps/        web (statik sayfa, çerçevesiz)
docs/examples/   gerçek PR diff çıktıları
.github/workflows/
```

## Web sayfasını yayınlama

Sayfa düz statik dosyalardır (`node apps/web/build.mjs` → `apps/web/dist`); her statik barındırıcıda çalışır:

- **GitHub Pages:** hazır (`.github/workflows/pages.yml`); `main`e her gönderimde yeniden yayınlanır.
- **Vercel:** ayarlar `vercel.json`da (Application Preset: **Other**).

## Lisans

MIT, bkz. [LICENSE](LICENSE).

## Ledger notları (6d)

- Soroban işlemlerini Ledger'ın Stellar uygulaması ekranda ayrıştıramaz; resmi Stellar CLI de bu işlemlerde **işlem karmasını imzalar**. FlightCheck de aynısını yapar (`signHash`), bu yüzden cihazda **"hash signing" ayarı açık** olmalıdır. Kapalıysa imza istenmeden anlaşılır bir hata verilir.
- Cihaz yalnızca karmayı gösterir: kullanıcı karmayı FlightCheck'in gösterdiğiyle karşılaştırır. Bu yüzden analiz ve cihaz ekranı birbirine bağlıdır.
- İmza çevrimdışı üretilir, hiçbir ağa gönderilmez. İşlemin kaynak hesabı imzalayan anahtar değilse ya da yetki girdileri başka adrese aitse arayüz uyarı gösterir (ağda geçersiz olur).
- Gerçek cihazla denenmedi (geliştiricide fiziksel Ledger yok); cihaz davranışı sahte `Str` nesnesiyle test edildi.

## Post-quantum hazırlık (7)

Araştırma notu: [`docs/research/post-quantum.tr.md`](docs/research/post-quantum.tr.md). Kapsam: **kontrat hesabının yetkilendirmesi** (CAP-0087, ML-DSA). İşlem zarfı Ed25519 kalır; "post-quantum Stellar işlemi" iddiası yoktur.

| Adım | Durum |
|---|---|
| 7a `labs/pq`: ML-DSA-65 ve Ed25519 kontrat hesabı (soroban-sdk 30), testler | ✅ ana ağ host fonksiyonuyla yerelde doğrulandı |
| 7b Gerçek WASM maliyet ölçümü (`docs/examples/pq-account-cost.json`) | ✅ yerel: ML-DSA-65 ≈ 2,84M talimat, Ed25519 ≈ 1,04M (×2,7), işlem sınırının %0,71'i |
| 7c Analizci: `--pq true` / arayüz kutusu, yalnızca bilgi notları | ✅ 4 yeni test |
| 7d Testnet: iki kontrat hesabı dağıtıldı; `verify` simülasyonu (`pq-testnet-fee.json`) ve **gerçek `__check_auth` ile imzalı native transfer, zincirde SUCCESS** (`pq-testnet-auth.json`, ham işlemler `pq-signed-*.xdr`) | ✅ bozuk imza `Auth, InvalidAction` ile reddedildi |

**Gerçek gönderilen işlemler (testnet, 1 XLM transfer; ücretler gerçekte tahsil edilen `fee_charged`):**

| Hesap | İşlem boyutu | Ücret (stroop) | Hash |
|---|---|---|---|
| Ed25519 kontrat hesabı | 976 bayt | 9.792 | `7af6cc67…ff90` |
| ML-DSA-65 kontrat hesabı | 4.224 bayt (×4,3) | 17.486 (**×1,79**) | `08c3f226…3c39` |

Ücret artışının nedeni CPU'dan çok imzanın işlemi şişirmesidir (`verify` simülasyonunda CPU ×2,8, işlem boyutu ×13,9, `minResourceFee` ×2,15). Maliyet ağın güncel parametrelerine bağlıdır; mainnet'te farklı olabilir. FlightCheck analizcisi (`--pq true`) gerçek PQ işlemini `ML-DSA-65 imzası (uzunluğa göre)` olarak, Ed25519 hesabı ise `kuantuma dayanıklı değil` olarak bildirir; karar iki işlemde de OK.

Notlar: host fonksiyon maliyet kalibrasyonu henüz kesin değil (CAP-0087), RPC değeri yerelden yaklaşık 130–150 bin talimat yüksek çıkar. Rust `ml-dsa` kütüphanesi bağımsız denetlenmemiştir; yalnızca testnet/demo. Ücret (imza boyutundan gelen) yalnızca RPC simülasyonundan raporlanır, yerel tahmin gösterilmez.

### PQ iddialarının güvenilirliği (7e)

| Zayıf nokta | Ne yaptık | Kanıt |
|---|---|---|
| `ml-dsa` kütüphanesi denetlenmemiş | **Bağımsız uygulamayla çapraz doğrulama:** RustCrypto imzası OpenSSL 3.5 ile doğrulandı; OpenSSL imzası Soroban host fonksiyonu tarafından kabul edildi; her iki yönde bozuk imza ve yanlış bağlam reddedildi | `labs/pq/scripts/crosscheck-openssl.mjs`, `docs/examples/pq-openssl-crosscheck.json` (6/6) |
| Ücret rakamı ağa bağlı | **Ücret modeli:** ağın parametreleriyle (talimat başına 3, KB başına 203 bant, KB başına 2029 tarihçe stroop) iki işlem arasındaki ücret farkı hesaplandı: tahmin 7.694, gerçek 7.694 stroop (**hata 0**). Farkın %92'si boyuttan geliyor. Parametreler değişirse model yeniden çalıştırılır | `labs/pq/scripts/explain-fee.mjs`, `docs/examples/pq-fee-model.json` |
| Sabit tohumlu test anahtarları | Depoda gizli anahtar kalmadığını denetleyen tarayıcı (Stellar `S…`, PEM, seed cümlesi): 120 dosyada 0 bulgu. Testnet'e dağıtılan hesaplar yalnızca testnet XLM tutar | `npm run check:secrets` |
| Dar iddia | Analizci notu ve belge, zarfın Ed25519 kaldığını açıkça söyler (testle korunur) | `packages/core/test/core.test.ts` |

Sınırlar: OpenSSL çapraz kontrolü bir **denetim yerine geçmez**; yalnızca RustCrypto'nun standarda uygun çıktı verdiğini ve OpenSSL ile birlikte çalıştığını gösterir. Soroban host'u da aynı RustCrypto kütüphanesini kullandığı için host doğrulaması tek başına bağımsız kanıt sayılmaz; bağımsızlık OpenSSL tarafından gelir.

### GitHub Action: ilk gerçek çalıştırmadan çıkan dersler (5b)

- **Gerçek hata bulundu ve düzeltildi:** CLI `@flightcheck/core`'a bağlı; CI'da bağımlılıklar kurulmadığı için ilk çalıştırma düştü. Yerelde `node_modules` hazır olduğu için fark edilmemişti. Artık Action `npm ci --ignore-scripts` ile yalnızca gereken iki paketi kurar. Rapor dosyası üretilemezse de iş, gerçek durumla (`status=error`) başarısız olur.
- **Taban dal aynı ortamda ölçülür (`baseline: build`, varsayılan):** İlk denemede baseline'ı Windows'ta, PR'ı Linux'ta derlemiştik; WASM boyutları farklı çıktı (2.963 ve 2.920 bayt) ve dokunulmayan fonksiyonlar bile +%2,4–2,7 pahalı göründü. Action artık taban dalı da aynı CI makinesinde derleyip ölçer; commit'li snapshot yalnızca taban ölçülemezse yedek olarak kullanılır. Yorumda bu belirtilir.
- **Dokunulmayan fonksiyonlar neden hâlâ pahalanıyor (gürültü değil):** Aynı ortamda bile dokunulmayan 5 fonksiyonun hepsi **tam olarak +13.153 komut** arttı. WASM modülü 67 bayt büyüyünce modül yükleme maliyeti her çağrıya binmektedir. Rapor artık bu ortak payı (`en az +N komut`) fonksiyona özgü artıştan ayırır: örnekte `deposit` için özgün artış +191.566 komut. Eşik kararı toplam yüzdeye göre kalır, ayrım yalnızca bilgidir.
- **Yorum güncelleme:** Aynı PR'da yeniden çalışınca yorum çoğalmadı (1 yorum).
- Kapsam: Action şu an `demo-lab` kontratına özeldir (bench senaryoları sabit); genel kontratlar için bench senaryolarının genelleştirilmesi gerekir.

## Kendi kontratınızda kullanım (genel senaryo modu)

Action, ölçüm aracını kendi klasöründen derler; deponuzda `flightcheck-bench` crate'i gerekmez. Neyin ölçüleceğini bir JSON dosyası söyler:

```json
{
  "scenarios": [
    { "function": "deposit",
      "setup": [ { "fn": "init", "args": [ { "address": "admin" } ] } ],
      "call":  { "fn": "deposit", "args": [ { "address": "user" }, { "i128": "100" } ] } }
  ]
}
```

- `setup` çağrıları ölçülmez; **`call` (son çağrı) ölçülür**. Çağrı başarısız olursa araç nedenini yazıp durur.
- Argümanlar tek anahtarlı nesnedir: `address` (aynı ad = aynı adres), `self` (kontratın kendi adresi), `i128 u128 i64 u64 i32 u32` (sayı ya da metin), `bool`, `symbol`, `string`, `bytes` (hex), `vec` (iç içe), `void`. Başka tür gerekirse araç "bilinmeyen argüman türü" der.
- İsteğe bağlı `"constructor": [ ... ]` kontratın `__constructor` argümanlarını verir.
- Karmaşık türler (`#[contracttype]`): `{"struct": {"alan": <arg>}}`, `{"map": [[<anahtar>, <değer>]]}`, `{"enum": {"variant": "Add", "values": [<arg>]}}`.
- Ölçülen kontrat başka bir kontratı çağırıyorsa onu `"contracts": [{"name": "pool", "wasm": "yol/pool.wasm"}]` ile tanımlayın (yollar depo köküne görelidir; mutlak yol ve `..` reddedilir), `{"contract": "pool"}` ile başvurun, hazırlık adımlarını `"on": "pool"` ile onun üzerinde çalıştırın. Action'da taban dal ve PR, yan kontratın kendi derlemeleriyle ayrı ayrı ölçülür.
- Örnek: `scenarios/arg-lab.json` ve test kontratı `contracts/arg-lab` (struct, map, enum ve yan kontrat); sonuç `docs/examples/bench-arg-lab.json`.
- Doğrulama: `scenarios/demo-lab.json` ile ölçülen 6 senaryonun sonuçları, aracın yerleşik senaryolarıyla **birebir aynıdır** (talimat, bellek, yazma).

```yaml
- uses: mehmetusa1/soroban-flightcheck@main   # yayınlanınca sabit bir SHA ile
  with:
    wasm: target/wasm32v1-none/release/my_contract.wasm
    scenarios: scenarios/my-contract.json
    lang: tr   # PR yorumunun dili: en (varsayılan) ya da tr
```

Sınırlar: ölçüm yerel Soroban host'unda (soroban-sdk 30) yapılır; bu sürümün host'u daha yeni bir protokol gerektiren kontratları reddeder (SDK 29 host'u SDK 30 ile derlenmiş kontratı bu yüzden reddetti). Struct/map/enum argümanları ve yan kontratlar desteklenir (yukarıdaki küçük test kontratıyla ve resmi `liquidity_pool` örneğinde denendi, rapora bakın); başka argüman türleri (örneğin `i256`) hâlâ yok. Native karşılaştırma yalnızca yerleşik demo-lab modunda vardır.
