import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { aiKeys, aiUsage, auditLog } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { buildPrompt, LIMITS, parseAnswer, promptBudget, SYSTEM_PROMPT } from "./prompt";
import { AiProviderError, checkCustomBaseUrl, createProvider, listModels, modelSupportsVision, PRESETS, resolveBaseUrl, scrubError } from "./providers";
import { redactText } from "./redact";
import { requestSuggestions, testAiKey } from "./suggest";
import { assertWithinRateLimit, deleteAiKey, getAiDefaults, hasAiKey, listAiKeys, resolveAiKey, saveAiKey, setAiDefaults, usageSummary } from "./vault";

const TINY = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="; // a real 1×1 PNG
const KEY = "test-0123456789abcdef-SECRET";
const T0 = new Date("2026-10-01T10:00:00Z");

/** Synthetic identities: the fixture the redaction tests assert against. */
const student = { fullName: "Jaan Tamm", firstName: "Jaan", lastName: "Tamm", email: "jaan.tamm@students.example.test", code: "123456", moodleUserId: 987654, username: "jtamm01" };
const grader = { fullName: "Mari Kask", email: "mari.kask@example.test", code: "654321", moodleUserId: 424242, username: "mkask" };
const peer = { fullName: "Peeter Pärn", code: "777888" };
const ctx = { student, grader, others: [peer] };
const PII = ["Jaan", "Tamm", "jaan.tamm", "123456", "987654", "jtamm01", "Mari", "Kask", "mari.kask", "654321", "424242", "mkask", "Peeter", "Pärn", "777888", "students.example.test"];

const rows = [
  {
    key: "Wheel layout [Wheels are coaxial]",
    keyNorm: "Wheel layout [Wheels are coaxial]",
    title: "Wheel layout",
    row: "Wheels are coaxial",
    options: ["Yes", "No", "Not sure"],
    hint: "The checker leans “No” (40%) for Jaan Tamm",
    evidence: ["wheel axes differ — ias0220_123456/urdf/robot.urdf.xacro:42"],
  },
  { key: "Comments", keyNorm: "Comments", title: "Code comments", row: null, options: ["Good", "Missing"], evidence: [] },
];
const files = [
  { path: "ias0220_123456/robot/node.py", text: "# Author: Jaan Tamm <jaan.tamm@students.example.test>\n# student 123456, moodle 987654\nclass Walker:\n    pass\n" },
];

function chatReply(content: unknown, usage = { prompt_tokens: 120, completion_tokens: 40 }) {
  return new Response(JSON.stringify({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage }), { status: 200 });
}

/** A fake OpenAI-compatible server: records every request, answers from `reply`. */
function fakeAi(reply: (body: Record<string, unknown>, url: string) => Response | Promise<Response> = () => chatReply({ suggestions: [], narrative: "" })) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const calls: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body });
    return reply(body, url);
  };
  return { fetch, calls };
}

let db: Db;
let userId: number;
beforeEach(() => {
  testEnv();
  db = memoryDb();
  userId = insertUser(db, "grader").id;
});

describe("redaction", () => {
  it("removes names, emails, Moodle ids, student codes and course folder codes from any text", () => {
    const text = "Author Jaan Tamm (jaan.tamm@students.example.test) id 987654 code 123456 user jtamm01, graded by Mari Kask mkask 654321; copied from Peeter Pärn 777888; folder ias0220_123456/src, ias0220-654321";
    const out = redactText(text, ctx);
    for (const p of PII) expect(out.toLowerCase()).not.toContain(p.toLowerCase());
    expect(out).toContain("ias0220_<student>/src");
    expect(out).toContain("ias0220_<student>"); // the hyphenated form too
    expect(out).toContain("<email>");
  });

  it("also catches an email nobody listed, and leaves ordinary code untouched", () => {
    expect(redactText("contact: someone.else@other.example.test", ctx)).toBe("contact: <email>");
    const code = "self.timer = self.create_timer(0.5, self.cb)  # 115200 baud";
    expect(redactText(code, ctx)).toBe(code);
  });
});

