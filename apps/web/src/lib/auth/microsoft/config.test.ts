import { afterEach, describe, expect, it, vi } from "vitest";
import { microsoftConfig } from "./config";

const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    MS_TENANT_ID: TENANT,
    MS_CLIENT_ID: CLIENT,
    MS_CLIENT_SECRET: "s3cr3t-value",
    ROSGRADER_BASE_URL: "https://rosgrader.example.test/",
    ...overrides,
  } as NodeJS.ProcessEnv;
}

describe("microsoftConfig", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is on with tenant, client id, secret and base URL; Microsoft's tenant authority and our callback by default", () => {
    expect(microsoftConfig(env())).toEqual({
      tenantId: TENANT,
      clientId: CLIENT,
      clientSecret: "s3cr3t-value",
      issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`,
      redirectUri: "https://rosgrader.example.test/login/microsoft/callback",
      allowHttp: false,
    });
  });

  it.each(["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "ROSGRADER_BASE_URL"])("is off when %s is missing", (key) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(microsoftConfig(env({ [key]: undefined }))).toBeNull();
    expect(microsoftConfig(env({ [key]: "  " }))).toBeNull();
  });

  it("is off (with a warning naming the key, never its value) when the tenant or client id is not a GUID", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(microsoftConfig(env({ MS_TENANT_ID: "taltech.ee" }))).toBeNull();
    expect(microsoftConfig(env({ MS_CLIENT_ID: "not-a-guid" }))).toBeNull();
    expect(warn.mock.calls.flat().join(" ")).toMatch(/MS_TENANT_ID|MS_CLIENT_ID/);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("s3cr3t-value");
  });

  it("MS_AUTHORITY must be https; plain http only on loopback and never in production", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(microsoftConfig(env({ MS_AUTHORITY: `https://login.example.test/${TENANT}/v2.0/` }))?.issuer).toBe(`https://login.example.test/${TENANT}/v2.0`);
    expect(microsoftConfig(env({ MS_AUTHORITY: `http://127.0.0.1:3296/${TENANT}/v2.0` }))).toBeNull();
    expect(microsoftConfig(env({ NODE_ENV: "development", MS_AUTHORITY: `http://127.0.0.1:3296/${TENANT}/v2.0` }))).toMatchObject({ allowHttp: true, issuer: `http://127.0.0.1:3296/${TENANT}/v2.0` });
    expect(microsoftConfig(env({ NODE_ENV: "development", MS_AUTHORITY: `http://login.example.test/${TENANT}/v2.0` }))).toBeNull();
    expect(microsoftConfig(env({ MS_AUTHORITY: "not a url" }))).toBeNull();
  });
});
