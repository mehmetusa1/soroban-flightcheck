// İmzalayıcılar: gerçek Ledger (hw-app-str) ve cihazsız "simüle cihaz" aynı arayüzü kullanır.
// DEMO / TESTNET ONLY. Hiçbir şey ağa gönderilmez; yalnızca çevrimdışı imza üretilir.
import { Address, Keypair, StrKey, TransactionBuilder, hash } from "@stellar/stellar-sdk/base";
import { passphraseFor } from "./index.ts";
import type { Analysis } from "./index.ts";

export const DEFAULT_PATH = "44'/148'/0'";

export interface SignResult {
  signedXdr: string;
  signatureHex: string;
  address: string;
  /** Cihaz ekranında (donanım cüzdanında) görülmesi gereken işlem karması. */
  txHash: string;
  /** İmzanın ağda işe yaramayabileceği durumlar (hata değil, uyarı). */
  warnings: string[];
}

export interface Signer {
  kind: "ledger" | "simulated";
  label: string;
  getAddress(): Promise<string>;
  sign(envelopeXdr: string, network?: string): Promise<SignResult>;
}

/** @ledgerhq/hw-app-str ile yapısal uyum (bağımlılığa doğrudan bağlanmamak için). */
export interface StrLike {
  getPublicKey(path: string, display?: boolean): Promise<{ rawPublicKey: Uint8Array }>;
  signTransaction(path: string, signatureBase: Uint8Array): Promise<{ signature: Uint8Array }>;
  /** Soroban işlemleri için: cihaz işlem KARMASINI imzalar ("hash signing" ayarı açık olmalı). */
  signHash?(path: string, hash: Uint8Array): Promise<{ signature: Uint8Array }>;
  getAppConfiguration?(): Promise<{ version: string; hashSigningEnabled?: boolean }>;
}

const toHex = (u: Uint8Array): string => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");

function parseSingle(envelopeXdr: string, network: string) {
  const tx = TransactionBuilder.fromXDR(envelopeXdr, passphraseFor(network));
  if ("innerTransaction" in tx) throw new Error("Fee-bump işlemleri bu demoda imzalanmaz.");
  return tx;
}

type SingleTx = ReturnType<typeof parseSingle>;
const SOROBAN_OPS = new Set(["invokeHostFunction", "extendFootprintTtl", "restoreFootprint"]);

function isSoroban(tx: SingleTx): boolean {
  return tx.operations.some((o) => SOROBAN_OPS.has(o.type));
}

/** İmzanın ağda geçerli/yeterli olup olmayacağına dair uyarılar. */
function warningsFor(tx: SingleTx, signerAddress: string): string[] {
  const out: string[] = [];
  if (tx.source !== signerAddress) {
    out.push("İşlemin kaynak hesabı imzalayan hesap değil: bu imza ağda GEÇERSİZ sayılır.");
  }
  for (const op of tx.operations) {
    type AddrCreds = { address(): Parameters<typeof Address.fromScAddress>[0] };
    type Cred = {
      switch(): { name: string };
      address(): AddrCreds;
      addressV2(): AddrCreds;
      addressWithDelegates(): { addressCredentials(): AddrCreds; delegates(): unknown[] };
    };
    const auths = (op as unknown as { auth?: { credentials(): Cred }[] }).auth ?? [];
    for (const a of auths) {
      const cred = a.credentials();
      const kind = cred.switch().name;
      // Protokol 27: ADDRESS_V2 ve ADDRESS_WITH_DELEGATES de bir adres yetkisidir (aynı denetim); delegeler ayrıca uyarılır.
      const addrCreds =
        kind === "sorobanCredentialsAddress" ? cred.address()
        : kind === "sorobanCredentialsAddressV2" ? cred.addressV2()
        : kind === "sorobanCredentialsAddressWithDelegates" ? cred.addressWithDelegates().addressCredentials()
        : undefined;
      if (addrCreds) {
        const who = Address.fromScAddress(addrCreds.address()).toString();
        if (who !== signerAddress) {
          out.push(`Yetki girdisi ${who.slice(0, 4)}…${who.slice(-4)} adresine ait; ayrı imza gerekir (bu demo yetki girdilerini imzalamaz).`);
        }
        if (kind === "sorobanCredentialsAddressWithDelegates") {
          out.push("Yetki girdisi delege imzalarına dayanıyor; kimin neyi imzaladığı ayrıca doğrulanmalı (bu demo delege imzalarını üretmez).");
        }
      } else if (kind !== "sorobanCredentialsSourceAccount") {
        out.push(`Yetki girdisinin kimlik türü (${kind}) tanınmıyor; kimin yetkilendirdiği doğrulanamadı.`);
      }
    }
  }
  return out;
}

