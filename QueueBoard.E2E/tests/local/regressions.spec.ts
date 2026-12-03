// Regression tests for the findings of the independent QA passes (QA-1 … QA-6) and the critic's CR-6,
// plus hardening of the pending state now that unavailable buttons use aria-disabled instead of disabled.
import type { Locator, Page, Request, Route } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import {
  cellsOutsideViewport,
  cellsWithoutVisibleLabel,
  nonControlTabStops,
  rowsAreCards,
  sidewaysScrollers,
} from '../support/layout'
import {
  deferred,
  expectEmptyTicketCard,
  expectJournalMatches,
  expectTicketCard,
  isResetPost,
  isTicketPost,
  issueButton,
  issueViaUi,
  journalTable,
  openBoard,
  refreshButton,
  regularRadio,
  resetButton,
  type IssueResponse,
} from '../support/queue'

const focused = (locator: Locator) => locator.evaluate((el) => el === document.activeElement)
const activeElement = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement
    return el ? `${el.tagName} "${(el.textContent ?? '').trim().slice(0, 30)}"` : 'null'
  })

/** Holds the real POST (already committed by the server) until released. */
async function holdRoute(page: Page, pattern: string) {
  const committed = deferred()
  const release = deferred()
  await page.route(pattern, async (route: Route) => {
    const response = await route.fetch()
    committed.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  return { committed: committed.promise, release: () => release.resolve() }
}

function requests(page: Page, match: (r: Request) => boolean): Request[] {
  const seen: Request[] = []
  page.on('request', (r) => {
    if (match(r)) seen.push(r)
  })
  return seen
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test('API demoSessionId: present in GET/201/reset snapshots, unchanged by issues and refusals, new on every reset', async ({ request, api }) => {
  const s0 = await api.queue()
  expect(s0.demoSessionId).toMatch(/^\S+$/)
  expect((await api.queue()).demoSessionId).toBe(s0.demoSessionId)
  const issued = await api.issue('Currency')
  expect(issued.queue.demoSessionId).toBe(s0.demoSessionId)
  for (const body of ['{"serviceType":"FX"}', '', 'x'.repeat(5000)]) {
    expect((await request.post('/api/tickets', { data: body, headers: { 'Content-Type': 'application/json' } })).status()).toBeGreaterThanOrEqual(400)
  }
  expect((await api.queue()).demoSessionId).toBe(s0.demoSessionId)
  const seen = new Set([s0.demoSessionId])
  for (let i = 0; i < 5; i++) {
    const reset = await api.reset()
    expect(seen.has(reset.demoSessionId), 'every reset yields a new session id').toBe(false)
    seen.add(reset.demoSessionId)
    expect((await api.queue()).demoSessionId).toBe(reset.demoSessionId)
  }
})

test('QA-1 two contexts: after a foreign reset and an identical new B-001, my card says the demo was reset (no false personal ticket)', async ({ browser, diagnostics, baseURL }, testInfo) => {
  const contextA = await browser.newContext({ baseURL })
  const contextB = await browser.newContext({ baseURL })
  await diagnostics.watch(contextA)
  await diagnostics.watch(contextB)
  try {
    const a = await contextA.newPage()
    const b = await contextB.newPage()
    await openBoard(a)
    const mine = ((await issueViaUi(a, 'Currency')).body as IssueResponse).ticket
    expect(mine).toMatchObject({ number: 'B-001', windowId: '01', estimatedStartAt: '09:02' })

    // Another visitor resets and receives a ticket identical in number, service, window and start.
    await openBoard(b)
    await resetButton(b).click()
    await expect(b.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
    const theirs = ((await issueViaUi(b, 'Currency')).body as IssueResponse).ticket
    expect(theirs).toEqual(mine)
    await expectTicketCard(b, theirs)

    await refreshButton(a).click()
    await expect(a.getByText('Стан черги оновлено з сервера.')).toBeVisible()
    const card = a.getByRole('region', { name: 'Демо скинуто' })
    await expect(card).toContainText('Ваш талон більше не в черзі')
    await expect(card).toContainText('B-001')
    await expect(card).toContainText('талон із таким самим номером там, якщо є, — це вже інший талон')
    await expect(a.getByRole('region', { name: 'Талон видано' })).toHaveCount(0)
    await expect(a.getByText(/^Готово:/)).toHaveCount(0)
    await a.screenshot({ path: testInfo.outputPath('QA-1-after-foreign-reset-identical-B-001.png'), fullPage: true })

    // F5 clears the personal card entirely; B keeps its own ticket.
    await a.reload()
    await expectEmptyTicketCard(a)
    await expectTicketCard(b, theirs)
  } finally {
    await contextA.close()
    await contextB.close()
  }
})

test('QA-1 (UI-only, intercepted GET) ticket missing from a same-session journal shows "Талона немає в журналі"', async ({ page }) => {
  await openBoard(page)
  const mine = ((await issueViaUi(page, 'Currency')).body as IssueResponse).ticket
  // Artificial snapshot: same demo session, own ticket removed. Tests the UI state only.
  await page.route('**/api/queue', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.tickets = body.tickets.filter((t: { number: string }) => t.number !== mine.number)
    await route.fulfill({ response, json: body })
  })
  await refreshButton(page).click()
  const card = page.getByRole('region', { name: 'Талона немає в журналі' })
  await expect(card).toContainText('Талон не знайдено в поточній черзі')
  await expect(page.getByRole('region', { name: 'Талон видано' })).toHaveCount(0)
})

test('QA-2 keyboard focus stays on "Видати талон" and "Скинути демо" during and after the request; unavailable state is announced', async ({ page }, testInfo) => {
  await openBoard(page)
  const button = issueButton(page)

  // Issue with Enter; hold the response to inspect the pending state.
  const posts = requests(page, isTicketPost)
  const held = await holdRoute(page, '**/api/tickets')
  await button.focus()
  await page.keyboard.press('Enter')
  await held.committed
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(button).toBeDisabled() // Playwright treats aria-disabled as disabled
  await expect(button).toMatchAriaSnapshot('- button "Видати талон" [disabled]') // exposed as unavailable to AT
  expect(await focused(button), `focus during pending: ${await activeElement(page)}`).toBe(true)
  const opacity = await button.evaluate((el) => parseFloat(getComputedStyle(el).opacity))
  expect(opacity, 'visibly unavailable').toBeLessThan(1)
  held.release()
  await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
  await expect(button).not.toHaveAttribute('aria-disabled', 'true')
  await expect(button).toBeEnabled()
  expect(await focused(button), `focus after issue: ${await activeElement(page)}`).toBe(true)
  expect(posts).toHaveLength(1)
  await page.unrouteAll({ behavior: 'wait' })

  // Reset with Enter from the keyboard.
  const reset = resetButton(page)
  for (let i = 0; i < 20 && !(await focused(reset)); i++) await page.keyboard.press('Shift+Tab')
  expect(await focused(reset)).toBe(true)
  const resets = requests(page, isResetPost)
  const heldReset = await holdRoute(page, '**/api/demo/reset')
  await page.keyboard.press('Enter')
  await heldReset.committed
  await expect(reset).toHaveAttribute('aria-disabled', 'true')
  await expect(reset).toMatchAriaSnapshot('- button "Скинути демо" [disabled]')
  expect(await focused(reset), `focus during reset: ${await activeElement(page)}`).toBe(true)
  heldReset.release()
  await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
  await expect(reset).toBeEnabled()
  expect(await focused(reset), `focus after reset: ${await activeElement(page)}`).toBe(true)
  expect(resets).toHaveLength(1)
  await page.screenshot({ path: testInfo.outputPath('QA-2-focus-kept-on-reset.png') })
})

test('QA-2 hardening: while a POST is pending, Enter/Space/click on the issue button, Enter in a radio and reset activation send nothing', async ({ page, api }) => {
  await openBoard(page)
  const posts = requests(page, isTicketPost)
  const resets = requests(page, isResetPost)
  const held = await holdRoute(page, '**/api/tickets')
  await issueButton(page).focus()
  await page.keyboard.press('Enter')
  await held.committed

  // The button is still focusable and clickable at the DOM level now; every activation must be ignored.
  for (const key of ['Enter', 'Space', 'Enter', 'Space']) await page.keyboard.press(key)
  await issueButton(page).click({ force: true, clickCount: 3 })
  await issueButton(page).dispatchEvent('click')
  await regularRadio(page).focus()
  await page.keyboard.press('Enter') // implicit form submission
  await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit())
  await resetButton(page).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  await resetButton(page).click({ force: true })

  expect(posts, 'exactly one POST while pending').toHaveLength(1)
  expect(resets, 'no reset while an issue is pending').toHaveLength(0)
  expect((await api.queue()).tickets).toHaveLength(1)
  held.release()
  await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
  expect(posts).toHaveLength(1)
  expect(resets).toHaveLength(0)
  expect((await api.queue()).tickets.map((t) => t.number)).toEqual(['B-001'])
})

test('QA-3 at 390x844 the issue button and service choice are inside the first viewport without scrolling', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openBoard(page)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  for (const target of [issueButton(page), regularRadio(page), page.getByRole('radio', { name: /Валютна операція/ })]) {
    const box = await target.evaluate((el) => {
      const r = (el.closest('label') ?? el).getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    })
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom, 'fully inside the first 844 px').toBeLessThanOrEqual(844)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(390)
  }
  await page.screenshot({ path: testInfo.outputPath('QA-3-first-viewport-390x844.png') })
  // Issuing from the first viewport shows the result in the card right below the form.
  await issueButton(page).click()
  const card = page.getByRole('region', { name: 'Талон видано' })
  await expect(card).toContainText('B-001')
  await page.screenshot({ path: testInfo.outputPath('QA-3-after-issue-390x844.png') })
})

