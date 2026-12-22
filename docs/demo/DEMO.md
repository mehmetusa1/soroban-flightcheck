🌐 [Türkçe](DEMO.tr.md) · **English**

# Demo script (≈ 2 minutes)

Needed: a browser. Live page: https://sorobanflightcheck.vercel.app/ (mirror: https://mehmetusa1.github.io/soroban-flightcheck/, or locally with `node apps/web/build.mjs && node apps/web/serve.mjs`). The page has a TR/EN switch (top right); the narration below uses the English labels.
Everything is **testnet**; nothing is sent to any network and no data leaves the page.

| # | On screen | Say |
| :-- | :-- | :-- |
| 1 | Page opens (title, "TESTNET DEMO" label) | "A firewall that shows what a transaction really does before you sign it. Wallets often show only a hash, so the user does not know what they are approving." |
| 2 | Pick the **1 · Hidden drainer** example | "This transaction looks like an 'Airdrop Claim'." |
| 3 | Result: red **DO NOT SIGN** verdict, authorization tree | "FlightCheck opened the authorization tree: there is a hidden `approve` inside the transaction." |
| 4 | Findings: **CRITICAL – Unlimited token spending allowance** | "It grants unlimited spending rights to another address. The user would never see this anywhere." |
| 5 | Scroll down: signing panel with Ledger, the sign button is disabled | "The verdict is DO NOT SIGN, so the sign button is disabled. We can show the Ledger flow with the device-less (simulated) mode; it has not been tried with a real device yet." |
| 6 | **3 · Clean transaction (deposit)** | "On a clean transaction the same tool says 'No hidden risk found', but with the reminder to read the call yourself." |
| 7 | (Optional) PR #1 page: the CI comment | "The developer side: if a PR makes the contract slower, the Action leaves a table comment, and `deposit` crosses the threshold with +57%." |

## If asked
- **"Have you tried it with a real Ledger?"** No, there is no device. It was verified with the simulated device and tests.
- **"Mainnet?"** No; the tool refuses mainnet.
- **"Quantum?"** It is there as an information note (ML-DSA, CAP-0087); it does not affect the verdict.

## Impact table and intent check (Phase 1, not released yet)

Not on the live site until the branch is merged and pushed.

1. Web: run example **1 · Hidden drainer** and point at the **Impact table**: an UNLIMITED spending allowance, with its remaining lifetime.
2. Run **3 · Clean transaction**, paste `{"contract":"CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM","fn":"swap"}` into **Declared intent** and analyze: DO NOT SIGN, because the transaction is not what was declared.
3. Click **Download HTML receipt**.
