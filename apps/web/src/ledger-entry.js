// Gerçek Ledger bağlantısı (WebHID). esbuild ile paketlenir (dist/ledger.js); Buffer, buffer-shim ile gelir.
import TransportWebHID from "@ledgerhq/hw-transport-webhid";
import Str from "@ledgerhq/hw-app-str";

export const webHidSupported = () => typeof navigator !== "undefined" && "hid" in navigator;

/** Kullanıcı hareketi (tıklama) içinden çağrılmalı: tarayıcı cihaz seçim penceresini açar. */
export async function connectLedgerStr() {
  const transport = await TransportWebHID.create();
  const str = new Str(transport);
  return { str, close: () => transport.close() };
}