test('QA-4 at 390 px every journal and comparison cell is readable inside the viewport, labelled, with no inner sideways scroll', async ({ page, api }, testInfo) => {
  await api.issue('Currency')
  await api.issue('Regular')
  await api.issue('Currency')
  await page.setViewportSize({ width: 390, height: 844 })
  await openBoard(page)
  await expectJournalMatches(page, await api.queue())
  expect(await cellsOutsideViewport(page, journalTable(page))).toEqual([])
  expect(await journalTable(page).locator('tbody td[data-label]').count()).toBe(3 * 4)
  expect(await cellsWithoutVisibleLabel(journalTable(page))).toEqual([])
  expect(await sidewaysScrollers(page)).toEqual([])
  await journalTable(page).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('QA-4-journal-390.png'), fullPage: true })

  await page.getByRole('link', { name: 'Порівняння стратегій · C' }).click()
  const details = page.getByRole('table', { name: /Контроль розрахунку/ })
  const assignments = page.getByRole('table', { name: /Призначення кожного клієнта/ })
  await expect(assignments.locator('tbody tr')).toHaveCount(12)
  for (const table of [details, assignments]) {
    expect(await cellsOutsideViewport(page, table)).toEqual([])
    expect(await cellsWithoutVisibleLabel(table)).toEqual([])
  }
  // B columns are present and readable (they were hidden in a sideways scroll before).
  await expect(assignments.locator('tbody tr').last().getByRole('cell')).toHaveText(['Валютна', '№ 04', '11:00', '№ 01', '13:00'])
  await expect(details.getByRole('row', { name: /^B ·/ }).getByRole('cell')).toHaveText(['86 / 12 / 7:10', '48 / 8 / 6:00', '38 / 4 / 9:30', '13:00 / 10:00 / 13:00'])
  expect(await sidewaysScrollers(page)).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('QA-4-comparison-390.png'), fullPage: true })
})

