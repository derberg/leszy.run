---
name: review-preview
description: Use when a change touches what a person reads or sees — an e-mail builder under supabase/functions/_shared (subject, text, HTML, wording), a public/ or admin frontend/ page or component, packages/ui, or a legal text (public/src/legal, docs/legal) — and before calling such a change done, or when someone asks what an e-mail or page looks like now versus before. Builds one local page with every changed e-mail, page and legal text of the branch, before and after, with the changes marked.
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
  the base commit, one on your checkout.
- **Documents**: changed `public/src/legal/*.js` and `docs/legal/**/*.md`.
- **Not previewed**: what changed but cannot be shown (an e-mail built inline in
  an edge function's `index.js`, the check-in SMS, UI files changed with no
  `--page`). The page lists them so nothing is silently skipped.

"Before" is where the branch left `origin/main`, so changes merged since are not
shown as yours. Run `git fetch origin` first.

## Run it

```bash
node scripts/review-preview.mjs --out <scratchpad>/review --serve 8777 \
  --page public:/events/<slug>/zapisy --page admin:/events
```

1. Read what you changed yourself first, and fix anything wrong.
2. Pick the pages the change affects. `public:` is the public app (port 3002
   in dev), `admin:` the admin panel. A page that needs a click first (a dialog,
   a step of the form) goes into a pages file instead:
   `--pages pages.json` with `[{ "name": "…", "app": "public", "path": "/…",
   "setup": "<scratchpad>/open-dialog.mjs" }]`, where the setup module exports
   `default async (page, { app, side }) => { … }` (Playwright `page`).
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
reviewed with `r`; a mark stays until a later run changes that item. Unchanged
e-mails of a changed module are folded behind a button.

Other flags: `--all-emails` shows every e-mail, changed or not (to show the user
an e-mail the branch did not change); `--no-emails`, `--no-screens`,
`--no-texts`; `--admin-api http://127.0.0.1:<port>` points the admin panel at a
backend other than port 3001 (the isolated stack of `frontend/e2e/stack.sh`);
`--base <ref>` compares with another commit; `--serve-only` serves an existing
`--out`.

## Samples

- A new e-mail builder (`export function …Email(` under `_shared/`) needs a
  fixture entry, or `node scripts/review-preview.mjs --check` fails, and CI runs
  it. A builder that is not an e-mail but has such a name goes on
  `NOT_BUILDERS` with its reason.
- To show a variant (a free order, a child's entry, a reminder) add a row with
  its own `id`, not a second fixture file.
- The data is invented and this repository is public: never a real runner,
  club, address or phone number.

## What it does not show exactly

- E-mails: the HTML as the builder returns it, without SendGrid's wrapper or a
  mail client's styling. Judge wording, structure and links here; a client's
  look only from a real send to the local capture server
  (`tests/registration/helpers/emailCaptureServer.js`).
- Pages: whatever data the dev server reads. The public app reads Supabase
  through the root `.env`, so a page backed by live data can differ between the
  two sides for reasons that are not the branch; the pixel diff then marks it.
  The admin panel needs a backend; without one its pages render empty states.
- A page whose route the base commit lacks renders what the old app renders
  there (usually its not-found page).
