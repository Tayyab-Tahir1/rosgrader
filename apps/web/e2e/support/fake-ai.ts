/**
 * Hermetic OpenAI-compatible server for the e2e run: `GET /v1/models`, `POST /v1/chat/completions`. It accepts one
 * key, answers a "test key" request with OK, and for a suggestion request picks the FIRST option of every row listed
 * in the prompt. The last real request body is written to `<E2E_AI_LOG>` so specs can assert what was (not) sent.
 * Loopback only; synthetic data only.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

import { FAKE_AI_KEY, FAKE_AI_PORT, FAKE_GEMINI_KEY, FAKE_GITHUB_TOKEN } from "./ai-constants";

const PORT = Number(process.env.E2E_AI_PORT ?? FAKE_AI_PORT);

/**
 * S41: a fake GitHub for the reference repository (`/github-api/…`, `/github-raw/…`), synthetic files only. The app
 * reaches it through the e2e-only ROSGRADER_GITHUB_*_OVERRIDE (lib/reference/github.ts). S42: `ias0220_private` is
 * a private copy — hidden (404) without FAKE_GITHUB_TOKEN, 401 for another token, files only through the blob API.
 */
const FAKE_REFERENCE: Record<string, string> = {
  "README.md": "# Synthetic reference solutions",
  "ias0220_999999/task3/random_walker.py": "# REFERENCE_MARKER_T3 random walker\n",
  "launch/task2/task2.launch.py": "# REFERENCE_MARKER_T2 launch file for task 2\n",
  "launch/task3/task3_2.launch.py": "# task 3.2 launch\n",
  "mujoco/my_robot.xml": "<mujoco model='synthetic'/>\n",
};
const REPO = "/Centre-for-Biorobotics/ias0220_mujoco";
const PRIVATE_REPO = "/Centre-for-Biorobotics/ias0220_private";
const blobSha = (path: string) => createHash("sha1").update(path).digest("hex");

function github(url: string, authorization: string | undefined): { status: number; body: unknown; raw?: boolean } | null {
  const repo = url.startsWith(`/github-api/repos${PRIVATE_REPO}`) ? PRIVATE_REPO : REPO;
  if (repo === PRIVATE_REPO) {
    if (!authorization) return { status: 404, body: { message: "Not Found" } };
    if (authorization !== `Bearer ${FAKE_GITHUB_TOKEN}`) return { status: 401, body: { message: "Bad credentials" } };
  }
  if (url === `/github-api/repos${repo}`) return { status: 200, body: { default_branch: "main" } };
  if (url.startsWith(`/github-api/repos${repo}/git/trees/main`)) {
    const tree = Object.entries(FAKE_REFERENCE).map(([path, text]) => ({ path, type: "blob", sha: blobSha(path), size: text.length }));
    return { status: 200, body: { sha: repo === PRIVATE_REPO ? "synthetic-private-tree-1" : "synthetic-tree-1", tree } };
  }
  const blob = new RegExp(`^/github-api/repos${repo}/git/blobs/([0-9a-f]{40})$`).exec(url);
  if (blob && authorization === `Bearer ${FAKE_GITHUB_TOKEN}`) {
    const hit = Object.keys(FAKE_REFERENCE).find((path) => blobSha(path) === blob[1]);
    return hit === undefined ? { status: 404, body: { message: "Not Found" } } : { status: 200, body: FAKE_REFERENCE[hit], raw: true };
  }
  const prefix = `/github-raw${REPO}/main/`;
  if (url.startsWith(prefix)) {
    const text = FAKE_REFERENCE[decodeURIComponent(url.slice(prefix.length))];
    return text === undefined ? { status: 404, body: "missing", raw: true } : { status: 200, body: text, raw: true };
  }
  return url.startsWith("/github-") ? { status: 404, body: { message: "Not Found" } } : null;
}
const LOG = process.env.E2E_AI_LOG;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (p as { text?: string }).text ?? "").join("\n");
  return "";
}

const server = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.url === "/health") return send(200, { ok: true });
  const gh = github(req.url ?? "", req.headers.authorization);
  if (gh) {
    if (!gh.raw) return send(gh.status, gh.body);
    res.writeHead(gh.status, { "content-type": "text/plain" });
    return res.end(String(gh.body));
  }
  // the preset providers reach this fake only through the e2e-only base-URL override (lib/ai/providers.ts)
  if (req.headers.authorization !== `Bearer ${FAKE_AI_KEY}` && req.headers.authorization !== `Bearer ${FAKE_GEMINI_KEY}`) return send(401, { error: { message: "invalid api key" } });
  if (req.method === "GET" && req.url === "/v1/models") return send(200, { data: [{ id: "fake-model" }, { id: "fake-vision-model" }] });
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw) as { max_tokens?: number; messages: { role: string; content: unknown }[] };
      if (body.max_tokens === 5) return send(200, { choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
      if (LOG) writeFileSync(LOG, raw);
      const user = textOf(body.messages.at(-1)?.content);
      const suggestions: unknown[] = [];
      const blocks = user.split(/\n(?=\d+\. id: )/).filter((b) => /^\d+\. id: /.test(b));
      for (const b of blocks) {
        const id = /id: (.+)/.exec(b)?.[1]?.trim();
        const options = /options: (.+)/.exec(b)?.[1];
        const first = options ? (JSON.parse(`[${options.split(" | ").join(",")}]`) as string[])[0] : undefined;
        if (id && first) suggestions.push({ rowKeyNorm: id, suggestedOption: first, confidence: 0.77, reason: "Looks right from the evidence." });
      }
      // one deliberately invalid suggestion: an option no row has — the app must drop it
      suggestions.push({ rowKeyNorm: blocks[0]?.match(/id: (.+)/)?.[1]?.trim() ?? "x", suggestedOption: "Definitely not an option", confidence: 1, reason: "bogus" });
      send(200, { choices: [{ message: { content: JSON.stringify({ suggestions, narrative: "Good effort on the package structure; please check the timer period next time." }) } }], usage: { prompt_tokens: 900, completion_tokens: 200 } });
    });
    return;
  }
  send(404, { error: { message: "not found" } });
});
server.listen(PORT, "127.0.0.1", () => console.log(`fake AI on ${PORT}`));