test('QA-6 at 768x1024 every comparison and journal cell is inside the viewport, labelled, with no sideways scroll and no non-control Tab stop', async ({ page, api }, testInfo) => {
  await api.issue('Currency')
  await api.issue('Regular')
  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto('/#/comparison')
  const details = page.getByRole('table', { name: /Контроль розрахунку/ })
  const assignments = page.getByRole('table', { name: /Призначення кожного клієнта/ })
  await expect(assignments.locator('tbody tr')).toHaveCount(12)
  for (const table of [details, assignments]) {
    expect(await cellsOutsideViewport(page, table)).toEqual([])
    expect(await cellsWithoutVisibleLabel(table)).toEqual([])
  }
  // The column that was clipped at tablet widths ("Макс. всі / R / FX") is fully readable.
  await expect(details.getByRole('row', { name: /^A ·/ }).getByRole('cell').last()).toHaveText('11:00 / 11:00 / 11:00')
  await expect(details.getByRole('row', { name: /^B ·/ }).getByRole('cell').last()).toHaveText('13:00 / 10:00 / 13:00')
  const lastCell = details.getByRole('row', { name: /^B ·/ }).getByRole('cell').last()
  await lastCell.scrollIntoViewIfNeeded()
  await expect(lastCell).toBeInViewport({ ratio: 1 }) // fully visible once scrolled to vertically
  expect(await sidewaysScrollers(page)).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('QA-6-comparison-details-768.png') })
  await page.evaluate(() => window.scrollTo(0, 0))
  expect(await nonControlTabStops(page, 10)).toEqual([])

  await page.getByRole('link', { name: 'Табло черги' }).click()
  await expectJournalMatches(page, await api.queue())
  expect(await cellsOutsideViewport(page, journalTable(page))).toEqual([])
  expect(await sidewaysScrollers(page)).toEqual([])
  expect(await nonControlTabStops(page, 14)).toEqual([])
})

