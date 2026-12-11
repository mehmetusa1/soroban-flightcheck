import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { upsertComment } from "../src/comment.ts";
import { COMMENT_MARKER } from "../src/lib.ts";

type C = { id: number; body: string; user: { login: string } };

async function withMock(initial: C[], fn: (url: string, calls: string[]) => Promise<void>) {
  const calls: string[] = [];
  const store = [...initial];
  const srv = createServer((req, res) => {
    let data = "";
    req.on("data", (d) => (data += d));
    req.on("end", () => {
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") return res.end(JSON.stringify(store));
      if (req.method === "PATCH") {
        const id = Number(req.url!.split("/").pop());
        store.find((c) => c.id === id)!.body = JSON.parse(data).body;
        return res.end("{}");
      }
      store.push({ id: 99, body: JSON.parse(data).body, user: { login: "github-actions[bot]" } });
      res.statusCode = 201;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => srv.listen(0, r));
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, calls); }
  finally { srv.close(); }
}

const base = (url: string, body: string) => ({ apiUrl: url, token: "t", repo: "o/r", prNumber: 7, body });

test("yorum yoksa oluşturur", async () => {
  await withMock([], async (url, calls) => {
    assert.equal(await upsertComment(base(url, `${COMMENT_MARKER}\nA`)), "created");
    assert.ok(calls.some((c) => c.startsWith("POST /repos/o/r/issues/7/comments")));
  });
});

test("bot yorumu varsa günceller (ikinci yorum açmaz)", async () => {
  const old = { id: 5, body: `${COMMENT_MARKER}\neski`, user: { login: "github-actions[bot]" } };
  await withMock([old], async (url, calls) => {
    assert.equal(await upsertComment(base(url, `${COMMENT_MARKER}\nyeni`)), "updated");
    assert.ok(calls.includes("PATCH /repos/o/r/issues/comments/5"));
    assert.ok(!calls.some((c) => c.startsWith("POST")));
  });
});

test("başkasının marker taklidi güncellenmez", async () => {
  const fake = { id: 6, body: `${COMMENT_MARKER}\nsahte`, user: { login: "mallory" } };
  await withMock([fake], async (url, calls) => {
    assert.equal(await upsertComment(base(url, `${COMMENT_MARKER}\nA`)), "created");
    assert.ok(!calls.some((c) => c.startsWith("PATCH")));
  });
});

test("marker'sız gövde reddedilir", async () => {
  await assert.rejects(() => upsertComment(base("http://127.0.0.1:1", "marker yok")), /marker/);
});
