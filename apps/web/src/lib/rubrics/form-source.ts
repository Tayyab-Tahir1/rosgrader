import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type FetchLike, fetchForm, type Rubric as ParsedForm } from "@/lib/google/form-parser";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Hermetic e2e seams are honoured only by the e2e dev server: an allowlist of NODE_ENV (development or test, exactly)
 * plus ROSGRADER_E2E=1 — a production build, a typo or a custom environment name never turns them on.
 */
export function isE2eSeamEnabled(env: Env = process.env): boolean {
  return (env.NODE_ENV === "development" || env.NODE_ENV === "test") && env.ROSGRADER_E2E === "1";
}

const FORM_ID = /^[A-Za-z0-9_-]{20,}$/;

function fixtureFor(env: Env, id: string): unknown | null {
  // A changed form for one e2e run: <E2E_DATA_DIR>/fake-forms/<id>.json
  if (env.E2E_DATA_DIR) {
    const override = path.join(env.E2E_DATA_DIR, "fake-forms", `${id}.json`);
    if (existsSync(override)) return (JSON.parse(readFileSync(override, "utf8")) as { fbPublicLoadData: unknown }).fbPublicLoadData;
  }
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "../../fixtures/forms");
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const fixture = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as { formId?: string; fbPublicLoadData: unknown };
    if (fixture.formId === id) return fixture.fbPublicLoadData;
  }
  return null;
}

/**
 * TEST ONLY — answers the (already normalised and host-checked) viewform URL with a synthetic form page built from
 * fixtures/forms. Never touches the network.
 */
export function fakeFormFetch(env: Env = process.env): FetchLike {
  return async (url) => {
    const id = /\/forms\/d\/e\/([^/]+)\/viewform$/.exec(new URL(url).pathname)?.[1] ?? "";
    const data = FORM_ID.test(id) ? fixtureFor(env, id) : null;
    if (data === null) return new Response("not found", { status: 404 });
    return new Response(`<html><script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(data)};</script></html>`, { status: 200 });
  };
}

/** How the app reads a public Google Form: the real fetch, or the synthetic one in the hermetic e2e run only. */
export function formFetcher(env: Env = process.env): (url: string) => Promise<ParsedForm> {
  if (isE2eSeamEnabled(env) && env.E2E_FAKE_FORMS === "1") {
    const fake = fakeFormFetch(env);
    return (url) => fetchForm(url, fake);
  }
  return (url) => fetchForm(url);
}
