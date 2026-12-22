🌐 **Türkçe** · [English](DEMO.md)

# Demo senaryosu (≈ 2 dakika)

Gerekli: tarayıcı. Canlı sayfa: https://mehmetusa1.github.io/soroban-flightcheck/ (veya yerelde `node apps/web/build.mjs && node apps/web/serve.mjs`).
Hepsi **testnet**; hiçbir şey ağa gönderilmez, hiçbir veri sayfadan çıkmaz.

| # | Ekranda | Söylenecek |
| :-- | :-- | :-- |
| 1 | Sayfa açılış (başlık, "TESTNET DEMO" etiketi) | "İmzalamadan önce bir işlemin gerçekte ne yaptığını gösteren bir güvenlik duvarı. Cüzdanlar çoğu zaman yalnızca bir karma (hash) gösterir; kullanıcı neyi onayladığını bilmez." |
| 2 | **1 · Gizli drainer** örneğini seç | "Bu işlem 'Airdrop Claim' gibi görünüyor." |
| 3 | Sonuç: kırmızı **İMZALAMA** kararı, yetki ağacı | "FlightCheck yetki ağacını açtı: işlemin içinde gizli bir `approve` var." |
| 4 | Bulgular: **KRİTİK – Sınırsız token harcama yetkisi** | "Başka bir adrese sınırsız harcama izni veriyor. Kullanıcı bunu hiçbir yerde görmezdi." |
| 5 | Aşağı kaydır: Ledger ile imza paneli, imza düğmesi kapalı | "Karar İMZALAMA olduğu için imza düğmesi kapalı. Cihazsız (simüle) mod ile Ledger akışını gösterebiliyoruz; gerçek cihazla henüz denenmedi." |
| 6 | **3 · Temiz işlem (deposit)** | "Aynı araç temiz bir işlemde 'Gizli risk bulunmadı' diyor, ama çağrıyı kendiniz okuyun uyarısıyla." |
| 7 | (İsteğe bağlı) PR #1 sayfası: CI yorumu | "Geliştirici tarafı: bir PR kontratı yavaşlatırsa Action tablo yorumu bırakır ve `deposit` +%57 ile eşiği aşar." |

## Soru gelirse
- **"Gerçek Ledger ile denediniz mi?"** Hayır, cihaz yok. Simüle cihaz ve testlerle doğrulandı.
- **"Mainnet?"** Hayır; araç mainnet'i reddeder.
- **"Kuantum?"** Bilgi notu olarak var (ML-DSA, CAP-0087); karara etki etmez.

## Etki tablosu ve niyet kontrolü (Faz 1, henüz yayınlanmadı)

Dal birleştirilip push edilmeden canlı sitede görünmez.

1. Web: **1 · Gizli drainer** örneğini çalıştırın, **Etki tablosu**nu gösterin: SINIRSIZ harcama yetkisi ve kalan süresi.
2. **3 · Temiz işlem** örneğini çalıştırın, **Beyan edilen niyet** alanına `{"contract":"CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM","fn":"swap"}` yapıştırıp analiz edin: İMZALAMA, çünkü işlem beyan edilen değil.
3. **HTML fişi indir** düğmesine basın.
