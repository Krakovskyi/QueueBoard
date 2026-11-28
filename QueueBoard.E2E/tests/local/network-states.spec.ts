// T09 / T13.3 — pending, unknown outcome, network failure, explicit refusals. Local only.
// Interception (page.route) controls timing or injects failures; route.fetch() sends the real POST to the
// real server. Cases that fulfil an artificial response are labelled as such: they test the UI, not the server.
import type { Page, Request, Route } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import {
  deferred,
  expectEmptyTicketCard,
  expectJournalMatches,
  expectTicketCard,
  expectWindowsMatch,
  isTicketPost,
  issueButton,
  journalTable,
  openBoard,
  resetButton,
  type IssueResponse,
  type QueueSnapshot,
} from '../support/queue'

const unknownCard = (page: Page) => page.getByRole('region', { name: 'Результат видачі невідомий' })
const issuedCard = (page: Page) => page.getByRole('region', { name: 'Талон видано' })

function countTicketPosts(page: Page): Request[] {
  const posts: Request[] = []
  page.on('request', (r) => {
    if (isTicketPost(r)) posts.push(r)
  })
  return posts
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test.describe('pending request (real POST, delayed response)', () => {
  test('T09/T13.3 rapid double click and repeated Enter send exactly one POST while pending; issue and reset disabled; correct completion', async ({ page, api }) => {
    await openBoard(page)
    const posts = countTicketPosts(page)

    for (const [phase, expectedNumber] of [['double-click', 'B-001'], ['repeated-enter', 'B-002']] as const) {
      const committed = deferred<number>()
      const release = deferred()
      await page.route('**/api/tickets', async (route: Route) => {
        const response = await route.fetch() // the real server handles the POST now
        committed.resolve(response.status())
        await release.promise
        await route.fulfill({ response })
      })
      const before = posts.length

      if (phase === 'double-click') {
        await issueButton(page).click({ clickCount: 2, delay: 0 })
      } else {
        await issueButton(page).focus()
        for (let i = 0; i < 4; i++) await page.keyboard.press('Enter')
      }

      // Pending: server already committed, UI keeps the request pending and blocks issue + reset.
      expect(await committed.promise).toBe(201)
      await expect(page.getByText('Видаємо талон… Зачекайте на відповідь сервера.')).toBeVisible()
      await expect(issueButton(page)).toBeDisabled()
      await expect(resetButton(page)).toBeDisabled()
      // Further attempts while pending are ignored.
      await issueButton(page).click({ force: true, clickCount: 2 })
      await page.keyboard.press('Enter')
      expect(posts.length - before, `${phase}: POSTs while pending`).toBe(1)
      const serverDuringPending = await api.queue()
      expect(serverDuringPending.tickets.at(-1)?.number).toBe(expectedNumber)

      release.resolve()
      await expect(issuedCard(page)).toContainText(expectedNumber)
      await expect(issueButton(page)).toBeEnabled()
      await expect(resetButton(page)).toBeEnabled()
      expect(posts.length - before, `${phase}: POSTs in total`).toBe(1)
      await page.unrouteAll({ behavior: 'wait' })
    }

    const server = await api.queue()
    expect(server.tickets.map((t) => t.number)).toEqual(['B-001', 'B-002'])
    await expectJournalMatches(page, server)
    expect(posts).toHaveLength(2)
  })
})

test.describe('unknown outcome and explicit refusals', () => {
  test.use({ strictDiagnostics: false }) // expected failed/aborted requests are asserted per test

  test('T09/T13.3 response held >= 35 s after the server committed: unknown outcome after the 30 s client timeout, no automatic retry, honest status, journal refreshed', async ({ page, api, diagnostics }) => {
    test.setTimeout(120_000)
    await openBoard(page)
    const posts = countTicketPosts(page)
    const handlerDone = deferred<string>()
    let committedAfterMs = -1

    await page.route('**/api/tickets', async (route: Route) => {
      const started = Date.now()
      const response = await route.fetch() // real POST: the server commits B-001 immediately
      committedAfterMs = Date.now() - started
      // Intentional hold beyond the 30 s client timeout (the only fixed wait in the suite).
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 35_000 - (Date.now() - started))))
      try {
        await route.fulfill({ response })
        handlerDone.resolve('late response delivered')
      } catch (error) {
        handlerDone.resolve(`late response not deliverable: ${String(error).split('\n')[0]}`)
      }
    })

    const t0 = Date.now()
    await issueButton(page).click()
    await expect(page.getByText('Видаємо талон… Зачекайте на відповідь сервера.')).toBeVisible()
    await expect(unknownCard(page)).toBeVisible({ timeout: 45_000 })
    const shownAfterMs = Date.now() - t0
    expect(committedAfterMs).toBeGreaterThanOrEqual(0)
    expect(committedAfterMs).toBeLessThan(5_000)
    expect(shownAfterMs, 'unknown outcome must not be declared before the 30 s timeout').toBeGreaterThanOrEqual(29_500)

    // Honest status, no success, explicit new action.
    await expect(unknownCard(page)).toContainText('Сервер не відповів за 30 секунд.')
    await expect(unknownCard(page)).toContainText('Талон міг бути створений на сервері, а міг і ні. Запит не повторюється автоматично.')
    await expect(page.getByText(/Видачу не підтверджено:.*автоматичного повтору не буде/)).toBeVisible()
    await expect(issuedCard(page)).toHaveCount(0)
    await expect(page.getByText(/^Готово:/)).toHaveCount(0)
    await expect(issueButton(page)).toHaveText('Видати новий талон')
    await expect(issueButton(page)).toBeEnabled()

    // One follow-up GET refreshed the shared journal (shows B-001) without claiming it as ours.
    await expect(unknownCard(page)).toContainText('Журнал нижче оновлено з сервера, але це не доводить, який саме запит його змінив.')
    const server = await api.queue()
    expect(server.tickets.map((t) => t.number)).toEqual(['B-001'])
    await expectJournalMatches(page, server)

    // Wait until the held response was released (>= 35 s): still one POST, still no false success.
    const handlerResult = await handlerDone.promise
    test.info().annotations.push({ type: 'route', description: handlerResult })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35_000)
    expect(posts, 'no automatic second POST').toHaveLength(1)
    await expect(unknownCard(page)).toBeVisible()
    await expect(issuedCard(page)).toHaveCount(0)
    expect((await api.queue()).tickets).toHaveLength(1)

    // A new issue is an explicit new action and succeeds normally.
    await page.unrouteAll({ behavior: 'wait' })
    await issueButton(page).click()
    await expect(issuedCard(page)).toContainText('B-002')
    await expect(issueButton(page)).toHaveText('Видати талон')
    expect(posts).toHaveLength(2)
    expect(diagnostics.pageErrors).toEqual([])
  })

  test('T09/T13.3 network failure (route.abort) before and after server commit: unknown outcome, no retry, no false success', async ({ page, api, diagnostics }) => {
    const initial = await openBoard(page)
    const posts = countTicketPosts(page)

    // 1) Connection fails before reaching the server: nothing created.
    await page.route('**/api/tickets', (route) => route.abort('failed'))
    await issueButton(page).click()
    await expect(unknownCard(page)).toContainText('Зв’язок із сервером перервався.')
    await expect(unknownCard(page)).toContainText('Журнал нижче оновлено з сервера')
    await expect(issueButton(page)).toHaveText('Видати новий талон')
    expect(await api.queue()).toEqual(initial)
    await expectJournalMatches(page, initial)
    expect(posts).toHaveLength(1)
    await page.unrouteAll({ behavior: 'wait' })

    // 2) Server commits, then the connection is reset before the response arrives.
    await page.route('**/api/tickets', async (route) => {
      await route.fetch()
      await route.abort('connectionreset')
    })
    await issueButton(page).click()
    await expect(unknownCard(page)).toContainText('Зв’язок із сервером перервався.')
    await expect(unknownCard(page)).toContainText('Журнал нижче оновлено з сервера')
    const server = await api.queue()
    expect(server.tickets.map((t) => t.number)).toEqual(['B-001'])
    await expectJournalMatches(page, server)
    await expect(issuedCard(page)).toHaveCount(0)
    expect(posts, 'one POST per click, never retried').toHaveLength(2)
    expect(diagnostics.failedRequests.filter((f) => f.includes('/api/tickets'))).toHaveLength(2)
  })

  test('T09/T13.3 real server 400 (invalid serviceType sent through the route): message, no local ticket, snapshot unchanged', async ({ page, api, diagnostics }) => {
    await api.issue('Currency')
    const before = await openBoard(page)
    let serverStatus = 0
    await page.route('**/api/tickets', async (route) => {
      // Real request to the real server with an invalid body.
      const response = await route.fetch({ postData: JSON.stringify({ serviceType: 'FX' }) })
      serverStatus = response.status()
      await route.fulfill({ response })
    })
    await issueButton(page).click()
    await expect(page.getByText('Талон не видано.')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Талон не видано.' })).toContainText('Невідомий тип послуги. Допустимо: Regular або Currency.')
    expect(serverStatus).toBe(400)
    await expectEmptyTicketCard(page)
    await expect(issueButton(page)).toHaveText('Видати талон')
    expect(await api.queue()).toEqual(before)
    await expectWindowsMatch(page, before)
    await expectJournalMatches(page, before)
    expect(diagnostics.failedRequests).toEqual([expect.stringMatching(/POST .*\/api\/tickets -> HTTP 400/)])
  })

  test('T09/T13.3 artificial 409 (fulfilled by the test, UI-only): message, no local ticket, snapshot unchanged', async ({ page, api }) => {
    await api.issue('Regular')
    const before = await openBoard(page)
    await page.route('**/api/tickets', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ code: 'no_eligible_window', message: 'Немає придатного вікна для цієї послуги.' }),
      }),
    )
    await issueButton(page).click()
    await expect(page.getByRole('status').filter({ hasText: 'Талон не видано.' })).toContainText('Немає придатного вікна для цієї послуги.')
    await expectEmptyTicketCard(page)
    await expect(issueButton(page)).toHaveText('Видати талон')
    expect(await api.queue()).toEqual(before)
    await expectWindowsMatch(page, before)
    await expectJournalMatches(page, before)
  })

  test('T05/T09 real capacity: 200 FX via API (last start 17:21), the 201st via UI gets 409 "Демо заповнене. Скиньте демо.", Reset frees capacity', async ({ page, api }, testInfo) => {
    test.setTimeout(120_000)
    let last: IssueResponse | undefined
    for (let i = 0; i < 200; i++) last = await api.issue('Currency')
    expect(last!.ticket.number).toBe('B-200')
    const full = await api.queue()
    expect(full.tickets).toHaveLength(200)
    expect(full.tickets.map((t) => t.estimatedStartAt).sort().at(-1)).toBe('17:21')
    expect(full.windows.filter((w) => w.id === '01' || w.id === '04').map((w) => w.waitingTicketCount)).toEqual([100, 100])

    await openBoard(page)
    await expect(page.getByText('Видано: 200', { exact: true })).toBeVisible()
    const response = page.waitForResponse((r) => isTicketPost(r.request()))
    await issueButton(page).click()
    const refused = await response
    expect(refused.status()).toBe(409)
    expect(await refused.json()).toEqual({ code: 'demo_limit_reached', message: 'Демо заповнене. Скиньте демо.' })
    const status = page.getByRole('status').filter({ hasText: 'Талон не видано.' })
    await expect(status).toContainText('Демо заповнене. Скиньте демо.')
    await expect(status).toContainText('Кнопка «Скинути демо» вгорі сторінки звільнить місце для нових талонів.')
    await expectEmptyTicketCard(page)
    await expect(resetButton(page)).toBeEnabled()
    const unchanged: QueueSnapshot = await api.queue()
    expect(unchanged).toEqual(full)
    await page.screenshot({ path: testInfo.outputPath('T09-demo-limit-1440.png') })

    await resetButton(page).click()
    await expect(journalTable(page).locator('tbody tr')).toHaveText(['Виданих талонів поки немає.'])
    await issueButton(page).click()
    await expectTicketCard(page, { number: 'B-001', serviceType: 'Currency', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02', status: 'Waiting' })
  })
})
