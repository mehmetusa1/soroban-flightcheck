# Changelog

Demo / testnet only.

## 0.2.0

- **New:** pre-sign note when a transaction restores an archived ledger entry, with the entry and the declared resource fee (core, CLI, web; Attack Lab example 4). It does not change the verdict.
- Protocol 27 authorization types (`ADDRESS_V2`, `ADDRESS_WITH_DELEGATES`) are decoded; tested on synthetic transactions only. Decoding uses `@stellar/stellar-sdk` 16.4.1.
- Unrecognized credential types are reported for review instead of being labelled as the source account.
- Testnet cross-check detects archived entries that are restored automatically.
- Scenario mode: struct, map and enum arguments, and side contracts.
- English and Turkish web page, CLI output and PR comment.
- Fixed: a hidden "signed transaction" label was visible on the web page; the page header said nothing is signed although it can sign offline.
- Unit tests now run on every push and pull request.
