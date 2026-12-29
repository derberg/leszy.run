#!/usr/bin/env node
// PreToolUse hook for Bash: denies `gh pr merge` on a pull request of this repo
// that has no review recorded for its newest commit (scripts/review-gate.mjs).
//
// It denies only when it knows which pull request is meant. A number held in a
// shell variable, another repository, or a failed GitHub call lets the command
// through: the `review-gate` check on the pull request covers those, and the
// daily pipeline merges its calendar pull request from a variable.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkReview, fetchPullRequest } from '../../scripts/review-gate.mjs'

const MERGE = /(?:^|[;&|(\n]|\b(?:then|do|else)\s)\s*gh\s+pr\s+merge\b([^;&|)\n]*)/g
const FLAGS_WITH_VALUE = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit'])

// The merges in a shell command: { target, dir }. target is null for the pull
// request of the current branch, dir is null for the session's directory. A
// merge whose target or directory cannot be read from the text is left out.
export function mergesIn(command) {
  const merges = []
  for (const match of command.matchAll(MERGE)) {
    const args = match[1].trim().split(/\s+/).filter(Boolean).map((a) => a.replace(/^["']|["']$/g, ''))
    if (args.some((a) => /^(-R|--repo|--help|-h|--disable-auto)\b/.test(a))) continue

    let target = null
    for (let i = 0; i < args.length; i++) {
      if (FLAGS_WITH_VALUE.has(args[i])) i++
      else if (/^\d*>/.test(args[i])) break
      else if (!args[i].startsWith('-')) { target = args[i]; break }
    }
    const cd = [...command.slice(0, match.index).matchAll(/\bcd\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g)].at(-1)
    const dir = cd ? cd[1].replace(/^["']|["']$/g, '') : null
    if (/[$`]/.test(target || '') || /[$`~]/.test(dir || '')) continue
    merges.push({ target, dir })
  }
  return merges
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const commonDir = (cwd) => path.resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir'))

function prNumber(target, cwd) {
  if (/^\d+$/.test(target || '')) return target
  const args = ['pr', 'view', ...(target ? [target] : []), '--json', 'number', '-q', '.number']
  return execFileSync('gh', args, { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function main() {
  const payload = JSON.parse(readFileSync(0, 'utf8'))
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const { target, dir } of mergesIn(payload.tool_input?.command || '')) {
    let result
    try {
      const cwd = path.resolve(payload.cwd || process.cwd(), dir || '.')
      if (commonDir(cwd) !== commonDir(here)) continue
      const number = prNumber(target, cwd)
      result = { number, ...checkReview(fetchPullRequest(number, { cwd })) }
    } catch {
      continue
    }
    if (result.ok) continue
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `PR #${result.number} is not ready to merge. ${result.message}`,
      },
    }))
    return
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
