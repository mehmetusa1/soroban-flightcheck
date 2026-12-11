// Yerel statik sunucu (yalnızca 127.0.0.1). Kullanım: node serve.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const root = new URL("dist/", import.meta.url);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".txt": "text/plain; charset=utf-8" };
const port = Number(process.argv[2] ?? 8080);

createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const rel = path === "/" ? "index.html" : decodeURIComponent(path).replace(/^\/+/, "");
  if (rel.includes("..")) { res.writeHead(400).end(); return; }
  try {
    const body = await readFile(new URL(rel, root));
    res.writeHead(200, { "content-type": types[extname(rel)] ?? "application/octet-stream", "x-content-type-options": "nosniff" }).end(body);
  } catch {
    res.writeHead(404).end("bulunamadı");
  }
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
