🌐 **Türkçe** · [English](real-project-report.md)

# Gerçek proje raporu: resmi Soroban token örneği

**Kaynak:** `stellar/soroban-examples` → `token` (Apache-2.0), commit `53536cf` (2026-12-08). Kod bu depoya **eklenmedi**; ayrı bir klasöre klonlanıp derlendi, yalnızca ölçüm sonuçları buradadır. Derleme: `stellar contract build` (soroban-sdk 30). WASM 6788 bayt.
**Yöntem:** FlightCheck genel senaryo modu (`scenarios/soroban-examples-token.json`), yerel Soroban host'u. Ardından aynı kontrat testnet'e dağıtılıp (`CDI2KVPD…NDEP`, değersiz testnet parası) RPC simülasyonuyla karşılaştırıldı. DEMO / TESTNET.

## 1) Yerel ölçüm (derlenmiş WASM)

| Fonksiyon | CPU (komut) | RAM (bayt) | Yazma (kayıt / bayt) |
| :-- | --: | --: | :-- |
| `mint` | 478,992 | 1,226,404 | 2 / 216 |
| `transfer` | 548,333 | 1,230,587 | 3 / 360 |
| `approve` | 471,935 | 1,227,764 | 2 / 364 |
| `transfer_from` | 656,212 | 1,240,186 | 4 / 652 |
| `burn` | 483,085 | 1,225,821 | 2 / 216 |
| `balance` | 421,164 | 1,220,281 | 0 / 0 |

## 2) Testnet RPC ile karşılaştırma

| Çağrı | Yerel CPU | RPC CPU | Fark | RPC kaynak ücreti (stroop) |
| :-- | --: | --: | :-- | --: |
| `mint` | 478,992 | 645,678 | +166,686 (×1.348) | 8,682 |
| `transfer` | 548,333 | 731,981 | +183,648 (×1.335) | 197,747 |
| `approve` | 471,935 | 656,338 | +184,403 (×1.391) | 9,377 |
| `transfer_from` | 656,212 | 1,784,601 | +1,128,389 (×2.72) | 489,915 |
| `burn` | 483,085 | 628,603 | +145,518 (×1.301) | 8,677 |
| `balance` | 421,164 | 563,311 | +142,147 (×1.338) | 6,723 |
| `transfer_from_spender_is_source` | 656,212 | 907,217 | +251,005 (×1.383) | 199,849 |

## 3) Bulgular (sayılar ölçüldü; nedenler çıkarımdır ve öyle işaretlendi)

1. **Ölçüm ortamı güncel SDK'yı bilmeliydi.** Resmi örnek SDK 30 ile derlenmiş; SDK 29 host'u `contract protocol number is newer than host: 30` diyerek reddetti. Host SDK 30'a yükseltildi; demo-lab sayıları en çok %0,01 değişti, önceki sonuçlar geçerli kaldı.
2. **Yerel ölçüm ağdan tutarlı biçimde düşük:** ayrı yetki girdisi gerektirmeyen 5 çağrıda (`mint`, `transfer`, `approve`, `burn`, `balance`) fark +142–184 bin komut (×1,30–1,39); spender'ın işlem kaynağı olduğu `transfer_from` varyantında +251 bin (×1,38). Demo kontratta ölçülen +130–148 bin ile aynı mertebe: sabit bir ağ iç yükü. **Karşılaştırma (taban ↔ PR) aynı yöntemle yapıldığı için bu sabit yük farkı etkilemez.**
3. **Ayrı yetki girdisi (kaynak hesap ≠ yetkili) pahalıdır:** `transfer_from` aynı çağrı, işlemin kaynağı spender olunca 1.784.601 → 907.217 komuta düştü (**−877.384**). Fark ölçüldü; nedeni çıkarım: yerel `mock_all_auths` ölçümü ayrı yetki girdisinin işlenmesini (büyük olasılıkla imza doğrulaması dahil) içermiyor. Gerçek kullanımda spender'ın ayrı imzası gerekiyorsa ağdaki CPU, yerel tablodan bu kadar yüksek çıkar. Bu ayrıştırma (ne kadarı imza, ne kadarı başka işlem) yapılmadı.
4. **Ücretin büyük kısmı CPU'dan değil, yeni kayıt oluşturmaktan gelmiş görünüyor:** `transfer` ücreti alıcının bakiye kaydı yokken **197.747**, kaydı varken **10.706** stroop (aynı çağrı, aynı kontrat). ~187 bin stroop'luk fark, alıcı için yeni kalıcı kayıt oluşmasıyla birlikte ortadan kalktı (bu bir çıkarımdır: tek değişen, alıcıya 1 birim mint edilmesiydi; ücret kalemleri ayrıştırılmadı). Yerel ücret tahmini bu yüzden raporlanmaz; ücret yalnızca RPC'den okunmalıdır.

## 4) Sınırlar
- Yalnızca tek kontrat ölçüldü. `liquidity_pool` gibi başka bir token kontratını çağıran kontratlar için senaryo modu bu rapor hazırlanırken yan kontrat kaydetmeyi desteklemiyordu. **Güncelleme:** yan kontratlar ve struct/map/enum argümanları artık destekleniyor (küçük bir test kontratıyla denendi), ama `liquidity_pool` ölçümü yapılmadı; bu yüzden raporda hâlâ yok.
- Testnet'e dağıtım ve çağrılar değersiz testnet parasıyla yapıldı; mainnete dokunulmadı.
