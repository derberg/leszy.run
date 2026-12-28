import { expect } from '@playwright/test'

/**
 * A screen that replaced another at the same address opens at its top. Playwright's toBeVisible (and
 * toContainText) pass for what is scrolled off the screen: a phone stayed at the footer after a long
 * form, its confirmation out of sight, with every test green.
 */
export async function opensAtTop(page, text) {
  await expect(page.getByText(text, { exact: true }).first()).toBeInViewport({ ratio: 1 })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(2)
}
