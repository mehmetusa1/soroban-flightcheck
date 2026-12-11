// Yayın paketi: TypeScript kaynağını tek bir JS dosyasına derler (Node, node_modules içindeki .ts'yi çalıştırmaz).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["@stellar/stellar-base"],
  logLevel: "warning",
});
mkdirSync("dist", { recursive: true });
copyFileSync("../../LICENSE", "LICENSE");
console.log("dist/cli.js hazır");
