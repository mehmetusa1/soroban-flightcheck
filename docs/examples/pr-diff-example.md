<!-- flightcheck-diff -->
### ✈️ FlightCheck Cost Diff (base → head)

_Measured on the compiled WASM with the local Soroban host. Demo / testnet only._

| Function | CPU (instructions) | RAM (bytes) | Writes (entries / bytes) | Status |
| :-- | :-- | :-- | :-- | :-- |
| `balance` | 312,802 → 325,775 (+4.1%) | 1,205,721 → 1,207,327 (+0.1%) | 0/0 → 0/0 | ✅ |
| `deposit` | 362,940 → 567,479 (+56.4%) | 1,211,174 → 1,216,732 (+0.5%) | 2/216 → 2/216 | ❌ threshold exceeded |
| `deposit_legacy` | 341,693 → 354,666 (+3.8%) | 1,209,561 → 1,211,167 (+0.1%) | 2/216 → 2/216 | ✅ |
| `extend_ttl` | 327,764 → 340,737 (+4.0%) | 1,206,534 → 1,208,140 (+0.1%) | 0/0 → 0/0 | ✅ |
| `init` | 321,232 → 334,205 (+4.0%) | 1,206,599 → 1,208,205 (+0.1%) | 1/176 → 1/176 | ✅ |
| `withdraw` | 362,546 → 375,519 (+3.6%) | 1,210,304 → 1,211,910 (+0.1%) | 2/216 → 2/216 | ✅ |

WASM size: 2,915 → 2,974 bytes (+59).
Thresholds: CPU +10%, RAM +15%.

ℹ️ Shared CPU increase: at least +12,973 instructions in every function. Because the WASM module grew by 59 bytes, the module-load cost is added to every call. Function-specific increase after removing this share: `deposit` +191,566.

**Result: ❌ 1 function(s) exceeded the threshold → CI failed.**
- `deposit`: CPU +56.4% (threshold +10%)
