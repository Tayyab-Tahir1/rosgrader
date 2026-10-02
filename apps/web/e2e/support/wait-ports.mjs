// Between the two e2e runs (npm run test:e2e): the second reuses the first run's ports, so wait until Playwright has
// really stopped those servers. Fails with a clear message instead of a confusing "port already used".
import net from "node:net";

const PORTS = [Number(process.env.E2E_PORT ?? 3200), 3291, 3292, 3293, 3294, 3295, 3296];
const DEADLINE_MS = 60_000;

/** Something still answers on the port (IPv4 or IPv6 loopback): not free yet. */
const answers = (port, host) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(1000);
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
    socket.once("error", () => resolve(false));
  });
const free = async (port) => !(await answers(port, "127.0.0.1")) && !(await answers(port, "::1"));

const started = Date.now();
for (const port of PORTS) {
  while (!(await free(port))) {
    if (Date.now() - started > DEADLINE_MS) {
      console.error(`e2e: port ${port} is still in use ${DEADLINE_MS / 1000} s after the first run; stop whatever holds it, then run the Microsoft specs with: npx playwright test -c playwright.microsoft.config.ts`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}
