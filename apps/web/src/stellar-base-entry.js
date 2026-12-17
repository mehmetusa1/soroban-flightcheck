// Tarayıcı paketinin giriş noktası: yalnızca FlightCheck'in kullandığı Stellar işlevleri, ağ kodu olmayan "/base" alt yolundan.
// build.mjs bunu esbuild ile tek dosyaya (window.StellarBase) paketler.
export { Address, Keypair, StrKey, TransactionBuilder, hash, scValToNative, xdr } from "@stellar/stellar-sdk/base";
