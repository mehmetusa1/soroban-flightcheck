<!-- flightcheck-diff -->
### ✈️ FlightCheck Cost Diff (base → head)

_Ölçüm: derlenmiş WASM, Soroban host (yerel). Demo / testnet only._

| Fonksiyon | CPU (komut) | RAM (bayt) | Yazma (entry / bayt) | Durum |
| :-- | :-- | :-- | :-- | :-- |
| `balance` | 312,802 → 325,775 (+4.1%) | 1,205,721 → 1,207,327 (+0.1%) | 0/0 → 0/0 | ✅ |
| `deposit` | 362,940 → 567,479 (+56.4%) | 1,211,174 → 1,216,732 (+0.5%) | 2/216 → 2/216 | ❌ eşik aşıldı |
| `deposit_legacy` | 341,693 → 354,666 (+3.8%) | 1,209,561 → 1,211,167 (+0.1%) | 2/216 → 2/216 | ✅ |
| `extend_ttl` | 327,764 → 340,737 (+4.0%) | 1,206,534 → 1,208,140 (+0.1%) | 0/0 → 0/0 | ✅ |
| `init` | 321,232 → 334,205 (+4.0%) | 1,206,599 → 1,208,205 (+0.1%) | 1/176 → 1/176 | ✅ |
| `withdraw` | 362,546 → 375,519 (+3.6%) | 1,210,304 → 1,211,910 (+0.1%) | 2/216 → 2/216 | ✅ |

WASM boyutu: 2,915 → 2,974 bayt (+59).
Eşikler: CPU +10%, RAM +15%.

ℹ️ Ortak CPU artışı: her fonksiyonda en az +12,973 komut. WASM modülü 59 bayt büyüdüğü için modül yükleme maliyeti her çağrıya yansır. Bu paydan arındırılmış, fonksiyona özgü artış: `deposit` +191,566.

**Sonuç: ❌ 1 fonksiyon eşiği aştı → CI başarısız.**
- `deposit`: CPU +56.4% (eşik +10%)
