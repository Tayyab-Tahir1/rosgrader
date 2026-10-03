# ROSGrader short link page

`index.html` is a tiny static page: the logo, the maker credit, an "install as an app" hint, and an immediate
redirect to the app (a meta refresh, a JavaScript `location.replace` fallback, and a visible link). The address is
the `APP_URL` constant; the meta refresh and the link carry the same URL, and `deploy/test/portability.test.mjs`
checks that all three match. To change the address, edit all three in `index.html` and run `npm run test:deploy`.

**Nothing is published yet.** Pick one of the two options below; the supervisor asks for approval before it goes
live. Both are free and need no server.

## Option 1: GitHub Pages (`https://tayyab-tahir1.github.io/rosgrader-link/`)

1. On GitHub, create a new **public** repository `rosgrader-link` under `Tayyab-Tahir1`, with no README, license or
   .gitignore (an empty repo).
2. On the Mac, from this repo's root:

   ```bash
   tmp=$(mktemp -d) && cp link-page/index.html "$tmp/" && cd "$tmp" &&
   git init -q -b main && git add index.html && git commit -qm "feat: ROSGrader short link page" &&
   git remote add origin git@github.com:Tayyab-Tahir1/rosgrader-link.git && git push -u origin main
   ```

3. In the new repo: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`,
   folder `/ (root)`, **Save**. Tick **Enforce HTTPS** once it is offered.
4. After a minute or two, open `https://tayyab-tahir1.github.io/rosgrader-link/`. It should jump straight to the app.
   Check with JavaScript off too (the meta refresh and the link still work).

Updating later: change `index.html` here, copy it into that repo, commit and push. Pages republishes on its own.

## Option 2: afraid.org (FreeDNS) web forwarding

FreeDNS can forward a free subdomain to a URL without hosting anything. The forward is a plain HTTP redirect, so
this page is not used at all (no logo or install hint); use it if a short, memorable name matters more.

1. Sign in at <https://freedns.afraid.org/> (create a free account if needed).
2. **Subdomains → Add**.
   - **Type:** `URL Forward` (sometimes listed as "Web forward").
   - **Subdomain:** e.g. `rosgrader`.
   - **Domain:** pick one of the shared public domains (e.g. `mooo.com`); read that domain's owner notes first.
   - **Destination:** `https://rosgrader.tail7ead09.ts.net/`
   - Solve the captcha and **Save**.
3. Wait a few minutes for DNS, then open `http://rosgrader.mooo.com/` (forwards on shared domains are often
   HTTP-only at the first hop; the destination is HTTPS).

## After the app moves

The app address stays the same when ROSGrader moves to another machine (its Tailscale node moves with it, see
`docs/runbooks/move-server.md`), so neither option needs changing then. Only a different tailnet name would.
