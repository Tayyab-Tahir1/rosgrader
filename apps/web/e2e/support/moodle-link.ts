import { expect, request as playwrightRequest } from "@playwright/test";
import { RELAY_STACK } from "../../playwright.config";

const MOODLE = `http://127.0.0.1:${RELAY_STACK.moodle}`;
const IDP = `http://127.0.0.1:${RELAY_STACK.idp}`;
export const E2E_PASSWORD = "Synthetic-E2E-pass!";

/**
 * What an admin does by hand in the paste flow, done over HTTP against the synthetic stack: sign in to (fake) Moodle
 * through the (fake) Microsoft pages, then open the page's launch link and read the `moodlemobile://token=…` it answers.
 */
export async function moodleTokenLink(launch: string, email: string): Promise<string> {
  const api = await playwrightRequest.newContext();
  try {
    const toIdp = await api.get(`${MOODLE}/auth/oidc/`, { maxRedirects: 0 });
    const state = new URL(toIdp.headers()["location"]).searchParams.get("state")!;
    await api.post(`${IDP}/login`, { form: { state, loginfmt: email, passwd: E2E_PASSWORD }, maxRedirects: 0 });
    const back = await api.post(`${IDP}/kmsi`, { form: { state }, maxRedirects: 0 });
    await api.get(back.headers()["location"], { maxRedirects: 0 });
    const launched = await api.get(launch, { maxRedirects: 0 });
    const link = launched.headers()["location"] ?? "";
    expect(link).toMatch(/^moodlemobile:\/\/token=/);
    return link;
  } finally {
    await api.dispose();
  }
}
