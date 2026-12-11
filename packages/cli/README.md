# soroban-flightcheck

Soroban için maliyet ve risk kontrolü komut satırı aracı. **Demo / yalnızca testnet.** Ana ağ (mainnet) reddedilir.

```
npx soroban-flightcheck decode --xdr <base64|@dosya> --network testnet
flightcheck snapshot --bench bench.json
flightcheck diff --base base.snapshot.json --head head.bench.json
```

Tam belge, GitHub Action ve ölçüm aracı: https://github.com/mehmetusa1/soroban-flightcheck