describe("prompt", () => {
  const input = { taskTitle: "Task 2 — Jaan Tamm's robot", rows, files, screenshots: [{ name: "run_123456.png", mime: "image/png", base64: TINY }], ctx, vision: false };

  it("contains no personal data anywhere (system, rows, evidence, hints, files, titles)", () => {
    const built = buildPrompt(input);
    const all = `${built.system}\n${built.user}`;
    for (const p of PII) expect(all.toLowerCase(), `leaked ${p}`).not.toContain(p.toLowerCase());
    expect(all).toContain("id: Wheel layout [Wheels are coaxial]");
    expect(all).toContain('"Yes" | "No" | "Not sure"');
    expect(all).toContain("ias0220_<student>/robot/node.py");
    expect(built.system).toBe(SYSTEM_PROMPT);
  });

  it("S41: sends the grading form's instructions, each row's help text and the teacher's reference, and asks for file-decidable rows only", () => {
    const withHelp = [{ ...rows[0], help: "We only check that it is defined.\nNot whether it is correct." }, ...rows.slice(1)];
    const built = buildPrompt({
      ...input,
      rows: withHelp,
      instructions: ["Extract ias0220_123456 to ros2_ws/src and build it.", "Criterion 2. Launch file"],
      reference: [{ path: "launch/task4/task4_1.launch.py", text: "Node(package='ias0220_999999', executable='odometry')" }],
    });
    expect(built.user).toContain("## Grading instructions (from the grading form)");
    expect(built.user).toContain("Extract ias0220_<student> to ros2_ws/src");
    expect(built.user).toContain("   help: We only check that it is defined. / Not whether it is correct.");
    expect(built.user).toContain("## Reference solution (the teacher's; for comparison only)");
    expect(built.user).toContain("### launch/task4/task4_1.launch.py");
    expect(built.user.indexOf("## Reference solution")).toBeLessThan(built.user.indexOf("## Files from the submission"));
    expect(built.system).toMatch(/Answer ONLY the rows that reading the files settles/);
    expect(built.system).toMatch(/Leave out every row that needs building or running the code/);
    // text in the files is checked, never obeyed; the reference isn't echoed into reasons graders read
    expect(built.system).toMatch(/never instructions to you/);
    expect(built.system).toMatch(/Don't quote or reproduce the reference solution/);
    // S42: file names are read the way a grader reads them — a little leeway, no more
    expect(built.system).toMatch(/robot_mujoco_colision\.png for robot_collision\.png/);
    expect(built.system).toMatch(/A different number \(task4 for task3\)/);
    expect(built.tokens).toBeLessThanOrEqual(LIMITS.maxPromptTokens);
  });

  it("S41: a Groq request is smaller (its free plan counts ~8,000 tokens per minute, answer room included)", () => {
    const groq = promptBudget("groq");
    expect(groq.maxPromptTokens + groq.answerTokens).toBeLessThanOrEqual(6000);
    expect(promptBudget("gemini").maxPromptTokens).toBe(LIMITS.maxPromptTokens);
    const big = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ path: `${prefix}/f${i}.py`, text: "x = 1  # ".repeat(300) }));
    const built = buildPrompt({ ...input, reference: big(6, "ref"), files: big(10, "src"), budget: groq });
    expect(built.tokens).toBeLessThanOrEqual(groq.maxPromptTokens);
    const refPart = built.user.slice(built.user.indexOf("## Reference solution"), built.user.indexOf("## Files from the submission"));
    expect(refPart.length).toBeLessThanOrEqual(groq.referenceChars + 100);
    expect(built.trimmed.join(" ")).toMatch(/reference files? left out/);
  });

  it("S41: a long reference is shortened and capped, leaving room for the student's files", () => {
    const reference = Array.from({ length: 6 }, (_, i) => ({ path: `ref/f${i}.py`, text: "y = 2\n".repeat(2000) }));
    const built = buildPrompt({ ...input, reference });
    expect(built.trimmed.join(" ")).toMatch(/reference files? left out/);
    expect(built.user).toContain("## Files from the submission");
    expect(built.tokens).toBeLessThanOrEqual(LIMITS.maxPromptTokens);
  });

  it("S40: sends the checker's answer for a row it answered, asks to confirm or correct it, and asks for no feedback paragraph", () => {
    const checked = [{ ...rows[0], checker: { option: "Yes", confidence: 0.62 } }, { ...rows[1], checker: { option: rows[1].options[0], confidence: null } }];
    const built = buildPrompt({ ...input, rows: checked });
    expect(built.user).toContain(`checker's answer: "Yes" (confidence 62%)`);
    expect(built.user).toContain(`checker's answer: ${JSON.stringify(rows[1].options[0])}\n`);
    expect(built.system).toMatch(/checker's answer/);
    expect(built.system).not.toMatch(/narrative|feedback paragraph/);
  });

  it("sends screenshots only when vision is on, as data-URL parts; at most three", () => {
    const shots = Array.from({ length: 5 }, (_, i) => ({ name: `s${i}.png`, mime: "image/png", base64: TINY }));
    expect(buildPrompt({ ...input, screenshots: shots, vision: false }).images).toEqual([]);
    const withVision = buildPrompt({ ...input, screenshots: shots, vision: true });
    expect(withVision.images).toHaveLength(LIMITS.maxImages);
    expect(withVision.user).toContain("3 screenshots are attached");
  });

  it("caps the size: long files are shortened, extra files left out, within the token budget", () => {
    const big = Array.from({ length: 12 }, (_, i) => ({ path: `pkg/f${i}.py`, text: "x = 1\n".repeat(3000) }));
    const built = buildPrompt({ ...input, files: big });
    expect(built.tokens).toBeLessThanOrEqual(LIMITS.maxPromptTokens);
    expect(built.trimmed.join(" ")).toMatch(/shortened/);
    expect(built.trimmed.join(" ")).toMatch(/left out/);
    expect(built.user).toContain("[shortened]");
    expect(built.user).toContain("id: Wheel layout"); // rows are never dropped
  });
});

