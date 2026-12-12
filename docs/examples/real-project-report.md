🌐 [Türkçe](real-project-report.tr.md) · **English**

# Real project report: the official Soroban token example

**Source:** `stellar/soroban-examples` → `token` (Apache-2.0), commit `53536cf` (2026-12-08). The code was **not added** to this repository; it was cloned into a separate folder and built, and only the measurement results are here. Build: `stellar contract build` (soroban-sdk 30). WASM 6788 bytes.
**Method:** FlightCheck generic scenario mode (`scenarios/soroban-examples-token.json`), local Soroban host. Then the same contract was deployed to testnet (`CDI2KVPD…NDEP`, worthless testnet money) and compared with RPC simulation. DEMO / TESTNET.

## 1) Local measurement (compiled WASM)

| Function | CPU (instructions) | RAM (bytes) | Writes (entries / bytes) |
| :-- | --: | --: | :-- |
| `mint` | 478,992 | 1,226,404 | 2 / 216 |
| `transfer` | 548,333 | 1,230,587 | 3 / 360 |
| `approve` | 471,935 | 1,227,764 | 2 / 364 |
| `transfer_from` | 656,212 | 1,240,186 | 4 / 652 |
| `burn` | 483,085 | 1,225,821 | 2 / 216 |
| `balance` | 421,164 | 1,220,281 | 0 / 0 |

## 2) Comparison with testnet RPC

| Call | Local CPU | RPC CPU | Difference | RPC resource fee (stroops) |
| :-- | --: | --: | :-- | --: |
| `mint` | 478,992 | 645,678 | +166,686 (×1.348) | 8,682 |
| `transfer` | 548,333 | 731,981 | +183,648 (×1.335) | 197,747 |
| `approve` | 471,935 | 656,338 | +184,403 (×1.391) | 9,377 |
| `transfer_from` | 656,212 | 1,784,601 | +1,128,389 (×2.72) | 489,915 |
| `burn` | 483,085 | 628,603 | +145,518 (×1.301) | 8,677 |
| `balance` | 421,164 | 563,311 | +142,147 (×1.338) | 6,723 |
| `transfer_from_spender_is_source` | 656,212 | 907,217 | +251,005 (×1.383) | 199,849 |

## 3) Findings (the numbers were measured; the causes are inferences and are marked as such)

1. **The measurement environment had to know the current SDK.** The official example is built with SDK 30; the SDK 29 host rejected it with `contract protocol number is newer than host: 30`. The host was upgraded to SDK 30; the demo-lab numbers changed by at most 0.01%, so the earlier results stay valid.
2. **The local measurement is consistently lower than the network:** in the 5 calls that need no separate authorization entry (`mint`, `transfer`, `approve`, `burn`, `balance`) the difference is +142–184 thousand instructions (×1.30–1.39); in the `transfer_from` variant where the spender is the transaction source it is +251 thousand (×1.38). This is the same order as the +130–148 thousand measured on the demo contract: a constant network overhead. **Because the comparison (base ↔ PR) is done with the same method, this constant overhead does not affect the difference.**
3. **A separate authorization entry (source account ≠ authorizer) is expensive:** for the same `transfer_from` call, CPU dropped from 1,784,601 to 907,217 instructions when the spender is the transaction source (**−877,384**). The difference was measured; the cause is an inference: the local `mock_all_auths` measurement does not include processing a separate authorization entry (most likely including signature verification). If the spender's separate signature is required in real use, the CPU on the network will be this much higher than the local table. This breakdown (how much is the signature, how much is other work) was not done.
4. **Most of the fee seems to come from creating a new entry, not from CPU:** the `transfer` fee was **197,747** stroops when the recipient's balance entry did not exist, and **10,706** when it did (same call, same contract). The difference of about 187 thousand stroops went away once a new persistent entry existed for the recipient (this is an inference: the only change was minting 1 unit to the recipient; the fee items were not broken down). That is why a local fee estimate is not reported; the fee should be read only from RPC.

## 4) Second contract: `liquidity_pool` (uses side contracts)

**Source:** the same repository and commit (`53536cf`), `liquidity_pool`. It calls the token contract, so it could not be measured before the scenario mode learned side contracts. Scenario file: `scenarios/soroban-examples-liquidity-pool.json`: two instances of the token contract above are registered as side contracts and their addresses go to the pool's constructor; the setup mints tokens through them. Result file: `docs/examples/real-liquidity-pool-bench.json`. Build: rustc 1.100.1 (see section 5). WASM 8819 bytes. Local measurement only; this contract was **not** deployed to testnet or compared with RPC.

| Function | CPU (instructions) | RAM (bytes) | Writes (entries / bytes) |
| :-- | --: | --: | :-- |
| `deposit` (first deposit) | 2,490,678 | 2,779,762 | 7 / 1,184 |
| `deposit` (second deposit) | 2,554,288 | 2,779,344 | 7 / 1,184 |
| `swap` | 2,470,561 | 2,778,624 | 6 / 1,040 |
| `withdraw` | 2,535,912 | 2,783,783 | 7 / 1,184 |
| `balance_shares` | 320,559 | 1,211,397 | 0 / 0 |
| `get_rsrvs` | 339,415 | 1,211,757 | 0 / 0 |

Findings (numbers measured; the explanation is an inference from reading the source):
1. The three write operations cost about 2.5 million instructions, roughly 7–8× the read-only calls (0.32–0.34 million). In the source, each of them calls the token contract several times (`transfer` and `balance`), and that nested work is part of the measured cost. The cost was not broken down per nested call.
2. The second deposit costs 63,610 instructions (+2.6%) more than the first; the cause was not investigated.
3. Nothing had to be patched in the contract: a first run of the scenario worked, including the nested `require_auth` of the depositor inside the token calls (the bench allows non-root authorization when side contracts exist).

## 5) Toolchain note
The numbers in sections 1–3 were produced with rustc 1.96.0 (token WASM 6788 bytes). Rebuilding the same commit with rustc 1.100.1 gives a 6742-byte module and **every function exactly 4,809 instructions cheaper** (about 0.7–1.1%); the same constant shift appeared on the demo contract (2915 → 2872 bytes, −4,809 each). This is the shared module-load cost mentioned elsewhere in this project. Absolute numbers therefore depend on the compiler version; a base ↔ PR comparison made with the same toolchain is not affected.

## 6) Limits
- Two contracts were measured (`token`, `liquidity_pool`); both from the same official repository. The pool was measured locally only.
- Deployment to testnet and the calls were made with worthless testnet money; mainnet was not touched.
