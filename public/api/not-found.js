// Every address with no static file, no other rewrite and no SPA route (vercel.json sends
// them here last): a real 404 with the noindex shell. Before, the catch-all rewrite gave
// any made-up address the shell at HTTP 200, a soft 404 for Google.
//
// The SPA's routes are listed in vercel.json's rewrites to /index.html (the routes of
// src/App.jsx); a new top-level route must be added there or it answers 404 here, though
// the app still renders it.
//
// Imports by relative path only (see api/event.js).
import { readFileSync } from 'node:fs'
import { sendNotFound } from '../src/lib/notFoundPage.js'

const SHELL_URL = new URL('../dist/index.html', import.meta.url)

let shell = null

export default function handler(req, res) {
  shell ??= readFileSync(SHELL_URL, 'utf8')
  sendNotFound(res, shell)
}