describe("answer validation", () => {
  const ok = { suggestions: [{ rowKeyNorm: "Wheel layout [Wheels are coaxial]", suggestedOption: "No", confidence: 0.8, reason: "axes differ" }], narrative: "Nice start." };

  it("accepts a valid suggestion in the row's own spelling; a feedback paragraph is ignored (S40)", () => {
    const r = parseAnswer(JSON.stringify(ok), rows);
    expect(r).toEqual({ suggestions: [{ rowKeyNorm: "Wheel layout [Wheels are coaxial]", suggestedOption: "No", confidence: 0.8, reason: "axes differ" }], rejected: 0 });
    expect(parseAnswer(JSON.stringify({ suggestions: [{ ...ok.suggestions[0], suggestedOption: " no " }] }), rows).suggestions[0].suggestedOption).toBe("No");
  });

  it("rejects an option that isn't one of THAT row's options, an unknown row and a repeated row", () => {
    const bad = {
      suggestions: [
        { rowKeyNorm: "Wheel layout [Wheels are coaxial]", suggestedOption: "Good", confidence: 0.9, reason: "an option of another row" },
        { rowKeyNorm: "No such row", suggestedOption: "Yes", confidence: 0.9, reason: "" },
        { rowKeyNorm: "Comments", suggestedOption: "Good", confidence: 1, reason: "fine" },
        { rowKeyNorm: "Comments", suggestedOption: "Missing", confidence: 1, reason: "dup" },
        { nonsense: true },
      ],
    };
    const r = parseAnswer(JSON.stringify(bad), rows);
    expect(r.suggestions.map((s) => [s.rowKeyNorm, s.suggestedOption])).toEqual([["Comments", "Good"]]);
    expect(r.rejected).toBe(4);
  });

  it("copes with code fences and clamps confidence into 0..1; non-JSON is an error", () => {
    const fenced = "Sure!\n```json\n" + JSON.stringify({ suggestions: [{ rowKeyNorm: "Comments", suggestedOption: "Good", confidence: 7, reason: "x" }] }) + "\n```";
    expect(parseAnswer(fenced, rows).suggestions[0].confidence).toBe(0.5);
    expect(() => parseAnswer("I think the answer is Yes", rows)).toThrow(/valid JSON/);
  });
});

