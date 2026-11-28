// T13.5 — exploratory attempts to break the local demo, chosen from what the UI does:
//   1. another visitor resets while my POST is pending;
//   2. F5 while my POST is pending;
//   3. rapid tab switching board <-> comparison;
//   4. a 200-row journal on a 390 px screen.
import type { Page, Request } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { cellsOutsideViewport } from '../support/layout'
import {
  deferred,
  expectEmptyTicketCard,
  expectJournalMatches,
  isTicketPost,
  issueButton,
  journalTable,
  openBoard,
  refreshButton,
} from '../support/queue'

function ticketPosts(page: Page): Request[] {
  const posts: Request[] = []
  page.on('request', (r) => {
    if (isTicketPost(r)) posts.push(r)
  })
  return posts
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test('T13.5-X1 reset by another visitor while my POST is pending: my card is honest about the reset after refresh', async ({ page, api }) => {
  await openBoard(page)
  const committed = deferred()
  const release = deferred()
  await page.route('**/api/tickets', async (route) => {
    const response = await route.fetch()
    committed.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  await issueButton(page).click()
  await committed.promise
  await api.reset() // someone else resets the shared demo
  release.resolve()

  // The 201 arrives after the reset; its snapshot still belongs to the old demo session.
  await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
  await refreshButton(page).click()
  await expect(journalTable(page).locator('tbody tr')).toHaveText(['Виданих талонів поки немає.'])
  const stale = page.getByRole('region', { name: 'Демо скинуто' })
  await expect(stale).toContainText('Ваш талон більше не в черзі')
  await expect(stale).toContainText('B-001')
  await expect(page.getByRole('region', { name: 'Талон видано' })).toHaveCount(0)
  await expect(page.getByText(/^Готово:/)).toHaveCount(0)
})

test.describe('cancelled requests are expected here', () => {
  test.use({ strictDiagnostics: false })

  test('T13.5-X2 F5 while my POST is pending: journal restored from GET, no personal card, no re-sent POST', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    const committed = deferred()
    await page.route('**/api/tickets', async (route) => {
      const response = await route.fetch()
      committed.resolve()
      // Hold the response; the page reloads before it would arrive.
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      await route.fulfill({ response }).catch(() => undefined)
    })
    await issueButton(page).click()
    await committed.promise
    // Keep the handler registered: removing it would let Playwright continue the paused request to the server.
    const posts = ticketPosts(page) // the pending POST was emitted before this point
    await page.reload()
    await expect(issueButton(page)).toBeEnabled()

    const server = await api.queue()
    expect(server.tickets.map((t) => t.number)).toEqual(['B-001'])
    await expectJournalMatches(page, server)
    await expectEmptyTicketCard(page)
    await expect(issueButton(page)).toHaveText('Видати талон')
    expect(posts, 'reload must not resend the POST').toHaveLength(0)
    expect((await api.queue()).tickets).toHaveLength(1)
    expect(diagnostics.failedRequests.filter((f) => f.includes('/api/tickets'))).toEqual([expect.stringContaining('net::ERR_ABORTED')])
    expect(diagnostics.pageErrors).toEqual([])
  })

  test('T13.5-X3 rapid tab switching (20 clicks): no page error, no mutation, consistent final screens', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueButton(page).click()
    await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
    const before = await api.queue()
    const mutations: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET') mutations.push(`${r.method()} ${r.url()}`)
    })

    const board = page.getByRole('link', { name: 'Табло черги' })
    const comparison = page.getByRole('link', { name: 'Порівняння стратегій · C' })
    for (let i = 0; i < 10; i++) {
      await comparison.click()
      await board.click()
    }
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Стан черги')
    await expectJournalMatches(page, before)
    await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('B-001')
    await comparison.click()
    await expect(page.getByRole('region', { name: 'Середнє очікування · всі 12' })).toContainText('7:20')

    expect(mutations).toEqual([])
    expect(await api.queue()).toEqual(before)
    expect(diagnostics.pageErrors).toEqual([])
    // Only cancellations of superseded reads are acceptable failures here.
    const unexpected = diagnostics.failedRequests.filter((f) => !/GET .*\/api\/(comparison|queue) -> net::ERR_ABORTED/.test(f))
    expect(unexpected).toEqual([])
    test.info().annotations.push({ type: 'cancelled reads', description: String(diagnostics.failedRequests.length) })
  })
})

test('T13.5-X4 200-row journal on a 390 px screen: no horizontal page scroll, every row readable without inner scrolling', async ({ page, api }, testInfo) => {
  test.setTimeout(90_000)
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all(Array.from({ length: 20 }, (_, i) => api.issue(i % 3 === 0 ? 'Currency' : 'Regular')))
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await openBoard(page)
  const server = await api.queue()
  expect(server.tickets).toHaveLength(200)
  await expectJournalMatches(page, server)
  const m = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
  expect(m.scrollWidth).toBeLessThanOrEqual(m.innerWidth)
  expect(await cellsOutsideViewport(page, journalTable(page))).toEqual([])
  await journalTable(page).locator('tbody tr').last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('X4-journal-200-mobile-390.png') })
})
