<p align="center"><img src="assets/logo/flightcheck-logo.png" alt="Soroban FlightCheck" width="520"></p>

# Soroban FlightCheck

🌐 [Türkçe](README.tr.md) · **English**

> **DEMO / TESTNET ONLY.** This project is a demo. It is not meant for mainnet; every measurement, contract and transaction lives on **Stellar Testnet or a local (Quickstart) network**. No real funds or real keys are used.

A two-part security tool for Soroban:

1. **Developer CI tool:** cost measurement on the compiled WASM, a snapshot + diff table on every PR, a threshold check, and a TTL time-travel test.
2. **Pre-signing Clear-Signing Firewall:** decodes the Soroban XDR / authorization tree, verifies the Ledger hash, and ships an Attack Lab.

**Live demo (in your browser, nothing to install; the page has a TR/EN switch):** https://sorobanflightcheck.vercel.app/ (mirror: https://mehmetusa1.github.io/soroban-flightcheck/). The page has network access blocked, so whatever you paste never leaves it, and nothing is sent to any network.

![FlightCheck demo: the hidden-drainer transaction gets a DO NOT SIGN verdict, the clean one passes](docs/demo/flightcheck-demo.gif)

*Above: the "Hidden drainer" example gets a **DO NOT SIGN** verdict because of an unlimited token spending allowance (`approve`), while a clean `deposit` transaction passes. Demo narration script: [docs/demo/DEMO.md](docs/demo/DEMO.md) (Turkish: [DEMO.tr.md](docs/demo/DEMO.tr.md)).*

## What you should know (honest status)

