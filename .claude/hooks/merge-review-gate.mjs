#!/usr/bin/env node
// PreToolUse hook for Bash: denies `gh pr merge` on a pull request of this repo
// that has no review recorded for its newest commit (scripts/review-gate.mjs).
//
// It denies only when it knows which pull request is meant. A number held in a
// shell variable, another repository, or a failed GitHub call lets the command
// through: the `review-gate` check on the pull request covers those, and the
// daily pipeline merges its calendar pull request from a variable.
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkReview, fetchPullRequest } from '../../scripts/review-gate.mjs'

const FLAGS_WITH_VALUE = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit'])
// Words that can stand before a command without changing which command it is.
const PREFIX = /^(then|do|else|if|while|until|!|\{|time|env|command|[A-Za-z_]\w*=.*)$/s

// The simple commands in a shell command line, each as its list of words.
// Enough of the grammar to tell a command from quoted text: quotes, escapes,
// comments and heredocs. A word keeps `$` and backticks as written.
export function simpleCommands(line) {
  const text = line
    .replace(/<<-?\s*(["']?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|\)|$)/g, '$3')
    .replace(/\\\n/g, ' ')
  const commands = [[]]
  let word = null
  const endWord = () => { if (word !== null) commands.at(-1).push(word); word = null }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "'" || c === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1
      word = (word ?? '') + text.slice(i + 1, end)
      i = end
    } else if (c === '\\') {
      word = (word ?? '') + (text[++i] ?? '')
    } else if (c === '#' && word === null) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
      word = (word ?? '') + c // 2>&1 and &>file
    } else if (/[;&|()\n]/.test(c)) {
      endWord()
      commands.push([])
    } else if (/\s/.test(c)) {
      endWord()
    } else {
      word = (word ?? '') + c
    }
  }
  endWord()
  return commands.filter((words) => words.length)
}

// The merges in a shell command: { target, dir }. target is null for the pull
// request of the current branch, dir is null for the session's directory. A
// merge whose target, directory or repository cannot be read from the text is
// left out.
export function mergesIn(command) {
  if (!command.includes('merge') || /\bGH_REPO=/.test(command)) return []
  const merges = []
  let dir = null
  for (const words of simpleCommands(command)) {
    while (words.length && PREFIX.test(words[0])) words.shift()
    if (words[0] === 'cd') {
      dir = path.join(path.isAbsolute(words[1] || '') ? '' : dir || '', words[1] || '~')
      continue
    }
    if (words.slice(0, 3).join(' ') !== 'gh pr merge') continue

    const args = words.slice(3)
    if (args.some((a) => /^(-R|--repo|--help$|-h$|--disable-auto$)/.test(a))) continue
    let target = null
    for (let i = 0; i < args.length && target === null; i++) {
      if (FLAGS_WITH_VALUE.has(args[i])) i++
      else if (!/^(-|\d*[<>]|&>)/.test(args[i])) target = args[i]
    }
    if (/[$`]|^https?:/.test(target || '') || /[$`~]/.test(dir || '')) continue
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

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
