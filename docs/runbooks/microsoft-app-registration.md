# Register ROSGrader with Microsoft (for "Sign in with TalTech")

You do this once (about 10 minutes). Nothing here is secret except the **client secret** in step 5, which goes only
into newpc's settings file, never into chat or the repository.

## 1. Try inside TalTech's Microsoft tenant first (best)
1. Open **https://entra.microsoft.com** and sign in with your TalTech account.
2. Go to **Identity → Applications → App registrations → + New registration**.
   - If you don't see "New registration", or it says you lack permission, TalTech doesn't let users register apps.
     Go to section 3.
3. Fill in:
   - **Name:** `ROSGrader`
   - **Supported account types:** *Accounts in this organizational directory only (TalTech only — Single tenant)*
   - **Redirect URI:** platform **Web**, value `https://newpc.tail7ead09.ts.net:8443/login/microsoft/callback`
4. Press **Register**.

## 2. After registering
1. On the app's **Overview** page, note the **Application (client) ID** and **Directory (tenant) ID**. These are not
   secret; you can paste them in chat.
2. **Authentication** → under *Web → Redirect URIs* also add
   `https://rosgrader.tail7ead09.ts.net/login/microsoft/callback` (the permanent address from S13). Leave "Implicit
   grant" unticked. Save.
3. **API permissions:** keep only *Microsoft Graph → User.Read (delegated)*; that is the default. Add nothing else.
4. **Token configuration → + Add optional claim → ID token:** tick `email`, `upn` and `preferred_username`. Accept the
   prompt.
5. **Certificates & secrets → + New client secret:** description `rosgrader-newpc`, expiry **24 months**. **Copy the
   Value right away** (it is shown only once). Put it on newpc:
   ```
   ssh -t newpc 'nano ~/.config/rosgrader/env'
   ```
   and add these lines:
   ```
   MS_TENANT_ID=<Directory (tenant) ID>
   MS_CLIENT_ID=<Application (client) ID>
   MS_CLIENT_SECRET=<the Value you copied>
   ```
   Save (Ctrl+O, Enter) and exit (Ctrl+X). Tell the supervisor "registered"; don't paste the secret.
6. The first time you sign in through ROSGrader, Microsoft may ask you to **accept the permissions** ("View your basic
   profile"). If it says **"Need admin approval"**, TalTech requires IT to approve apps: see section 3, step 2.

## 3. If TalTech blocks it
1. Ask TalTech IT (helpdesk) to either register the app as above, or approve it. Suggested text:
   > Hello, I built ROSGrader, a grading tool for the course IAS0220 (used by the course's teaching assistants only,
   > invite-only). I would like to use "Sign in with Microsoft" (OpenID Connect, delegated User.Read only, sign-in and
   > basic profile — no mail, files or other data). Could you register a single-tenant app "ROSGrader" with redirect
   > URIs https://newpc.tail7ead09.ts.net:8443/login/microsoft/callback and
   > https://rosgrader.tail7ead09.ts.net/login/microsoft/callback, or grant admin consent to the one I registered?
   > Client ID: … Thank you, Tayyab Tahir.
2. While waiting, admins can still sign in with the paste-a-link fallback; graders wait for the app.

## Renewing the secret
Secrets expire (24 months). A month before, create a new one in the same place, replace `MS_CLIENT_SECRET` on the
server, then restart: `systemctl --user restart rosgrader-web`.