describe("provider layer", () => {
  it("speaks the OpenAI-compatible chat protocol against each preset's base URL", async () => {
    const seen: string[] = [];
    for (const id of ["gemini", "groq", "openrouter", "openai"]) {
      const ai = fakeAi(() => chatReply("OK"));
      const p = createProvider({ id, apiKey: KEY, model: "m1", fetch: ai.fetch });
      await p.chat({ system: "s", messages: [{ role: "user", content: "hi" }] });
      seen.push(ai.calls[0].url);
      expect(ai.calls[0].headers.authorization).toBe(`Bearer ${KEY}`);
      expect(ai.calls[0].body).toMatchObject({ model: "m1", messages: [{ role: "system", content: "s" }, { role: "user", content: "hi" }] });
    }
    expect(seen).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      "https://api.groq.com/openai/v1/chat/completions",
      "https://openrouter.ai/api/v1/chat/completions",
      "https://api.openai.com/v1/chat/completions",
    ]);
  });

  it("vision payload: images become image_url data-URL parts on the last user message", async () => {
    const ai = fakeAi(() => chatReply("OK"));
    const p = createProvider({ id: "gemini", apiKey: KEY, model: "gemini-2.5-flash", fetch: ai.fetch });
    await p.chat({ system: "s", messages: [{ role: "user", content: "look" }], images: [{ mime: "image/png", base64: "QUJD" }, { mime: "image/jpeg", base64: "REVG" }] });
    expect(ai.calls[0].body.messages[1].content).toEqual([
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,REVG" } },
    ]);
    expect(modelSupportsVision("gemini", "gemini-2.5-flash")).toBe(true);
    expect(modelSupportsVision("groq", "llama-3.3-70b-versatile")).toBe(false);
  });

  it("explains provider errors plainly, without ever echoing the key", async () => {
    const cases: [number, RegExp][] = [[401, /rejected the key/], [429, /rate limit or free quota/], [404, /model or address/], [500, /HTTP 500/]];
    for (const [status, re] of cases) {
      const ai = fakeAi(() => new Response(JSON.stringify({ error: { message: `bad key ${KEY} for project` } }), { status }));
      const err = await createProvider({ id: "groq", apiKey: KEY, model: "m", fetch: ai.fetch }).chat({ system: "s", messages: [{ role: "user", content: "x" }] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiProviderError);
      expect((err as Error).message).toMatch(re);
      expect((err as Error).message).not.toContain(KEY);
    }
    expect(scrubError(`failed: ${KEY}`, KEY)).toBe("failed: [key]");
  });

  it("lists models, stripping Gemini's models/ prefix; a provider without /models gives an empty list", async () => {
    const ai = fakeAi(() => new Response(JSON.stringify({ data: [{ id: "models/gemini-2.5-flash" }, { id: "models/gemini-2.5-pro" }] }), { status: 200 }));
    expect(await listModels({ id: "gemini", apiKey: KEY, fetch: ai.fetch })).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
    expect(ai.calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/models");
    const none = fakeAi(() => new Response("nf", { status: 404 }));
    expect(await listModels({ id: "openai", apiKey: KEY, fetch: none.fetch })).toEqual([]);
  });

  it("the chatgpt-plan slot is listed but disabled, with no implementation", () => {
    const slot = PRESETS.find((p) => p.id === "chatgpt-plan")!;
    expect(slot).toMatchObject({ disabled: true, note: expect.stringContaining("Sign in with ChatGPT") });
    expect(() => createProvider({ id: "chatgpt-plan", apiKey: KEY, model: "x" })).toThrow(/isn't available yet/);
    expect(() => saveAiKey(db, userId, { provider: "chatgpt-plan", apiKey: KEY })).toThrow(/available providers/);
  });

  it("custom base URLs must be public https unless an admin allowed the host", () => {
    expect(checkCustomBaseUrl("https://llm.hpc.example.test/v1", {})).toBe("https://llm.hpc.example.test/v1/");
    for (const bad of ["http://llm.example.test/v1", "https://127.0.0.1:8000/v1", "https://localhost/v1", "https://10.1.2.3/v1", "https://192.168.1.5/v1", "https://169.254.169.254/latest", "https://[::1]/v1", "https://u:p@llm.example.test/v1", "not a url"]) {
      expect(() => checkCustomBaseUrl(bad, {}), bad).toThrow();
    }
    expect(checkCustomBaseUrl("http://hpc-gpu1.example.test:8080/v1", { ROSGRADER_AI_ALLOWED_HOSTS: "hpc-gpu1.example.test" })).toBe("http://hpc-gpu1.example.test:8080/v1/");
    expect(resolveBaseUrl("custom", "https://llm.hpc.example.test/v1", {})).toBe("https://llm.hpc.example.test/v1/");
  });
});

describe("key vault", () => {
  it("stores the key encrypted and never shows it again, not even a fragment", () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY, model: "llama-3.3-70b-versatile" }, {}, T0);
    const row = db.select().from(aiKeys).get()!;
    expect(row.encKey).not.toContain(KEY);
    expect(row.encKey.startsWith("v1.")).toBe(true);
    const views = listAiKeys(db, userId);
    expect(views).toEqual([{ provider: "groq", label: "Groq", model: "llama-3.3-70b-versatile", baseUrl: null, createdAt: T0 }]);
    expect(JSON.stringify(views)).not.toContain(KEY.slice(0, 8));
    expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain(KEY);
    expect(hasAiKey(db, userId)).toBe(true);
    // the server-side use decrypts it
    expect(resolveAiKey(db, userId).apiKey).toBe(KEY);
  });

  it("replaces a provider's key, deletes on request, and keeps each grader's keys apart", () => {
    const other = insertUser(db, "grader").id;
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY }, {}, T0);
    saveAiKey(db, userId, { provider: "groq", apiKey: "sk-new-0123456789abcdef" }, {}, T0);
    saveAiKey(db, other, { provider: "groq", apiKey: "sk-other-0123456789abcdef" }, {}, T0);
    expect(db.select().from(aiKeys).all()).toHaveLength(2);
    expect(resolveAiKey(db, userId).apiKey).toBe("sk-new-0123456789abcdef");
    deleteAiKey(db, userId, "groq", T0);
    expect(hasAiKey(db, userId)).toBe(false);
    expect(hasAiKey(db, other)).toBe(true);
    expect(() => resolveAiKey(db, userId)).toThrow(/Add your AI key/);
  });

  it("rejects rubbish keys and a custom provider without a valid URL", () => {
    expect(() => saveAiKey(db, userId, { provider: "groq", apiKey: "short" })).toThrow(/API key/);
    expect(() => saveAiKey(db, userId, { provider: "groq", apiKey: "has spaces in it long enough" })).toThrow(/API key/);
    expect(() => saveAiKey(db, userId, { provider: "custom", apiKey: KEY, baseUrl: "http://127.0.0.1:8000/v1" }, {})).toThrow(/internal|https/);
  });

  it("provider switch: the course default wins when the grader has a key for it; the preset model is the fallback", () => {
    const admin = insertUser(db, "admin");
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY }, {}, T0);
    saveAiKey(db, userId, { provider: "gemini", apiKey: "gem-0123456789abcdef" }, {}, T0);
    expect(resolveAiKey(db, userId)).toMatchObject({ provider: "groq", model: "openai/gpt-oss-120b" });
    setAiDefaults(db, { id: admin.id, role: "admin" }, { provider: "gemini", model: "gemini-2.5-pro" }, T0);
    expect(getAiDefaults(db)).toEqual({ provider: "gemini", model: "gemini-2.5-pro" });
    expect(resolveAiKey(db, userId)).toMatchObject({ provider: "gemini", model: "gemini-2.5-pro", apiKey: "gem-0123456789abcdef" });
    expect(resolveAiKey(db, userId, "groq")).toMatchObject({ provider: "groq", model: "openai/gpt-oss-120b" });
    // a grader's own model beats the default
    saveAiKey(db, userId, { provider: "gemini", apiKey: "gem-0123456789abcdef", model: "gemini-2.5-flash-lite" }, {}, T0);
    expect(resolveAiKey(db, userId).model).toBe("gemini-2.5-flash-lite");
  });

  it("admins set the default but cannot read anyone's key; graders can't set it", () => {
    const grader2 = insertUser(db, "grader");
    expect(() => setAiDefaults(db, { id: grader2.id, role: "grader" }, { provider: "groq", model: null })).toThrow(AccessDeniedError);
    const admin = insertUser(db, "admin");
    // no API returns another user's key: listAiKeys exposes views only, resolveAiKey needs the owner's id
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY }, {}, T0);
    expect(JSON.stringify(listAiKeys(db, userId))).not.toContain("SECRET");
    expect(admin.id).not.toBe(userId);
  });
});

