// Cold Vite dependency optimization can outlive Playwright's default 30s navigation budget.
// Use finite, explicit startup budgets: DOMContentLoaded for navigation, then wait for the app-owned ready selector.
export const HARNESS_NAVIGATION_TIMEOUT = 60_000
export const HARNESS_READY_TIMEOUT = 60_000

export async function gotoHarnessPage(page, url, readySelector) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: HARNESS_NAVIGATION_TIMEOUT })
  await page.waitForSelector(readySelector, { timeout: HARNESS_READY_TIMEOUT })
}
