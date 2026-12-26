🌐 [Türkçe](post-quantum.tr.md) · **English**

# Post-quantum research note (2026-12-11)

Goal: to know the real state of Stellar/Soroban before adding post-quantum (PQ) support to FlightCheck.
Primary source: CAP-0087 (stellar-protocol, status: Implemented, protocol 30). The others are secondary; secondary sources are marked.

## Verified (from the CAP-0087 text)
- Protocol 30 has three host functions: `verify_sig_ml_dsa_44/65/87` (FIPS 204, external interface, `context` 0–255 bytes).
- Key/signature sizes: ML-DSA-44 1312/2420 B, -65 1952/3309 B, -87 2592/4627 B.
- If verification fails, it **does not return false, it traps**. Cost is measured with separate `ContractCostType` entries (key decoding + signature decoding + verification).
- Scope: **authorization of a contract account** (`__check_auth`). The transaction envelope is still signed with Ed25519.

## From secondary sources (not certain)
- Network: 3 November on testnet, 23 November 2026 on mainnet (OpenZeppelin issue #1014 and news sites; the official update says "mainnet in November").
- Host function cost (soroban-sdk 30 test budget, **calibration not final**): -44 ≈ 2.1M, -65 ≈ 3.2M, -87 ≈ 4.9M CPU instructions.
- Inside a contract (without a host function) ML-DSA-65 ≈ 77.5M, -44 ≈ 51M instructions (measurement by latticework-dev, protocol 27). About 13% of the per-ledger budget. This is why the host function was added.
- PQ signers for classic accounts and Ed25519 deprecation: see the 2026-12-26 update below.
- Falcon/FN-DSA: not on Stellar (there is an SCF #40 project). NIST FIPS 206 is still a draft. No Stellar support found for SLH-DSA/Winternitz.
- Ledger: ML-DSA only in the experimental SDK (June 2026); hardware accelerator and hardened version in 2027. Ledger recommends **hybrid** (classic + PQ) for chains. There is no PQ signature on Ledger for Stellar.
- Security: the Rust `ml-dsa` 0.1.1 library we use says "not independently audited"; there is no audited pure-Rust ML-DSA.
- Reference demos (check license/review before copying code): kalepail/pq-wallet-tour (ML-DSA-65 contract account, Apache-2.0), latticework-dev/soroban-ml-dsa.

## Conclusions for FlightCheck
1. Doable and meaningful: measuring the real cost of a contract account that verifies PQ signatures (FlightCheck's main job).
2. Reportable: an ML-DSA signature if the auth entry is on a contract address and the signature bytes are 2420/3309/4627 long; an information note "not quantum-resistant" only for Ed25519-only signers (not a BLOCK).
3. Claim boundary: not a "PQ Stellar transaction" but "PQ contract-account authorization". The envelope is Ed25519.
4. Unaudited library: the demo is testnet only; state this in the README.
5. To verify: whether soroban-sdk 30 now resolves (we had pinned to 29.0.1); the real cost of the host function on RPC.

## Update (2026-12-26)
From Stellar's [December 4 update](https://stellar.org/blog/foundation-news/stellars-quantum-preparedness-update) (primary):
- Stage 1 (ML-DSA for contract accounts, all three levels) is live on Mainnet.
- Stage 2 (PQ signers for classic accounts, same address and balance) is moved up to Q1 2027. Accounts will be able to require both ML-DSA and Ed25519 (hybrid). No CAP number is given.
- Stage 3: SDF says it would be prepared by Q2 2027 to deprecate Ed25519, timed to the threat and decided with the community.
- Hash-based SLH-DSA is mentioned as an option, without a date.

Lattice attack (30 November 2026):
- Anthropic published a theoretical quantum algorithm against some Module-LWE/Ring-LWE problems. Its [repository](https://github.com/anthropics/formal-math/tree/main/lattices) says it is not practical for the ML-KEM and ML-DSA parameter sets. An [independent group](https://cirg.org/statements/1/) agrees, expects the attack to improve, and says migration should continue. The anthropic.com page itself was not read.

Secondary sources only:
- NIST FIPS 206 (FN-DSA) still has no published draft.
- No new Ledger announcement was found; its hardware accelerator plan is 2027.

Closed items from "Conclusions": soroban-sdk 30 resolves, and the host function cost was measured on RPC (see the README).

Follow-up: when Stage 2 ships, revisit the "envelope is Ed25519" wording and the PQ readiness rule.
