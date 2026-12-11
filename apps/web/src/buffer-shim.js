// esbuild `inject`: pakette serbest `Buffer` referanslarını bu içe aktarmaya bağlar (modül yükleme
// sırasından bağımsız). Ayrıca signer.js'in kullandığı globalThis.Buffer'ı tanımlar.
import { Buffer } from "buffer";
globalThis.Buffer ??= Buffer;
export { Buffer };
