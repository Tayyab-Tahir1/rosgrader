/**
 * Hermetic stand-in for the Python checker (services/checker) during e2e: POST /analyse answers with a
 * schema_version "1" report built from the checker's own golden answers (services/checker/tests/golden/
 * task-2-<variant>.json, variant = the submission's file name, default "good"). Evidence points into the real
 * archive; similarity is high only against byte-identical peers. Loopback only; synthetic data only.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import JSZip from "jszip";

const PORT = Number(process.env.E2E_CHECKER_PORT ?? 3294);
const GOLDEN = path.resolve(__dirname, "../../../../services/checker/tests/golden");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

async function pyFiles(file: string): Promise<string[]> {
  try {
    const zip = await JSZip.loadAsync(readFileSync(file));
    return Object.keys(zip.files).filter((n) => n.endsWith(".py") && !n.includes("__MACOSX"));
  } catch {
    return [];
  }
}

/** Synthetic matched ranges of the shared file: its class body and its main(), as 1-based inclusive line ranges. */
async function copiedRanges(archive: string, entry: string | undefined): Promise<{ lines: [number, number]; tokens: number }[]> {
  if (!entry) return [];
  try {
    const zip = await JSZip.loadAsync(readFileSync(archive));
    const lines = (await zip.file(entry)!.async("string")).split(/\r?\n/);
    const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
    const lastCode = (before: number) => {
      let i = before - 1;
      while (i > 0 && lines[i].trim() === "") i -= 1;
      return i + 1;
    };
    const cls = at(/^class /);
    const main = at(/^def main/);
    const guard = at(/^if __name__/);
    if (cls < 0 || main < 0 || guard < 0) return [];
    return [
      { lines: [cls + 1, lastCode(main)], tokens: 120 },
      { lines: [main + 1, lastCode(guard)], tokens: 60 },
    ];
  } catch {
    return [];
  }
}

async function report(taskId: string, given: string, peers: string[]) {
  // a multi-file submission arrives as a dir of its files (lib/grades/analysis checkerInput): its zip is the package
  const zipIn = statSync(given).isDirectory() ? readdirSync(given).find((n) => n.endsWith(".zip")) : null;
  const submission = zipIn ? path.join(given, zipIn) : given;
  const variant = path.basename(submission).replace(/\.zip$/, "").split("__").pop()!;
  const goldenFile = [path.join(GOLDEN, `${taskId}-${variant}.json`), path.join(GOLDEN, `${taskId}-good.json`)].find(existsSync);
  const golden = goldenFile ? (JSON.parse(readFileSync(goldenFile, "utf8")) as Record<string, { answer: string | null; basis: string; confidence: number }>) : {};
  const py = await pyFiles(submission);
  const main = py.find((p) => p.endsWith("random_walker.py")) ?? py[0];
  const checks: unknown[] = [];
  const rubric = Object.entries(golden).map(([key, g], i) => {
    const m = /^([\s\S]*) \[([\s\S]*)\]$/.exec(key);
    const failing = g.answer !== null && !/^(yes|all correct)/i.test(g.answer) && g.basis === "auto";
    const id = `fake.row${i}`;
    checks.push({
      id,
      title: m ? norm(m[2]) : norm(key),
      status: g.basis === "needs_human" ? "warn" : failing ? "fail" : "pass",
      summary: failing ? `Rule not met (${g.answer})` : g.basis === "needs_human" ? "Could not be decided statically" : "",
      evidence: failing && main ? [{ path: main, line: 3, excerpt: "" }] : [],
      details: {},
    });
    return {
      item_title: m ? m[1] : key,
      row: m ? m[2] : null,
      row_key: key,
      row_key_norm: norm(key),
      answer: g.answer,
      confidence: g.confidence,
      basis: g.basis,
      check_ids: [id],
      explanation: g.basis === "needs_human" ? "The checker could not resolve this statically — have a look." : "",
    };
  });
  const own = createHash("sha256").update(readFileSync(submission)).digest("hex");
  const ranges = await copiedRanges(submission, main);
  const similarity = peers.map((p) => {
    const same = createHash("sha256").update(readFileSync(p)).digest("hex") === own;
    // an identical archive: the same file at the same lines (checker >= 0.2.0 regions)
    const regions = same && main ? ranges.map((r) => ({ file: main, lines: r.lines, peer_file: main, peer_lines: r.lines, tokens: r.tokens })) : [];
    return { peer_id: path.basename(p).split(".")[0], score: same ? 0.91 : 0.12, shared_files: same ? ["random_walker.py"] : [], regions };
  });
  return {
    schema_version: "1",
    status: "ok",
    reason: "",
    checker_version: "fake-e2e",
    task_id: taskId,
    submission: { archive_name: path.basename(submission), package_name: null, detected_student_code: null, tree: py, flags: [] },
    checks,
    rubric,
    build: { status: "skipped", reason: "sandbox not available in e2e", duration_s: 0, log_tail: "" },
    similarity,
    summary_markdown: "",
    durations: { unpack_s: 0, static_s: 0, build_s: 0, similarity_s: 0 },
  };
}

createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok", version: "fake-e2e" }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/analyse") {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    try {
      const r = JSON.parse(body) as { task_id: string; submission_path: string; peer_paths: string[] };
      if (!existsSync(r.submission_path)) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ detail: "path not found" }));
        return;
      }
      const answer = JSON.stringify(await report(r.task_id, r.submission_path, r.peer_paths));
      res.writeHead(200, { "content-type": "application/json" }).end(answer);
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ detail: String(error) }));
    }
  });
}).listen(PORT, "127.0.0.1", () => console.log(`fake checker on 127.0.0.1:${PORT}`));
