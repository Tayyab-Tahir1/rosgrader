/**
 * Synthetic Microsoft Entra (OpenID Connect) for the e2e run: the app's MS_AUTHORITY points here. Loopback only,
 * synthetic accounts only; the sign-in page is one field pre-filled from `login_hint`.
 * GET /_control/authorize-requests lists what the app sent; POST /_control/reset forgets it.
 */
import { FakeOidcProvider } from "../../src/lib/auth/microsoft/fake-provider";

const PORT = Number(process.env.E2E_OIDC_PORT ?? 3296);

async function main(): Promise<void> {
  const provider = await new FakeOidcProvider().start(PORT);
  console.log(`fake OIDC provider on ${provider.url} (issuer ${provider.authority})`);
  const stop = async () => {
    await provider.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
