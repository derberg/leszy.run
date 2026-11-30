// Helper for exploring the admin panel by hand or by an agent (the
// exploring-admin-ui skill): a browser on the isolated stack that records, at
// each `snap`, a screenshot and the page's accessibility tree, and collects
// console errors and failed API calls throughout.
//
//   import { explore } from '<repo>/frontend/e2e/lib/explore.js'
//   const x = await explore('chip-tie')            // output: /tmp/e2e-admin-stack/explore/chip-tie/
//   await x.page.goto('/events/<id>/results'); await x.snap('results')
//   ...
//   await x.close()                                  // prints errors and the files written
//
// Output goes outside the repository: screenshots show the app's data.
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const BASE = process.env.ADMIN_E2E_URL ?? 'http://localhost:3072'
const OUT_ROOT = process.env.E2E_EXPLORE_DIR ?? '/tmp/e2e-admin-stack/explore'

export async function explore(name, { width = 1440, height = 900 } = {}) {
  const dir = path.join(OUT_ROOT, name)
  await mkdir(dir, { recursive: true })
  const browser = await chromium.launch()
  const page = await browser.newPage({ baseURL: BASE, viewport: { width, height } })
  const problems = []
  const files = []
  let n = 0

  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`))
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/')) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)
  })

  return {
    page,
    dir,
    /** Screenshot + accessibility tree of the current page. Returns the tree. */
    async snap(label) {
      const base = path.join(dir, `${String(++n).padStart(2, '0')}-${label}`)
      await page.screenshot({ path: `${base}.png`, fullPage: true })
      const tree = await page.locator('body').ariaSnapshot()
      await writeFile(`${base}.aria.yml`, tree)
      files.push(`${base}.png`, `${base}.aria.yml`)
      return tree
    },
    problems,
    async close() {
      await browser.close()
      console.log(JSON.stringify({ dir, files, problems }, null, 2))
    },
  }
}
