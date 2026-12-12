🌐 **Türkçe** · [English](post-quantum.md)

# Post-quantum araştırma notu (2026-12-11)

Amaç: FlightCheck'e post-quantum (PQ) desteği eklemeden önce Stellar/Soroban'ın gerçek durumunu bilmek.
Birincil kaynak: CAP-0087 (stellar-protocol, durum: Implemented, protokol 30). Diğerleri ikincil; ikincil olanlar işaretlendi.

## Doğrulanmış (CAP-0087 metninden)
- Protokol 30'da üç host fonksiyonu var: `verify_sig_ml_dsa_44/65/87` (FIPS 204, harici arayüz, `context` 0–255 bayt).
- Anahtar/imza boyutları: ML-DSA-44 1312/2420 B, -65 1952/3309 B, -87 2592/4627 B.
- Doğrulama başarısızsa **false dönmez, trap eder**. Maliyet ayrı `ContractCostType` girdileriyle ölçülür (anahtar açma + imza çözme + doğrulama).
- Kapsam: **kontrat hesabının yetkilendirmesi** (`__check_auth`). İşlem zarfı hâlâ Ed25519 ile imzalanır.

## İkincil kaynaklardan (kesin değil)
- Ağ: testnet'te 3 Kasım, mainnet'te 23 Kasım 2026 (OpenZeppelin issue #1014 ve haber siteleri; resmi güncelleme "Kasım'da mainnet" diyor).
- Host fonksiyon maliyeti (soroban-sdk 30 test bütçesi, **kalibrasyon kesinleşmemiş**): -44 ≈ 2,1M, -65 ≈ 3,2M, -87 ≈ 4,9M CPU talimatı.
- Kontrat içinde (host fonksiyonsuz) ML-DSA-65 ≈ 77,5M, -44 ≈ 51M talimat (latticework-dev ölçümü, protokol 27). Ledger başına bütçenin ~%13'ü. Host fonksiyonu bu yüzden eklendi.
- Klasik hesaplara PQ imzacı: Aşama 2, hedef 2027 (kaynaklar Q1 2027 diyor), Ed25519'un kaldırılması (Aşama 3) için tarih yok.
- Falcon/FN-DSA: Stellar'da yok (SCF #40 projesi var). NIST FIPS 206 hâlâ taslak. SLH-DSA/Winternitz için Stellar desteği bulunamadı.
- Ledger: ML-DSA yalnızca deneysel SDK'da (Haziran 2026), donanım hızlandırıcı ve sertleştirilmiş sürüm 2027. Ledger zincirlere **hibrit** (klasik + PQ) öneriyor. Stellar için Ledger'da PQ imzası yok.
- Güvenlik: kullanılan Rust `ml-dsa` 0.1.1 kütüphanesi "bağımsız denetlenmedi" diyor; denetlenmiş saf-Rust ML-DSA yok.
- Referans demolar (kod kopyalamadan önce lisans/inceleme): kalepail/pq-wallet-tour (ML-DSA-65 kontrat hesabı, Apache-2.0), latticework-dev/soroban-ml-dsa.

## FlightCheck için sonuçlar
1. Yapılabilir ve anlamlı: PQ doğrulayan kontrat hesabının gerçek maliyetini ölçmek (FlightCheck'in ana işi).
2. Bildirilebilir: yetki girdisi kontrat adresinde ve imza baytları 2420/3309/4627 uzunluğundaysa ML-DSA imzası; yalnızca Ed25519 imzacılar için "kuantuma dayanıklı değil" bilgi notu (BLOCK değil).
3. İddia sınırı: "PQ Stellar işlemi" değil, "PQ kontrat hesabı yetkilendirmesi". Zarf Ed25519.
4. Denetlenmemiş kütüphane: demo yalnızca testnet, README'de belirt.
5. Doğrulanacak: soroban-sdk 30 artık çözülüyor mu (29.0.1'e sabitlemiştik); host fonksiyon maliyetinin RPC'deki gerçek değeri.
