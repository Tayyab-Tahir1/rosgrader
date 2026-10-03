# S24 brief — worker `rosgrader-s13-portability` — custom domain via Cloudflare Tunnel (v0.13)

**On hold (2026-10-03):** the user cancelled this for now. Their supervisor or TalTech IT will decide on a domain later. Until then only https://tinyurl.com/rosgrader is used.


## User decisions (2026-10-03)

**Goal:** a short, generic address that every user can open from the lab and from home, without Tailscale.

**Domain:**
- The user buys the domain at GoDaddy and moves its nameservers to a free Cloudflare account.
- A Cloudflare Tunnel connector (`cloudflared`) on newpc serves the app. No router or port forwarding is needed.
- The name is not chosen yet. Everything takes it as a setting. Supervisor advice: avoid "taltech" in it.

**Hard limits:**
- The purchase, the Cloudflare account and the Cloudflare login are the user's.
- You never touch newpc. The supervisor runs the newpc steps with the user's approval.

## Setup
- **Branch:** `s24-custom-domain`, from origin/main after the sign-out hotfix merges.
- **PR:** draft "S24: custom domain".
- **Rules:** same as S13.
  - TDD.
  - No merge, no force push, no AI trailers.
  - e2e only under the lock.
  - No clones.
  - install.sh and the default units stay byte-identical. The new unit is additive, as tailscaled was.
- **Migration:** none.

## Build
1. **`deploy/systemd/rosgrader-cloudflared.service`** (user unit, not enabled by default).
   - Runs `cloudflared tunnel run` with the tunnel token, read from a 0600 file in `~/.config/rosgrader/`. The token
     never appears in argv, the env file, or logs.
   - Hardened like the other units.
   - The binary comes from `~/.local/bin/cloudflared`.
2. **`rosgrader domain` CLI subcommands** (in `deploy/bin/rosgrader` or `rosgrader-move`, whichever stays under 800
   lines):
   - **`domain install`** downloads the official cloudflared release for linux-amd64 from
     `github.com/cloudflare/cloudflared/releases`. It verifies the checksum against Cloudflare's published SHA256 and
     installs to `~/.local/bin`. No sudo, no apt.
   - **`domain token`** reads the tunnel token from the tty without echo, then writes the 0600 file.
   - **`domain up <https://host>`**:
     - validates the URL;
     - enables and starts the unit;
     - switches `ROSGRADER_BASE_URL` in the env file without printing it;
     - restarts the web service;
     - checks `https://host/healthz` until it is ok.
   - **`domain status`** shows the unit state, the base URL, and a health probe.
   - **`domain down`** stops the unit and restores the previous BASE_URL, kept in a 0600 backup.
   - Ingress (host → `http://127.0.0.1:7810`) is configured in the Cloudflare dashboard, with a remotely-managed
     tunnel. Document that.
3. **Make the app correct behind the new host.**
   - Cookies, origin checks, CSP, invite links, email links, the PWA manifest and the relay callback must all follow
     `ROSGRADER_BASE_URL`. Test for leftover `ts.net` or hard-coded hosts.
   - Server actions' allowed origins: Next checks Origin against Host. Behind Cloudflare, Host is the custom domain,
     so confirm with a test that origin checks pass.
   - Trust `CF-Connecting-IP` for the client IP only when the request comes from 127.0.0.1 (cloudflared). This
     matters for rate limits and the audit.
   - `healthz` must keep working.
4. **Both addresses during the switch.** Keep `:8443` working (tailnet Funnel) until the user confirms the new
   domain. Document how to turn `:8443` off later. Never touch the Funnel `/` → 7788 mapping.
5. **Runbook `docs/runbooks/custom-domain.md`.** Write it for a non-expert, with screenshots described in words:
   1. GoDaddy: buy the domain.
   2. Cloudflare: sign up (free), Add site, copy the 2 nameservers.
   3. GoDaddy: My Products → DNS → Nameservers → Change → enter the Cloudflare ones.
   4. Wait for the domain to be "Active".
   5. Cloudflare Zero Trust → Networks → Tunnels → Create (cloudflared) → copy the token, and add the public hostname
      (e.g. `rosgrader.<domain>` → `http://localhost:7810`).
   6. On newpc: `rosgrader domain install`, `rosgrader domain token`, `rosgrader domain up https://rosgrader.<domain>`.
   7. Check, then optionally turn off `:8443`.

   Also cover the effects of the switch: everyone signs in again, and installed apps must be reinstalled from the new
   address.
6. **Link page:** update `link-page/` to take the new address. Keep its test.

## Definition of Done
- The full DoD, including test:deploy and test:release.
- A security-reviewer pass (token handling, the download verification, trusted proxy headers), with findings fixed.
- Reply to `rosgrader-v0-12-improvements` with the PR, sha, CI and tails.
