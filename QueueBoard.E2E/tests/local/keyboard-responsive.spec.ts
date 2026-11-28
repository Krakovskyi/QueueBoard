// T09 / T13.4 — keyboard-only path, visible focus, accessible names, no horizontal scroll; 390x844 and 1440x900.
// Happy path: zero page errors, zero console errors, zero failed requests (enforced by the diagnostics fixture).
import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import {
  currencyRadio,
  expectEmptyTicketCard,
  expectJournalMatches,
  expectTicketCard,
  isResetPost,
  isTicketPost,
  issueButton,
  openBoard,
  regularRadio,
  resetButton,
  type IssueResponse,
} from '../support/queue'

const VIEWPORTS = [
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'desktop-1440', width: 1440, height: 900 },
] as const

async function isFocused(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => el === document.activeElement)
}

/** Presses Tab (or Shift+Tab) until the target has focus; fails after `max` presses. */
async function tabTo(page: Page, target: Locator, { back = false, max = 40 } = {}): Promise<number> {
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    if (await isFocused(target)) return i
  }
  throw new Error(`could not reach ${target} with ${back ? 'Shift+Tab' : 'Tab'} in ${max} presses`)
}

/** The focused element (or its option label for radios) draws a visible outline. */
async function expectVisibleFocus(page: Page): Promise<void> {
  const ring = await page.evaluate(() => {
    let el: Element | null = document.activeElement
    for (let depth = 0; el && depth < 3; depth++, el = el.parentElement) {
      const s = getComputedStyle(el)
      if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) return `${el.tagName} outline ${s.outlineWidth} ${s.outlineStyle}`
      if (s.boxShadow && s.boxShadow !== 'none') return `${el.tagName} box-shadow`
    }
    return null
  })
  expect(ring, 'focused element has a visible focus indicator').not.toBeNull()
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
  expect(m.scrollWidth, `scrollWidth ${m.scrollWidth} <= innerWidth ${m.innerWidth}`).toBeLessThanOrEqual(m.innerWidth)
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

for (const vp of VIEWPORTS) {
  test(`T13.4 keyboard-only: select service, issue, reset, switch tabs; visible focus; no horizontal scroll @${vp.name}`, async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await openBoard(page)
    await expectNoHorizontalScroll(page)

    // Accessible names of the main controls.
    await expect(page.getByRole('link', { name: 'Перейти до змісту' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Оновити', exact: true })).toBeVisible()
    await expect(resetButton(page)).toBeVisible()
    await expect(issueButton(page)).toBeVisible()
    await expect(page.getByRole('group', { name: 'Послуга' })).toBeVisible()
    await expect(regularRadio(page)).toBeVisible()
    await expect(currencyRadio(page)).toBeVisible()

    // Tab into the radio group (lands on the checked FX option), arrows switch, Space keeps the selection.
    await tabTo(page, currencyRadio(page))
    await expectVisibleFocus(page)
    await page.keyboard.press('ArrowUp')
    await expect(regularRadio(page)).toBeChecked()
    expect(await isFocused(regularRadio(page))).toBe(true)
    await page.keyboard.press('Space')
    await expect(regularRadio(page)).toBeChecked()
    await expectVisibleFocus(page)

    // Tab to the issue button, Enter issues a Regular ticket.
    await tabTo(page, issueButton(page))
    await expectVisibleFocus(page)
    let post = page.waitForRequest(isTicketPost)
    let res = page.waitForResponse((r) => isTicketPost(r.request()))
    await page.keyboard.press('Enter')
    expect((await post).postDataJSON()).toEqual({ serviceType: 'Regular' })
    const first = (await (await res).json()) as IssueResponse
    expect(first.ticket).toMatchObject({ number: 'B-001', serviceType: 'Regular', windowId: '01' })
    await expectTicketCard(page, first.ticket)
    await expect(page.getByRole('status').filter({ hasText: 'Готово: B-001' })).toBeVisible()

    // Back to the group, ArrowDown selects FX, Tab to the button, Space issues.
    await tabTo(page, regularRadio(page), { back: true })
    await page.keyboard.press('ArrowDown')
    await expect(currencyRadio(page)).toBeChecked()
    await tabTo(page, issueButton(page))
    post = page.waitForRequest(isTicketPost)
    res = page.waitForResponse((r) => isTicketPost(r.request()))
    await page.keyboard.press('Space')
    expect((await post).postDataJSON()).toEqual({ serviceType: 'Currency' })
    const second = (await (await res).json()) as IssueResponse
    expect(second.ticket).toMatchObject({ number: 'B-002', serviceType: 'Currency', windowId: '01', estimatedWaitMinutes: 5 })
    await expectTicketCard(page, second.ticket)
    await expectJournalMatches(page, await api.queue())
    await expectNoHorizontalScroll(page)
    await page.screenshot({ path: testInfo.outputPath(`T13.4-board-${vp.name}.png`), fullPage: true })

    // Shift+Tab back to "Скинути демо", Enter resets.
    await tabTo(page, resetButton(page), { back: true })
    await expectVisibleFocus(page)
    const reset = page.waitForRequest(isResetPost)
    await page.keyboard.press('Enter')
    await reset
    await expect(page.getByText(/Демо скинуто/)).toBeVisible()
    await expectEmptyTicketCard(page)

    // Shift+Tab to the comparison tab, Enter switches route; then back to the board tab.
    const comparisonTab = page.getByRole('link', { name: 'Порівняння стратегій · C' })
    await tabTo(page, comparisonTab, { back: true })
    await expectVisibleFocus(page)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/comparison$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')
    await expect(page.getByRole('table', { name: /Призначення кожного клієнта/ }).locator('tbody tr')).toHaveCount(12)
    await expectNoHorizontalScroll(page)
    await page.screenshot({ path: testInfo.outputPath(`T13.4-comparison-${vp.name}.png`), fullPage: true })

    const boardTab = page.getByRole('link', { name: 'Табло черги' })
    await tabTo(page, boardTab, { back: true })
    await expectVisibleFocus(page)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Стан черги')
    await expectNoHorizontalScroll(page)
  })
}