- **Not tested with a real Ledger device.** The signing flow was verified with a simulated device and tests. The WebHID code is written, but there is no physical device.
- **Measurements come from the local Soroban host and the testnet RPC;** mainnet fees were not measured. Read fee figures from the RPC only.
- **Archived entries: checked on testnet by simulation only (2026-12-22, protocol 30).** The entry left without `extend_ttl` was archived after 7 days. We expected `restorePreamble`; the RPC instead marked the entry for automatic restoration inside the same transaction (`archived_soroban_entries`), and the balance was still readable. In the first measurement the simulated minimum resource fee of the same `deposit_legacy` call was 166,340 stroops, against 8,328 for an account whose entry is live (about 20x). **The figure is not stable:** later the same day it was 69,842,788 stroops (about 7 XLM, over 8,000x) while the live call still cost 8,328. Restoring pays rent, and testnet's rent price follows the size of the network state. No restoring transaction was sent.
- **Pre-sign warning for archived entries:** when a transaction declares that it restores an archived entry, FlightCheck shows an informational note with the entry and the total declared resource fee. It does not change the verdict. It reads only what the transaction itself declares, so a transaction that was not prepared by simulation shows no note.
- **Protocol 27 authorization types are decoded.** `ADDRESS_V2` is shown as a normal address authorization; for `ADDRESS_WITH_DELEGATES` the delegate tree is listed, and a repeated address or a tree deeper than 3 levels (FlightCheck's own threshold, not a protocol limit) gives REVIEW. Both types were tried with real testnet transactions (protocol 30): FlightCheck's transaction hash matched the on-chain hash ([results](docs/examples/p27-testnet.json), [script](packages/cli/scripts/testnet-p27.mjs)). Only one level with a single delegate was tried on chain; nested and unusual trees are tested with synthetic transactions. Mainnet was not tried. Types the library does not know are still refused with a clear "do not sign" message. Decoding uses `@stellar/stellar-sdk` 16.4.1 (`/base`).
- The npm package is prepared but **not published**.
- **Language:** the web page, the CLI output and the PR comment from the GitHub Action are bilingual (English by default; `--lang tr` / the Action input `lang: tr` for Turkish). The longer documents under `docs/` (reports, research notes, the demo script) come in English and Turkish (`*.tr.md`); the example reports under `docs/examples/lab` have a Turkish copy as `*.report.tr.txt`.

## Impact table, intent check and receipt (roadmap leg 2)

`decode` and the web page now also answer: what leaves your account, what comes in, which permission you give away, which record changes.

```
flightcheck decode --xdr @tx.xdr --simulation sim.json --intent intent.json --receipt receipt.html
```

- **Two sources, never added together:** call arguments (SEP-41 function names) and the simulation's `stateChanges`. Without a simulation the summary says PARTIAL.
- **Amounts are raw units.** Give `--decimals CONTRACT=7` to format a token. Only classic balances from the simulation are shown with their fixed 7 decimals.
- **Intent check, offline:** `{"contract":"C…","fn":"swap","recipients":["G…"],"maxAmount":"100","token":"C…"}`. Any call, permission, recipient, token or total outside it is BLOCK. Without `token`, only the token of the intent's own contract may leave. A broken or unknown intent is an error, never a pass.
- **Receipt:** one HTML file, no script, no external resource, same input gives the same file.
- **Limits:** rule based; does not audit contract code. A contract's own records (for example a "Balance" entry) are shown as records, not as tokens received. The simulation file is yours and is not verified to belong to the transaction. A token function with a different name or argument order is not recognized as a movement. Every signer in the authorization entries counts as "your account" (each row names it).

## Status

| Step | Content | Status |
| :--- | :--- | :--- |
| 1 | Monorepo skeleton, MIT license | ✅ |
| 2 | `contracts/demo-lab` contract (4 tests, 2.9 KB WASM) | ✅ |
| 3 | `crates/flightcheck-bench` (WASM measurement, `docs/examples/bench-demo-lab.json`) | ✅ |
| 4 | TTL time-travel test (`flightcheck-bench ttl`, `docs/examples/ttl-time-travel-demo-lab.json`) | ✅ |
| 5a | snapshot / diff / threshold CLI (`packages/cli`, `docs/examples/pr-diff-example.md`) | ✅ |
| 5b | GitHub Action + PR comment (`action.yml`): **run on a real PR on GitHub** (private test repo): the table comment was posted, `deposit` rose +55.1% and crossed the threshold so the check failed, and re-running did not duplicate the comment | ✅ |
| 5c | Testnet RPC cross-check (`docs/examples/testnet-crosscheck.json`): TTL and CPU verified; the archived entry is restored automatically, with no `restorePreamble` (simulation, 2026-12-22) | ✅ |
| 6a | `@flightcheck/core`: XDR + authorization-tree decoder, risk engine, `flightcheck decode` (9 tests; tried only with synthetic sample transactions) | ✅ |
| 6b | Verified with real testnet simulation + Attack Lab contracts (`contracts/attack-lab`, `docs/examples/lab`, 12 core tests) | ✅ |
| 6c | Web UI (`apps/web`: build with `node build.mjs`, serve with `node serve.mjs`; tried in a real browser, network blocked by CSP, device-hash comparison field, TR/EN language switch) | ✅ |
| 6d | Ledger signing flow: the device-less (simulated device) mode is verified in the browser and by tests; the real Ledger (WebHID) code is written and the bundle loads in the browser, but it was **not tried with a physical device** | 🟡 |
| 5d | Generic scenario mode (measure any WASM from a JSON file) + the Action builds its measuring tool from its own folder | ✅ tried locally and on GitHub |
| 5e | Struct / map / enum arguments and side contracts in the scenario mode (`scenarios/arg-lab.json`, `contracts/arg-lab`, 4 new tests) | ✅ tested with a test contract and on the official `liquidity_pool` example (local measurement; not compared with RPC); existing measurements unchanged byte for byte |
| 8 | Real-project report: the official `stellar/soroban-examples` token was measured, deployed to testnet and compared via RPC (`docs/examples/real-project-report.md`) | ✅ two contracts (`token`, `liquidity_pool`); inferences are marked in the report |
| 9 | Pre-sign warning when a transaction restores an archived entry (core, CLI, web; Attack Lab example 4) | ✅ tested with synthetic transactions and one real testnet simulation |

## Layout

```text
LICENSE  README.md  README.tr.md  Cargo.toml  package.json  flightcheck.toml  vercel.json
crates/      Rust: flightcheck-bench
contracts/   Soroban: demo-lab, attack-lab, arg-lab (test contract)
labs/        Soroban: pq (post-quantum contract accounts)
packages/    TypeScript: core, cli
apps/        web (static page, no framework)
docs/examples/   real PR diff outputs and measurements
.github/workflows/
```

## Deploying the web page

The page is plain static files (`node apps/web/build.mjs` → `apps/web/dist`), so any static host works:

- **GitHub Pages:** already set up (`.github/workflows/pages.yml`); every push to `main` redeploys.
- **Vercel:** `vercel.json` holds the settings (Application Preset: **Other**).

## License

MIT, see [LICENSE](LICENSE).

## Ledger notes (6d)

- Ledger's Stellar app cannot parse Soroban transactions on screen; the official Stellar CLI also **signs the transaction hash** for these. FlightCheck does the same (`signHash`), so **"hash signing" must be enabled** on the device. If it is off, a clear error is shown before any signature is requested.
- The device only shows the hash: the user compares it with the one FlightCheck shows. That is why the analysis and the device screen are tied together.
- The signature is produced offline and never sent to any network. If the transaction's source account is not the signing key, or the authorization entries belong to another address, the UI shows a warning (the signature would be invalid on the network).
- Not tried with a real device (the developer has no physical Ledger); device behavior was tested with a fake `Str` object.

## Post-quantum readiness (7)

Research note: [`docs/research/post-quantum.md`](docs/research/post-quantum.md). Scope: **authorization of a contract account** (CAP-0087, ML-DSA). The transaction envelope stays Ed25519; there is no claim of a "post-quantum Stellar transaction".

| Step | Status |
|---|---|
| 7a `labs/pq`: ML-DSA-65 and Ed25519 contract accounts (soroban-sdk 30), tests | ✅ verified locally with the mainnet host function |
| 7b Real WASM cost measurement (`docs/examples/pq-account-cost.json`) | ✅ local: ML-DSA-65 ≈ 2.84M instructions, Ed25519 ≈ 1.04M (×2.7), 0.71% of the transaction limit |
| 7c Analyzer: `--pq true` / UI checkbox, informational notes only | ✅ 4 new tests |
| 7d Testnet: two contract accounts deployed; `verify` simulation (`pq-testnet-fee.json`) and **a native transfer signed through the real `__check_auth`, SUCCESS on-chain** (`pq-testnet-auth.json`, raw transactions `pq-signed-*.xdr`) | ✅ a corrupted signature was rejected with `Auth, InvalidAction` |

**Transactions actually submitted (testnet, 1 XLM transfer; fees are the `fee_charged` actually billed):**

| Account | Transaction size | Fee (stroops) | Hash |
|---|---|---|---|
| Ed25519 contract account | 976 bytes | 9,792 | `7af6cc67…ff90` |
| ML-DSA-65 contract account | 4,224 bytes (×4.3) | 17,486 (**×1.79**) | `08c3f226…3c39` |

The fee increase comes less from CPU than from the signature inflating the transaction (in the `verify` simulation CPU ×2.8, transaction size ×13.9, `minResourceFee` ×2.15). Cost depends on the network's current parameters and may differ on mainnet. With `--pq true`, the FlightCheck analyzer reports the real PQ transaction as `ML-DSA-65 signature (by length)` and the Ed25519 account as `not quantum-resistant`; the verdict is OK for both.

Notes: host-function cost calibration is not final yet (CAP-0087), and the RPC value comes out roughly 130–150 thousand instructions above the local one. The Rust `ml-dsa` library has not been independently audited; testnet/demo only. The fee (which comes from the signature size) is reported from the RPC simulation only; no local estimate is shown.

### How trustworthy are the PQ claims? (7e)

| Weak point | What we did | Evidence |
|---|---|---|
| The `ml-dsa` library is unaudited | **Cross-verification with an independent implementation:** a RustCrypto signature was verified with OpenSSL 3.5; an OpenSSL signature was accepted by the Soroban host function; corrupted signatures and wrong contexts were rejected in both directions | `labs/pq/scripts/crosscheck-openssl.mjs`, `docs/examples/pq-openssl-crosscheck.json` (6/6) |
| The fee figure depends on the network | **Fee model:** using the network's parameters (3 per instruction, 203 per KB bandwidth tier, 2029 per KB history, in stroops), the fee difference between the two transactions was computed: predicted 7,694, actual 7,694 stroops (**error 0**). 92% of the difference comes from size. If the parameters change, the model is re-run | `labs/pq/scripts/explain-fee.mjs`, `docs/examples/pq-fee-model.json` |
| Fixed-seed test keys | A scanner checks that no secret key remains in the repo (Stellar `S…`, PEM, seed phrases): 0 findings across 120 files. The accounts deployed to testnet only hold testnet XLM | `npm run check:secrets` |
| Narrow claim | The analyzer note and the docs state plainly that the envelope stays Ed25519 (protected by a test) | `packages/core/test/core.test.ts` |

Limits: the OpenSSL cross-check **does not replace an audit**; it only shows that RustCrypto produces standard-conformant output and interoperates with OpenSSL. Because the Soroban host uses the same RustCrypto library, host verification alone is not independent evidence; the independence comes from OpenSSL.

### GitHub Action: lessons from the first real run (5b)

- **A real bug was found and fixed:** the CLI depends on `@flightcheck/core`; dependencies were not installed in CI, so the first run failed. It went unnoticed locally because `node_modules` was already there. The Action now installs only the two packages it needs with `npm ci --ignore-scripts`. If the report file cannot be produced, the job fails with the real status (`status=error`).
- **The base branch is measured in the same environment (`baseline: build`, the default):** in the first attempt the baseline was built on Windows and the PR on Linux; the WASM sizes differed (2,963 vs 2,920 bytes) and even untouched functions looked +2.4–2.7% more expensive. The Action now builds and measures the base branch on the same CI machine; the committed snapshot is only a fallback when the base cannot be measured. The comment says which was used.
- **Why untouched functions still get more expensive (it is not noise):** even in the same environment, all 5 untouched functions rose by **exactly +13,153 instructions**. When the WASM module grows by 67 bytes, the module-load cost is added to every call. The report now separates this shared part (`at least +N instructions`) from the function-specific increase: in the example, `deposit` has a genuine increase of +191,566 instructions. The threshold decision still uses the total percentage; the split is informational.
- **Comment updating:** re-running on the same PR did not duplicate the comment (1 comment).
- Scope: at that point the Action was specific to the `demo-lab` contract (fixed bench scenarios); generic contracts needed generalized scenarios, which is what the next section covers.

## Using it on your own contract (generic scenario mode)

The Action builds its measuring tool from its own folder; your repository does not need the `flightcheck-bench` crate. A JSON file says what to measure:

```json
{
  "scenarios": [
    { "function": "deposit",
      "setup": [ { "fn": "init", "args": [ { "address": "admin" } ] } ],
      "call":  { "fn": "deposit", "args": [ { "address": "user" }, { "i128": "100" } ] } }
  ]
}
```

- `setup` calls are not measured; **the `call` (the last call) is measured**. If a call fails, the tool prints the reason and stops.
- Arguments are single-key objects: `address` (same name = same address), `self` (the contract's own address), `i128 u128 i64 u64 i32 u32` (number or string), `bool`, `symbol`, `string`, `bytes` (hex), `vec` (nestable), `void`. For any other type the tool says "unknown argument type".
- An optional `"constructor": [ ... ]` supplies the `__constructor` arguments.
- Complex types (`#[contracttype]`): `{"struct": {"field": <arg>}}`, `{"map": [[<key>, <value>]]}`, `{"enum": {"variant": "Add", "values": [<arg>]}}`.
- If the measured contract calls another contract, list that contract in `"contracts": [{"name": "pool", "wasm": "path/pool.wasm"}]` (paths are relative to the repository root; absolute paths and `..` are rejected), refer to it with `{"contract": "pool"}` and run setup steps on it with `"on": "pool"`. In the Action, the base branch and the PR are each measured with their own build of the side contract.
- Example: `scenarios/arg-lab.json` with the test contract `contracts/arg-lab` (struct, map, enum and a side contract); result in `docs/examples/bench-arg-lab.json`.
- Validation: the results of the 6 scenarios measured with `scenarios/demo-lab.json` are **identical** to the tool's built-in scenarios (instructions, memory, writes).

```yaml
- uses: mehmetusa1/soroban-flightcheck@main   # pin to a commit SHA once released
  with:
    wasm: target/wasm32v1-none/release/my_contract.wasm
    scenarios: scenarios/my-contract.json
    lang: en   # language of the PR comment: en (default) or tr
```

Limits: measurements run on the local Soroban host (soroban-sdk 30); that host rejects contracts that need a newer protocol (the SDK 29 host rejected a contract built with SDK 30 for exactly this reason). Struct/map/enum arguments and side contracts are supported (tested with the small test contract above and on the official `liquidity_pool` example, see the report); other argument types, for example `i256`, are still missing. The native comparison exists only in the built-in demo-lab mode.
