<!-- flightcheck-diff -->
### ✈️ FlightCheck Cost Diff (base → head)

_Ölçüm: derlenmiş WASM, Soroban host (yerel). Demo / testnet only._

| Fonksiyon | CPU (komut) | RAM (bayt) | Yazma (entry / bayt) | Durum |
| :-- | :-- | :-- | :-- | :-- |
| `balance` | 312,803 → 325,776 (+4.1%) | 1,205,723 → 1,207,329 (+0.1%) | 0/0 → 0/0 | ✅ |
| `deposit` | 362,957 → 567,496 (+56.4%) | 1,211,176 → 1,216,734 (+0.5%) | 2/216 → 2/216 | ❌ eşik aşıldı |
| `deposit_legacy` | 341,710 → 354,683 (+3.8%) | 1,209,563 → 1,211,169 (+0.1%) | 2/216 → 2/216 | ✅ |
| `extend_ttl` | 327,765 → 340,738 (+4.0%) | 1,206,536 → 1,208,142 (+0.1%) | 0/0 → 0/0 | ✅ |
| `init` | 321,265 → 334,238 (+4.0%) | 1,206,601 → 1,208,207 (+0.1%) | 1/176 → 1/176 | ✅ |
| `withdraw` | 362,563 → 375,536 (+3.6%) | 1,210,306 → 1,211,912 (+0.1%) | 2/216 → 2/216 | ✅ |

WASM boyutu: 2,963 → 3,022 bayt (+59).
Eşikler: CPU +10%, RAM +15%.

**Sonuç: ❌ 1 fonksiyon eşiği aştı → CI başarısız.**
- `deposit`: CPU +56.4% (eşik +10%)
