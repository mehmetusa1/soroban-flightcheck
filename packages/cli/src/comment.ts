// PR'a tek bir FlightCheck yorumu bırakır; varsa günceller (marker ile bulur).
// Sıfır bağımlılık: Node 22 fetch. Token yalnızca ortam değişkeninden okunur.
//   GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { COMMENT_MARKER, errorText, LocalizedError } from "./lib.ts";
import type { Lang } from "./lib.ts";

export interface UpsertArgs {
  apiUrl: string;
  token: string;
  repo: string; // "owner/name"
  prNumber: number;
  body: string;
  /** Yalnızca bu kullanıcının yorumu güncellenir (başkasının marker taklidine karşı). */
  authorLogin?: string;
}

interface Comment { id: number; body: string; user: { login: string } }

async function gh(a: UpsertArgs, path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${a.apiUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${a.token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "soroban-flightcheck",
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} ${init?.method ?? "GET"} ${path}`);
  return res;
}

export async function upsertComment(a: UpsertArgs): Promise<"created" | "updated"> {
  if (!a.body.includes(COMMENT_MARKER)) throw new LocalizedError("gövdede FlightCheck marker'ı yok", "the body has no FlightCheck marker");
  const author = a.authorLogin ?? "github-actions[bot]";
  let existing: Comment | undefined;
  for (let page = 1; !existing; page++) {
    const list = (await (await gh(a, `/repos/${a.repo}/issues/${a.prNumber}/comments?per_page=100&page=${page}`)).json()) as Comment[];
    existing = list.find((c) => c.body.includes(COMMENT_MARKER) && c.user.login === author);
    if (list.length < 100) break;
  }
  const payload = JSON.stringify({ body: a.body });
  if (existing) {
    await gh(a, `/repos/${a.repo}/issues/comments/${existing.id}`, { method: "PATCH", body: payload });
    return "updated";
  }
  await gh(a, `/repos/${a.repo}/issues/${a.prNumber}/comments`, { method: "POST", body: payload });
  return "created";
}

function prNumberFromEvent(path: string): number {
  const ev = JSON.parse(readFileSync(path, "utf8")) as { pull_request?: { number: number } };
  if (!ev.pull_request) throw new LocalizedError("bu çalıştırma bir pull_request olayı değil", "this run is not a pull_request event");
  return ev.pull_request.number;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!)) {
  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => { const j = argv.indexOf(name); return j >= 0 ? argv[j + 1] : undefined; };
  const rawLang = arg("--lang") ?? process.env["FLIGHTCHECK_LANG"];
  const lang: Lang = rawLang === "tr" ? "tr" : "en"; // geçersiz değer burada sessizce "en" olur; CLI dil doğrulamasını yapar
  const md = arg("--md");
  const need = (k: string) => process.env[k] ?? (() => { throw new LocalizedError(`${k} tanımlı değil`, `${k} is not set`); })();
  try {
    if (!md) throw new LocalizedError("--md <dosya> gerekli", "--md <file> is required");
    const r = await upsertComment({
      apiUrl: process.env["GITHUB_API_URL"] ?? "https://api.github.com",
      token: need("GITHUB_TOKEN"),
      repo: need("GITHUB_REPOSITORY"),
      prNumber: prNumberFromEvent(need("GITHUB_EVENT_PATH")),
      body: readFileSync(md, "utf8"),
    });
    console.error(lang === "en" ? `FlightCheck comment: ${r}` : `FlightCheck yorumu: ${r}`);
  } catch (e) {
    // Fork PR'larında token salt-okunur olabilir: yorum yazılamaması CI'ı kırmamalı.
    console.error(lang === "en"
      ? `Could not post the FlightCheck comment (does not affect the CI result): ${errorText(e, lang)}`
      : `FlightCheck yorumu bırakılamadı (CI sonucunu etkilemez): ${errorText(e, lang)}`);
  }
}
