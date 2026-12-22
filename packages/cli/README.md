# soroban-flightcheck

Cost and risk checker for Soroban, as a command-line tool. **Demo / testnet only.** Mainnet is refused.
Soroban için maliyet ve risk kontrolü komut satırı aracı. **Demo / yalnızca testnet.** Ana ağ reddedilir.

```
flightcheck decode --xdr <base64|@file> --network testnet [--simulation sim.json] [--intent intent.json] [--decimals C...=7] [--receipt out.html]
flightcheck snapshot --bench bench.json
flightcheck diff --base base.snapshot.json --head head.bench.json
```

**Language / Dil:** output is English by default. Add `--lang tr` (or set `FLIGHTCHECK_LANG=tr`) for Turkish.
Çıktı varsayılan olarak İngilizcedir; Türkçe için `--lang tr` ekleyin (ya da `FLIGHTCHECK_LANG=tr`).

Full docs, the GitHub Action and the measuring tool / Tam belge, GitHub Action ve ölçüm aracı: https://github.com/mehmetusa1/soroban-flightcheck
