/**
 * Hermetic OpenAI-compatible server for the e2e run: `GET /v1/models`, `POST /v1/chat/completions`. It accepts one
 * key, answers a "test key" request with OK, and for a suggestion request picks the FIRST option of every row listed
 * in the prompt. The last real request body is written to `<E2E_AI_LOG>` so specs can assert what was (not) sent.
 * Loopback only; synthetic data only.
 */
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

import { FAKE_AI_KEY, FAKE_AI_PORT, FAKE_GEMINI_KEY } from "./ai-constants";

const PORT = Number(process.env.E2E_AI_PORT ?? FAKE_AI_PORT);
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
