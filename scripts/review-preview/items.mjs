// The contract between the collectors (emails.mjs, texts.mjs, screens.mjs) and the page
// (page.mjs). Every collector returns Item[]; the page draws them and never asks git or
// the filesystem anything except to copy the screenshot files it is given.
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * @typedef {'new'|'changed'|'removed'|'same'|'failed'|'unpreviewed'} Status
 *   new: no before; removed: no after; failed: a side threw (error set on that side);
 *   unpreviewed: something changed that the page cannot show (kind 'note').
 * @typedef {{ subject: string, text: string, html: string, error?: string }} EmailSide
 *   A builder that returns no subject (renderOrganizerMessage) gets subject ''.
 * @typedef {{ shots: { [viewport: string]: string }, error?: string }} ScreenSide
 *   viewport → absolute path of a PNG ('desktop', 'mobile').
 * @typedef {{ text: string, error?: string }} TextSide
 * @typedef {{
 *   id: string,            // stable across runs, e.g. 'email:orderConfirmationEmail/paid'
 *   group: 'E-mails'|'Pages'|'Documents'|'Not previewed',
 *   kind: 'email'|'screen'|'text'|'note',
 *   title: string,         // what a reviewer reads in the sidebar
 *   detail?: string,       // one line under the title: module/export, URL, file path
 *   status: Status,
 *   before: EmailSide|ScreenSide|TextSide|null,
 *   after: EmailSide|ScreenSide|TextSide|null,
 *   note?: string,         // plain text shown under the card (kind 'note': the whole message)
 * }} Item
 */

/** git in the repository root; returns stdout. Throws on a non-zero exit. */
export function git(...args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

/** Where the branch left origin/main: changes merged to main since then are not the branch's. */
export function mergeBase(ref = 'origin/main') {
  return git('merge-base', 'HEAD', ref).trim()
}

/** A NUL-separated list (git -z) as an array: paths come back as they are, never quoted. */
export function splitZ(out) {
  return String(out ?? '').split('\0').filter(Boolean)
}

/**
 * Files the branch changes against base, committed or not, plus untracked files. Repo-relative.
 * --no-renames: a renamed file is its old path (gone) and its new path (new), so both are
 * shown. -z: a path with a non-ASCII letter is listed as it is, not quoted in octal.
 */
export function changedFiles(base, root = ROOT) {
  const run = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const tracked = splitZ(run('diff', '--name-only', '--no-renames', '-z', base))
  const untracked = splitZ(run('ls-files', '--others', '--exclude-standard', '-z'))
  return [...new Set([...tracked, ...untracked])].sort()
}

/** The content of a repo-relative file at a commit, or null when it does not exist there. */
export function showAt(rev, path) {
  try {
    return execFileSync('git', ['-C', ROOT, 'show', `${rev}:${path}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}