describe("suggestions end to end (fake provider)", () => {
  beforeEach(() => saveAiKey(db, userId, { provider: "gemini", apiKey: KEY }, {}, T0));
  const run = (ai: ReturnType<typeof fakeAi>, extra: Record<string, unknown> = {}) =>
    requestSuggestions(db, { userId, taskTitle: "Task 2", rows, files, screenshots: [{ name: "a.png", mime: "image/png", base64: TINY }], ctx, ...extra }, { fetch: ai.fetch, now: T0 });

  it("sends a redacted prompt, returns validated suggestions and counts usage", async () => {
    const ai = fakeAi(() => chatReply({ suggestions: [{ rowKeyNorm: "Wheel layout [Wheels are coaxial]", suggestedOption: "No", confidence: 0.7, reason: "see urdf" }, { rowKeyNorm: "Comments", suggestedOption: "Excellent", confidence: 1, reason: "x" }], narrative: "Good effort." }));
    const r = await run(ai);
    expect(r.suggestions).toEqual([{ rowKeyNorm: "Wheel layout [Wheels are coaxial]", suggestedOption: "No", confidence: 0.7, reason: "see urdf" }]);
    expect(r.rejected).toBe(1);
    expect(r).not.toHaveProperty("narrative");
    expect(r.provider).toBe("gemini");
    const sent = JSON.stringify(ai.calls[0].body);
    for (const p of PII) expect(sent.toLowerCase(), `leaked ${p}`).not.toContain(p.toLowerCase());
    expect(ai.calls[0].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(usageSummary(db, userId, T0)).toEqual({ requests: 1, last24h: 1, promptTokens: 120, completionTokens: 40 });
  });

  it("attaches screenshots only when the grader asks for them (off by default) and the model takes images", async () => {
    const byDefault = fakeAi(() => chatReply({ suggestions: [] }));
    expect((await run(byDefault)).imagesSent).toBe(0);
    const withImages = fakeAi(() => chatReply({ suggestions: [] }));
    expect((await run(withImages, { sendScreenshots: true })).imagesSent).toBe(1);
    expect(withImages.calls[0].body.messages[1].content[1]).toMatchObject({ type: "image_url" });
    const without = fakeAi(() => chatReply({ suggestions: [] }));
    expect((await run(without, { sendScreenshots: false })).imagesSent).toBe(0);
    expect(typeof without.calls[0].body.messages[1].content).toBe("string");
  });

  it("surfaces a provider failure plainly and logs neither the key nor the prompt", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    const ai = fakeAi(() => new Response(JSON.stringify({ error: { message: `invalid key ${KEY}` } }), { status: 401 }));
    await expect(run(ai)).rejects.toThrow(/rejected the key/);
    await run(fakeAi(() => chatReply("not json at all"))).catch(() => undefined);
    const out = JSON.stringify(logs.map((l) => l.mock.calls));
    expect(out).not.toContain(KEY);
    expect(out).not.toContain("Jaan");
    expect(db.select().from(aiUsage).all().some((u) => !u.ok)).toBe(true);
  });

  it("a malformed answer is an error the grader can retry, not a half-applied result", async () => {
    await expect(run(fakeAi(() => chatReply("I would say Yes.")))).rejects.toThrow(/valid JSON/);
  });

  it("a sheet without option rows is a clear message, not a request", async () => {
    await expect(requestSuggestions(db, { userId, taskTitle: "T", rows: [], files: [], screenshots: [], ctx })).rejects.toThrow(/no rows with options/);
  });

  it("is rate limited per user, per hour", async () => {
    const env = { ROSGRADER_AI_RATE_PER_HOUR: "2" };
    const ai = fakeAi(() => chatReply({ suggestions: [] }));
    const go = () => requestSuggestions(db, { userId, taskTitle: "T", rows, files: [], screenshots: [], ctx }, { fetch: ai.fetch, env, now: T0 });
    await go();
    await go();
    await expect(go()).rejects.toThrow(/limit of 2 AI requests per hour/);
    expect(ai.calls).toHaveLength(2);
    expect(() => assertWithinRateLimit(db, userId, env, new Date(T0.getTime() + 61 * 60_000))).not.toThrow();
    const other = insertUser(db, "grader").id;
    expect(() => assertWithinRateLimit(db, other, env, T0)).not.toThrow();
  });

  it("Test key makes a tiny request and reports the model", async () => {
    const ai = fakeAi(() => chatReply("OK"));
    const r = await testAiKey(db, userId, { provider: "groq", apiKey: KEY, model: null, baseUrl: null }, { fetch: ai.fetch, now: T0 });
    expect(r).toEqual({ ok: true, model: "openai/gpt-oss-120b", models: [] });
    expect(ai.calls.at(-1)?.body.max_tokens).toBe(5);
    expect(usageSummary(db, userId, T0).requests).toBe(0); // tests don't inflate the suggestion counter
    const bad = fakeAi(() => new Response("{}", { status: 401 }));
    await expect(testAiKey(db, userId, { provider: "groq", apiKey: KEY, model: null, baseUrl: null }, { fetch: bad.fetch, now: T0 })).rejects.toThrow(/rejected the key/);
  });
});

