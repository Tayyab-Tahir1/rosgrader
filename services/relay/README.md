# ROSGrader Uni-ID relay

Loopback-only Node 20 service that signs a person in to TalTech Moodle through the Microsoft SSO in a fresh headless
Google Chrome, relays number-match / push / TOTP to the web app, and returns the Moodle mobile web-service token
(`moodlemobile://token=…`, md5(wwwroot + passport) verified).

```bash
npm ci
npm run lint && npm run typecheck && npm test   # tests: synthetic Microsoft/Moodle pages in test/pages, no network
RELAY_SHARED_SECRET=… npm start                 # 127.0.0.1:7790
```

- API: `src/server.ts` · state machine: `src/driver.ts` · page recognition table: `src/selectors.ts`
- Operations, env vars, failure modes: [`docs/runbooks/relay-ops.md`](../../docs/runbooks/relay-ops.md)
- Live test with a real account: [`docs/runbooks/uniid-live-test.md`](../../docs/runbooks/uniid-live-test.md)
- `npm run e2e-stack` starts relay + fake Moodle + fake IdP for the web app's Playwright suite.
- `npm run probe` (supervisor only) prints what a real token can do — counts only, no personal data.