for (const vp of [
  { width: 721, cards: true },
  { width: 960, cards: true },
  { width: 961, cards: false },
]) {
  test(`QA-6 boundary ${vp.width}px: issue form first, ${vp.cards ? 'tables as labelled cards' : 'desktop table layout'}; every cell readable, no sideways scroll`, async ({ page, api }) => {
    await api.issue('Currency')
    await page.setViewportSize({ width: vp.width, height: 1024 })
    await openBoard(page)
    // Tile redesign: the action comes first at every width (left column on wide screens, on top below 1200 px).
    const formTop = await page.getByRole('region', { name: 'Видача талона' }).evaluate((el) => el.getBoundingClientRect().top)
    const windowsTop = await page.getByRole('region', { name: 'Вікна обслуговування' }).evaluate((el) => el.getBoundingClientRect().top)
    expect(formTop <= windowsTop + 1, 'issue form is never below the window cards').toBe(true)
    await expect(issueButton(page)).toBeInViewport({ ratio: 1 })
    expect(await rowsAreCards(journalTable(page))).toBe(vp.cards)
    expect(await cellsOutsideViewport(page, journalTable(page))).toEqual([])
    expect(await sidewaysScrollers(page)).toEqual([])

    await page.getByRole('link', { name: 'Порівняння стратегій · C' }).click()
    const details = page.getByRole('table', { name: /Контроль розрахунку/ })
    const assignments = page.getByRole('table', { name: /Призначення кожного клієнта/ })
    await expect(assignments.locator('tbody tr')).toHaveCount(12)
    for (const table of [details, assignments]) {
      expect(await rowsAreCards(table)).toBe(vp.cards)
      expect(await cellsOutsideViewport(page, table)).toEqual([])
      if (vp.cards) expect(await cellsWithoutVisibleLabel(table)).toEqual([])
    }
    expect(await sidewaysScrollers(page)).toEqual([])
  })
}

test('QA-5 the forecast caveat is inside the ticket card (desktop and 390 px)', async ({ page }, testInfo) => {
  await openBoard(page)
  await issueButton(page).click()
  const card = page.getByRole('region', { name: 'Талон видано' })
  await expect(card.getByText('Прогноз до початку операції, не гарантія.')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByText('Прогноз до початку операції, не гарантія.')).toBeInViewport()
  await card.screenshot({ path: testInfo.outputPath('QA-5-ticket-card-caveat-390.png') })
})

test.describe('unknown outcome then reset', () => {
  test.use({ strictDiagnostics: false }) // the aborted POST is expected

  test('CR-6 after an unknown outcome a successful reset restores "Видати талон", clears the unknown card, next issue is B-001', async ({ page, api }) => {
    await openBoard(page)
    await page.route('**/api/tickets', (route) => route.abort('failed'))
    await issueButton(page).click()
    await expect(page.getByRole('region', { name: 'Результат видачі невідомий' })).toBeVisible()
    await expect(issueButton(page)).toHaveText('Видати новий талон')
    await page.unrouteAll({ behavior: 'wait' })

    await resetButton(page).click()
    await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
    await expect(issueButton(page)).toHaveText('Видати талон')
    await expect(page.getByRole('region', { name: 'Результат видачі невідомий' })).toHaveCount(0)
    await expectEmptyTicketCard(page)
    await expect(page.getByText(/Видачу не підтверджено/)).toHaveCount(0)
    await issueButton(page).click()
    await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
    expect((await api.queue()).tickets.map((t) => t.number)).toEqual(['B-001'])
  })
})
