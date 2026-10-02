# Google service account (Sheets and Forms)

ROSGrader reads the grading forms and their response sheets and, once you are live, appends graded rows. It does
this as a **service account** — a robot identity that only sees what you share with it. Free; about 10 minutes. In
safe mode ([safe-mode.md](safe-mode.md)) the app reads only and writes to sheets listed in
`ROSGRADER_SAFE_SHEET_IDS`, so you can set this up before going live.

You do this once, signed in as **e.tayyab1024@gmail.com** (the owner of the `2026_grading_scripts` Drive folder).

## 1. Create the project and enable the APIs

1. <https://console.cloud.google.com/> → project picker → **New project** → name `rosgrader` → Create. Make sure
   the new project is selected.
2. **APIs & Services → Library**: search **Google Sheets API** → Enable. Search **Google Forms API** → Enable.
   (Drive API is not needed.)

## 2. Create the service account and its key

1. **IAM & Admin → Service Accounts → Create service account**: name `rosgrader`. Skip the optional "grant access"
   steps (it needs no project role) → Done.
2. Open it; copy its email, which looks like `rosgrader@<project-id>.iam.gserviceaccount.com`.
3. **Keys → Add key → Create new key → JSON → Create.** A `.json` file downloads. It is a password: treat it like
   one.

## 3. Put the key on newpc

From the Mac, in the folder where it downloaded (replace the file name):

```bash
scp ~/Downloads/rosgrader-*.json newpc:.config/rosgrader/google-sa.json
ssh newpc 'chmod 600 ~/.config/rosgrader/google-sa.json'
rm ~/Downloads/rosgrader-*.json          # no other copy; the repo's .gitignore also excludes google-sa*.json
```

## 4. Share your Drive items with the service account

In Google Drive, right-click the **`2026_grading_scripts`** folder → Share → paste the service-account email →
role **Editor** (the response sheets must accept appended rows; the forms only need to be readable) → uncheck
"Notify" → Share. Sharing the folder covers every form and sheet inside it. If a form or sheet lives elsewhere,
share that item the same way.

## 5. Tell ROSGrader where the key is

On newpc, edit `~/.config/rosgrader/env` and add one line (an **absolute** path; systemd does not expand `~`):

```
GOOGLE_SA_JSON=/home/<your-user>/.config/rosgrader/google-sa.json
```

Find the home path with `ssh newpc 'echo $HOME'`. Then `systemctl --user restart rosgrader-web`.

## 6. Check

Sign in as an admin → **Admin → Grading sheets → Import from Google Form** with a form in the shared folder, or open a task's settings and sync weights.
A spreadsheet or form that was not shared produces *"share the spreadsheet with the service account's email as
Editor"*; sharing it fixes that. A missing or unreadable key produces *"GOOGLE_SA_JSON is not configured"* /
a file error: check the path and `ls -l ~/.config/rosgrader/google-sa.json` (mode 600).

## Rotating or revoking

Service Accounts → the account → Keys → delete the key, create a new one, repeat step 3, restart the web unit. To cut
access entirely, remove the service account from the Drive folder's sharing list.