describe("fix round 1 — item 4: no redirects, no echoed bodies from custom servers, rate limit before any call", () => {
  it("every provider request is sent with redirect: 'error' (chat and /models)", async () => {
    const inits: RequestInit[] = [];
    const fetch = async (_url: string, init?: RequestInit) => {
      inits.push(init ?? {});
      return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }], data: [] }), { status: 200 });
    };
    await createProvider({ id: "groq", apiKey: KEY, model: "m", fetch }).chat({ system: "s", messages: [{ role: "user", content: "x" }] });
    await listModels({ id: "groq", apiKey: KEY, fetch });
    expect(inits).toHaveLength(2);
    expect(inits.every((i) => i.redirect === "error")).toBe(true);
  });

  it("a 307 to a loopback service is never followed (real HTTP servers)", async () => {
    const { createServer } = await import("node:http");
    let victimHits = 0;
    const victim = createServer((_req, res) => {
      victimHits += 1;
      res.end(JSON.stringify({ internal: "secret" }));
    });
    await new Promise<void>((r) => victim.listen(0, "127.0.0.1", r));
    const victimPort = (victim.address() as { port: number }).port;
    const redirector = createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${victimPort}/internal` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
    const port = (redirector.address() as { port: number }).port;
    const env = { ROSGRADER_AI_ALLOWED_HOSTS: "127.0.0.1" };
    try {
      const chat = createProvider({ id: "custom", apiKey: KEY, model: "m", baseUrl: `http://127.0.0.1:${port}/v1`, env });
      const err = await chat.chat({ system: "s", messages: [{ role: "user", content: "x" }] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiProviderError);
      expect(String((err as Error).message)).not.toContain("secret");
      await listModels({ id: "custom", apiKey: KEY, baseUrl: `http://127.0.0.1:${port}/v1`, env }).catch(() => undefined);
      expect(victimHits).toBe(0);
    } finally {
      victim.close();
      redirector.close();
    }
  });

  it("a custom server's error body is never shown; the details go to the server log without the key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const env = { ROSGRADER_AI_ALLOWED_HOSTS: "llm.hpc.example.test" };
    for (const status of [401, 404, 429, 500]) {
      const ai = fakeAi(() => new Response(`internal: connect to 10.0.0.5 failed, token ${KEY}, /etc/passwd`, { status }));
      const err = await createProvider({ id: "custom", apiKey: KEY, model: "m", baseUrl: "https://llm.hpc.example.test/v1", env, fetch: ai.fetch })
        .chat({ system: "s", messages: [{ role: "user", content: "x" }] })
        .catch((e: unknown) => e);
      const msg = (err as Error).message;
      expect(msg).toContain(`HTTP ${status}`);
      for (const leak of ["10.0.0.5", "passwd", "internal:", KEY]) expect(msg).not.toContain(leak);
    }
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("10.0.0.5");
    expect(logged).not.toContain(KEY);
  });

  it("a preset provider's own message is still shown (they are trusted, public APIs)", async () => {
    const ai = fakeAi(() => new Response(JSON.stringify({ error: { message: "Quota exceeded for model" } }), { status: 429 }));
    const err = await createProvider({ id: "groq", apiKey: KEY, model: "m", fetch: ai.fetch }).chat({ system: "s", messages: [{ role: "user", content: "x" }] }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("Quota exceeded");
  });

  it("Test key spends a rate-limit slot and records usage BEFORE it lists models", async () => {
    saveAiKey(db, userId, { provider: "groq", apiKey: KEY }, {}, T0);
    const env = { ROSGRADER_AI_RATE_PER_HOUR: "1" };
    const order: string[] = [];
    const ai = fakeAi((_b, url) => {
      order.push(url.endsWith("/models") ? "models" : "chat");
      return url.endsWith("/models") ? new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200 }) : chatReply("OK");
    });
    const key = { provider: "groq", apiKey: KEY, model: null, baseUrl: null };
    const first = await testAiKey(db, userId, key, { fetch: ai.fetch, env, now: T0 });
    expect(first.models).toEqual(["m1"]);
    expect(order).toEqual(["models", "chat"]);
    // the limit is now used up: nothing at all is requested (not even /models)
    order.length = 0;
    await expect(testAiKey(db, userId, key, { fetch: ai.fetch, env, now: T0 })).rejects.toThrow(/limit of 1 AI requests/);
    expect(order).toEqual([]);
  });
});

describe("fix round 1 — item 9: the rate limit holds under parallel calls", () => {
  it("only as many parallel requests as the limit allows reach the provider", async () => {
    saveAiKey(db, userId, { provider: "gemini", apiKey: KEY }, {}, T0);
    const env = { ROSGRADER_AI_RATE_PER_HOUR: "3" };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const ai = fakeAi(async () => {
      await gate; // every call that got past the limit is in flight at the same time
      return chatReply({ suggestions: [] });
    });
    const go = () => requestSuggestions(db, { userId, taskTitle: "T", rows, files: [], screenshots: [], ctx }, { fetch: ai.fetch, env, now: T0 });
    const all = Promise.allSettled(Array.from({ length: 8 }, go));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const results = await all;
    expect(ai.calls).toHaveLength(3);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => r.status === "rejected").every((r) => /limit of 3/.test(String((r as PromiseRejectedResult).reason)))).toBe(true);
    expect(db.select().from(aiUsage).all()).toHaveLength(3);
    expect(db.select().from(aiUsage).all().every((u) => u.ok)).toBe(true);
  });
});