export function createLedgerSigner(str: StrLike, path: string = DEFAULT_PATH): Signer {
  let cached: string | undefined;
  const getAddress = async (): Promise<string> => {
    if (!cached) {
      const { rawPublicKey } = await str.getPublicKey(path, false);
      cached = StrKey.encodeEd25519PublicKey(globalThis.Buffer.from(rawPublicKey));
    }
    return cached;
  };
  return {
    kind: "ledger",
    label: `Ledger (${path})`,
    getAddress,
    async sign(envelopeXdr, network = "testnet") {
      const tx = parseSingle(envelopeXdr, network);
      const address = await getAddress();
      let signature: Uint8Array;
      if (isSoroban(tx) && str.signHash) {
        // Soroban işlemleri cihaz tarafından ayrıştırılamaz; resmi Stellar CLI de karmayı imzalar.
        const cfg = await str.getAppConfiguration?.();
        if (cfg && cfg.hashSigningEnabled === false) {
          throw new Error("Ledger Stellar uygulamasında 'hash signing' kapalı. Soroban işlemleri için uygulama ayarlarından açın.");
        }
        ({ signature } = await str.signHash(path, tx.hash()));
      } else {
        ({ signature } = await str.signTransaction(path, tx.signatureBase()));
      }
      tx.addSignature(address, globalThis.Buffer.from(signature).toString("base64")); // geçersiz imzayı reddeder
      return { signedXdr: tx.toXDR(), signatureHex: toHex(signature), address, txHash: toHex(tx.hash()), warnings: warningsFor(tx, address) };
    },
  };
}

export function createSimulatedSigner(keypair: Keypair = Keypair.random()): Signer {
  return {
    kind: "simulated",
    label: "Simüle cihaz (bellekte rastgele test anahtarı, kaydedilmez)",
    async getAddress() {
      return keypair.publicKey();
    },
    async sign(envelopeXdr, network = "testnet") {
      const tx = parseSingle(envelopeXdr, network);
      tx.sign(keypair);
      const sig = tx.signatures[0]!.signature();
      return { signedXdr: tx.toXDR(), signatureHex: toHex(sig), address: keypair.publicKey(), txHash: toHex(tx.hash()), warnings: warningsFor(tx, keypair.publicKey()) };
    },
  };
}

/**
 * Savunma katmanı: analiz BLOCK dediyse imza hiç istenmez (arayüz düğmesi kapalı olsa bile).
 * `acceptRisk` yalnızca REVIEW için kullanılabilir; BLOCK asla aşılamaz.
 */
export async function signIfSafe(
  signer: Signer,
  envelopeXdr: string,
  analysis: Analysis,
  opts: { network?: string; acceptRisk?: boolean } = {},
): Promise<SignResult> {
  if (analysis.verdict === "block") throw new Error("İşlem BLOCK kararı aldı; imzalanamaz.");
  if (analysis.verdict === "review" && !opts.acceptRisk) throw new Error("İşlem incelenmeli (REVIEW); riski kabul ettiğinizi onaylayın.");
  return signer.sign(envelopeXdr, opts.network ?? "testnet");
}

// Test yardımcısı: gerçek cihazın yaptığı gibi imza tabanının SHA-256'sını imzalayan sahte Str.
export function fakeStr(keypair: Keypair, hashSigningEnabled = true, calls: string[] = []): StrLike {
  return {
    async getPublicKey() {
      return { rawPublicKey: keypair.rawPublicKey() };
    },
    async signTransaction(_path, signatureBase) {
      calls.push("signTransaction");
      return { signature: keypair.sign(hash(globalThis.Buffer.from(signatureBase))) };
    },
    async signHash(_path, h) {
      calls.push("signHash");
      return { signature: keypair.sign(globalThis.Buffer.from(h)) };
    },
    async getAppConfiguration() {
      return { version: "test", hashSigningEnabled };
    },
  };
}
