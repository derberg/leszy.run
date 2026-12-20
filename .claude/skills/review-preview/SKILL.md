---
name: review-preview
description: Use when a change touches what a person reads or sees — an e-mail builder under supabase/functions/_shared (subject, text, HTML, wording), a public/, admin frontend/ or leszy-admin/ page or component, packages/ui, or a legal text (public/src/legal, docs/legal, docs/gdpr, the legal pages under public/src/pages) — and before calling such a change done, or when someone asks what an e-mail or page looks like now versus before. Builds one local page with every changed e-mail, page and legal text of the branch, before and after, with the changes marked.
---

# Review a branch's e-mails, pages and legal texts on one page

Nobody can judge an e-mail from the code that builds it, or a page from a JSX
diff. `scripts/review-preview.mjs` renders what the branch changes, before and
after, and lays it out on one page served on 127.0.0.1:

- **E-mails**: every pure builder under `supabase/functions/_shared/` runs with
  the invented samples in `scripts/review-preview/fixtures/emails.mjs`. The
  before side runs the base commit's code, the after side your working tree,
  uncommitted edits included. Nothing is sent.
- **Pages**: the pages you name with `--page`, screenshotted in the dark theme at
  1280 px and 390 px, from two Vite dev servers: one on a temporary worktree of
  the base commit, one on your checkout. Every review server has a deps cache of
  its own (`node_modules/.vite-review-*`, removed when the run ends), so it never
  disturbs an `npm run dev` already running in the same checkout. An app the base
  commit does not have (a new workspace) is shown as new, with the after side only;
  a server that cannot start fails only its own side of its own pages.
  Every shot sees the same wall clock (2027-01-15 11:00 UTC; timers still run),
  and the public app's cookie banner is preset as declined, using each side's own
  `POLICY_VERSION`, so it never covers a shot. A page left blank (Vite's
  "Outdated Optimize Dep", or an empty `#root`) is reloaded once, then reported
  as failed. The after side is shot twice: a page that does not render the same
  twice gets a note that its differences may not be the branch's.
- **Documents**: changed `public/src/legal/*.js` (the runner data information,
  the organizer agreement) and the Markdown under `docs/legal/` and `docs/gdpr/`
  (ROPA, DPIA, breach runbook, audits). A renamed file shows twice: removed under
  its old name, new under its new one. **The public legal pages are not here**:
  the privacy policy, regulamin, reklamacje and podmioty przetwarzające are JSX
  under `public/src/pages/`, so with no `--page` a change to them appears only as
  "UI files changed". When the branch touches one, pass it as a page:
  `--page public:/regulamin`, `--page public:/polityka-prywatnosci`,
  `--page public:/privacy-policy`, `--page public:/reklamacje`,
  `--page public:/podmioty-przetwarzajace`.
- **Not previewed**: what changed but cannot be shown (an e-mail built inline in
  an edge function's `index.js`, the check-in SMS, UI files changed with no
  `--page`). The page lists them so nothing is silently skipped.

"Before" is where the branch left `origin/main`, so changes merged since are not
shown as yours. Run `git fetch origin` first.

## Run it

```bash
node scripts/review-preview.mjs --out <scratchpad>/review-<branch> --serve 8777 \
  --page public:/events/<slug>/zapisy --page admin:/events
```

The scratchpad is shared by every agent of the session: name `--out` after your
branch (`<scratchpad>/review-<branch>`), never a bare `review`, or two agents
write over each other's page and screenshots.

1. Read what you changed yourself first, and fix anything wrong.
2. Pick the pages the change affects. `public:` is the public app (port 3002
   in dev), `admin:` the race timing panel (`frontend/`, backend on 3001),
   `leszy-admin:` the leszy.run admin (`leszy-admin/`: Kalendarz, Kluby; it calls
   `backend/src/adminServer.js` on 127.0.0.1:3004 and renders empty without it). A page that needs a click first (a dialog,
   a step of the form) goes into a pages file instead:
   `--pages pages.json` with `[{ "name": "…", "app": "public", "path": "/…",
   "setup": "open-dialog.mjs" }]`, where the setup module exports
   `default async (page, { app, side }) => { … }` (Playwright `page`). A relative
   `setup` path is relative to the pages file's directory, so keep the modules
   beside it. The same path may be listed more than once with different setups:
   each gets its own item and screenshots (ids `screen:<app>:<path>`, then `#2`,
   `#3` in the order listed).
3. Start it in the background (Bash `run_in_background`). It takes the port
   before it renders anything, so a busy port fails at once: pick another.
4. Wait for `serving http://127.0.0.1:8777/`, run `open http://127.0.0.1:8777/`,
   and give the user the URL.
5. Tell the user which items changed and what to look at, one line each. Quote a
   changed line when it is easy to miss.
6. After the next change, run the same command again without `--serve`, same
   `--out`; the running server shows the new page on reload.
7. Stop the server when the user is done.

The user steps through the items with Previous/Next or `j`/`k`, marks each
reviewed with `r`; a mark stays until a later run changes that item, and the
counter counts changed items only. Unchanged e-mails of a changed module are
folded behind a button at the end of their group. Each item opens with a
one-line summary of what changed (the first word changes, or the share of pixels
per viewport). In an e-mail the changed words are marked inside the rendered
HTML too; "Clean" shows it exactly as sent. Remote images and fonts are blocked
in the e-mail frame. A page whose change is under 1% of its pixels opens in the
diff overlay; "Jump to change" scrolls to the first changed row, and a click on
a screenshot toggles fit and 100%. A page taller than a browser canvas allows
(about 32,000 px) has no pixel diff and says so: compare it side by side. When nothing differs, the page still says so
(and replaces an older page in the same `--out`).

Other flags: `--all-emails` shows every e-mail, changed or not (to show the user
an e-mail the branch did not change); `--no-emails`, `--no-screens`,
`--no-texts`; `--admin-api http://127.0.0.1:<port>` points the admin panel at a
backend other than port 3001 (the isolated stack of `frontend/e2e/stack.sh`);
`--base <ref>` compares with another commit; `--serve-only` serves an existing
`--out`. The server answers only requests addressed to `127.0.0.1:<port>` or
`localhost:<port>`.

## Samples

- A new e-mail builder (`export [async] function …Email(` or `export const …Email =` under `_shared/`) needs a
  fixture entry, or `node scripts/review-preview.mjs --check` fails, and CI runs
  it. A builder that is not an e-mail but has such a name goes on
  `NOT_BUILDERS` with its reason.
- A builder the branch deletes shows as removed, also after its fixture row is
  deleted with it: the base commit's fixtures file is read too. A sample that was
  only dropped from the fixtures while its builder stays is shown with a note.
- To show a variant (a free order, a child's entry, a reminder) add a row with
  its own `id`, not a second fixture file.
- The data is invented and this repository is public: never a real runner,
  club, address or phone number.

## What it does not show exactly

- E-mails: the HTML as the builder returns it, without SendGrid's wrapper or a
  mail client's styling. Judge wording, structure and links here; a client's
  look only from a real send to the local capture server
  (`tests/registration/helpers/emailCaptureServer.js`).
- Pages: whatever data the dev server reads. Pages that list races read the
  gitignored manifests in `public/public/{kalendarz,listy,events}/`; run
  `npm run fetch-manifests` in `public/` first, or they render empty. The before
  side borrows this checkout's copies. The public app reads Supabase
  through the root `.env`, so a page backed by live data can differ between the
  two sides for reasons that are not the branch; the pixel diff then marks it.
  The admin panel needs a backend; without one its pages render empty states.
- A page whose route the base commit lacks renders what the old app renders
  there (usually its not-found page).
