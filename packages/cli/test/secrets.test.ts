import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: düz JS betik
import { scanText } from "../../../scripts/check-secrets.mjs";

test("gizli anahtar tarayıcısı: Stellar S… anahtarını, PEM'i yakalar; genel adresi yakalamaz", () => {
  const fakeSecret = "S" + "A".repeat(55);
  assert.deepEqual(scanText(`key=${fakeSecret}`), ["Stellar gizli anahtarı (S…)"]);
  assert.deepEqual(scanText("-----BEGIN " + "PRIVATE KEY-----\nabc"), ["PEM özel anahtar"]);
  assert.deepEqual(scanText("G" + "A".repeat(55)), []);
  assert.deepEqual(scanText("normal metin"), []);
});
