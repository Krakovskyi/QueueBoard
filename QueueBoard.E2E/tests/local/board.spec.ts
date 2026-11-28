// T01 / T02 / T03 / T07 / T13.1 — the interactive board through the real UI and real HTTP.
import { expect, test } from '../support/fixtures'
import {
  INITIAL_WINDOWS,
  currencyRadio,
  expectEmptyTicketCard,
  expectJournalMatches,
  expectTicketCard,
  expectWindowsMatch,
  issueButton,
  issueViaUi,
  isResetPost,
  journalTable,
  openBoard,
  regularRadio,
  resetButton,
  type IssueResponse,
  type QueueSnapshot,
} from '../support/queue'

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test('T01/T13.1 clean context: five windows, labels and initial values equal GET /api/queue', async ({ page, api, browser }, testInfo) => {
  testInfo.annotations.push({ type: 'browser', description: `chromium ${browser.version()}` })
  // A fresh Playwright context has empty storage and no login.
  expect(await page.context().cookies()).toEqual([])

  const uiSnapshot = await openBoard(page)
  const apiSnapshot = await api.queue()
  expect(uiSnapshot).toEqual(apiSnapshot)
  expect(apiSnapshot.now).toBe('09:00')
  expect(apiSnapshot.tickets).toEqual([])
  expect(apiSnapshot.windows).toEqual(INITIAL_WINDOWS)

  // Header: product, simulation clock from the API, both tabs, shared-demo notice.
  await expect(page.getByText('QueueBoard', { exact: true })).toBeVisible()
  await expect(page.getByText('Симуляція', { exact: true })).toBeVisible()
  await expect(page.getByText('09:00', { exact: true })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Розділи' })
  await expect(nav.getByRole('link', { name: 'Табло черги' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: 'Порівняння стратегій · C' })).toBeVisible()
  await expect(page.getByRole('note')).toContainText('Спільне демо, дані можуть змінюватися або скидатися')
  await expect(page.getByText('Прогноз до початку операції, не гарантія. Час симуляції фіксовано.')).toBeVisible()

  // Exactly windows 01-05 with server values and capability labels.
  await expectWindowsMatch(page, apiSnapshot)
  for (const id of ['01', '04']) await expect(page.getByRole('listitem', { name: `№ ${id}` })).toContainText('Звичайні + валютні')
  for (const id of ['02', '03', '05']) await expect(page.getByRole('listitem', { name: `№ ${id}` })).toContainText('Лише звичайні')

  // Form: two exclusive choices, FX selected by default, issue button; empty card and journal.
  await expect(regularRadio(page)).not.toBeChecked()
  await expect(currencyRadio(page)).toBeChecked()
  await expect(issueButton(page)).toHaveText('Видати талон')
  await expectEmptyTicketCard(page)
  await expectJournalMatches(page, apiSnapshot)

  // No mockup label, no always-true availability claims (D excluded), no currency sign.
  const text = await page.locator('body').innerText()
  expect(text).not.toMatch(/ДИЗАЙН-МАКЕТ|макет/i)
  expect(text).not.toContain('Приймає талони')
  expect(text).not.toMatch(/5 із 5/)
  expect(text).not.toContain('₴')

  await page.screenshot({ path: testInfo.outputPath('T01-board-initial-1440.png'), fullPage: true })
})

test('T02/T13.1 issue Regular then Currency via the UI: real POST payload, response and board equal the API', async ({ page, api }) => {
  await openBoard(page)

  const regular = await issueViaUi(page, 'Regular')
  expect(regular.payload).toEqual({ serviceType: 'Regular' })
  expect(regular.status).toBe(201)
  const r = regular.body as IssueResponse
  expect(r.ticket).toEqual({
    number: 'B-001', serviceType: 'Regular', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02', status: 'Waiting',
  })
  expect(r.queue.tickets).toEqual([r.ticket])
  expect(r.queue.windows.map((w) => w.nextAvailableWaitMinutes)).toEqual([5, 4, 5, 6, 7])
  await expectTicketCard(page, r.ticket)
  await expectWindowsMatch(page, r.queue)
  await expectJournalMatches(page, r.queue)

  const currency = await issueViaUi(page, 'Currency')
  expect(currency.payload).toEqual({ serviceType: 'Currency' })
  expect(currency.status).toBe(201)
  const c = currency.body as IssueResponse
  // FX may use only 01/04; 01 has load 5 after the Regular ticket, 04 has 6 -> 01, wait 5.
  expect(c.ticket).toEqual({
    number: 'B-002', serviceType: 'Currency', windowId: '01', estimatedWaitMinutes: 5, estimatedStartAt: '09:05', status: 'Waiting',
  })
  expect(c.queue.windows.map((w) => w.nextAvailableWaitMinutes)).toEqual([10, 4, 5, 6, 7])
  expect(c.queue.windows.map((w) => w.waitingTicketCount)).toEqual([2, 0, 0, 0, 0])
  await expectTicketCard(page, c.ticket)
  await expectWindowsMatch(page, c.queue)

  const server = await api.queue()
  expect(server).toEqual(c.queue)
  await expectJournalMatches(page, server)
  // BR-07: the demo label belongs to B-001 only.
  await expect(journalTable(page).getByRole('rowheader', { name: 'B-002' })).toHaveText('B-002')
})

test('T03/T13.1 reset via UI, two FX (01/2, 04/6) then four FX (loads 12/16), reload restores journal, label returns after reset', async ({ page, api }, testInfo) => {
  await openBoard(page)
  await issueViaUi(page, 'Regular')

  // Reset through the UI.
  const resetRequest = page.waitForRequest(isResetPost)
  await resetButton(page).click()
  await resetRequest
  await expect(page.getByText('Демо скинуто. Черга повернулася до початкового стану, журнал порожній.')).toBeVisible()
  await expectEmptyTicketCard(page)
  await expectWindowsMatch(page, { now: '09:00', windows: [...INITIAL_WINDOWS], tickets: [] })

  const expected: Array<[string, string, number, string, number[]]> = [
    ['B-001', '01', 2, '09:02', [7, 4, 5, 6, 7]],
    ['B-002', '04', 6, '09:06', [7, 4, 5, 11, 7]],
  ]
  let last: QueueSnapshot | undefined
  for (const [number, windowId, wait, start, loads] of expected) {
    const fx = await issueViaUi(page, 'Currency')
    expect(fx.payload).toEqual({ serviceType: 'Currency' })
    const body = fx.body as IssueResponse
    expect(body.ticket).toMatchObject({ number, serviceType: 'Currency', windowId, estimatedWaitMinutes: wait, estimatedStartAt: start })
    expect(body.queue.windows.map((w) => w.nextAvailableWaitMinutes)).toEqual(loads)
    await expectTicketCard(page, body.ticket)
    await expectWindowsMatch(page, body.queue)
    last = body.queue
  }
  expect(last!.windows.map((w) => w.waitingTicketCount)).toEqual([1, 0, 0, 1, 0])
  const afterTwo = await api.queue()
  expect(afterTwo).toEqual(last)
  await expectJournalMatches(page, afterTwo)
  await expect(journalTable(page).getByRole('rowheader', { name: /^B-001/ })).toHaveText('B-001 · CLienofBank1 (демо)')
  await expect(journalTable(page).getByRole('rowheader', { name: /^B-002/ })).toHaveText('B-002')
  await page.screenshot({ path: testInfo.outputPath('T03-two-fx-1440.png'), fullPage: true })

  // F5: journal restored from GET, personal card may clear (it must not claim someone else's ticket).
  await page.reload()
  await expect(issueButton(page)).toBeEnabled()
  await expectJournalMatches(page, afterTwo)
  await expectWindowsMatch(page, afterTwo)
  await expectEmptyTicketCard(page)

  // Third and fourth FX: 01/7 then 04/11, final loads 12/16 (accumulation, not just remaining minutes).
  const more: Array<[string, string, number, string]> = [
    ['B-003', '01', 7, '09:07'],
    ['B-004', '04', 11, '09:11'],
  ]
  for (const [number, windowId, wait, start] of more) {
    const fx = await issueViaUi(page, 'Currency')
    expect((fx.body as IssueResponse).ticket).toMatchObject({ number, windowId, estimatedWaitMinutes: wait, estimatedStartAt: start })
  }
  const afterFour = await api.queue()
  expect(afterFour.windows.map((w) => w.nextAvailableWaitMinutes)).toEqual([12, 4, 5, 16, 7])
  expect(afterFour.windows.map((w) => w.currentOperationRemainingMinutes)).toEqual([2, 4, 5, 6, 7])
  expect(afterFour.windows.map((w) => w.waitingTicketCount)).toEqual([2, 0, 0, 2, 0])
  await expectWindowsMatch(page, afterFour)
  await expectJournalMatches(page, afterFour)
  await expect(journalTable(page).getByText(/CLienofBank1/)).toHaveCount(1)

  // After a reset the next B-001 gets the label again.
  await resetButton(page).click()
  await expectJournalMatches(page, { now: '09:00', windows: [...INITIAL_WINDOWS], tickets: [] })
  const again = await issueViaUi(page, 'Currency')
  expect((again.body as IssueResponse).ticket.number).toBe('B-001')
  await expect(journalTable(page).getByRole('rowheader')).toHaveText(['B-001 · CLienofBank1 (демо)'])
})

test('T07 after two FX, reset returns initial values, empty journal and card; next FX is B-001', async ({ page, api }) => {
  await openBoard(page)
  await issueViaUi(page, 'Currency')
  await issueViaUi(page, 'Currency')
  await expect(journalTable(page).locator('tbody tr')).toHaveCount(2)
  const sessionBefore = (await api.queue()).demoSessionId

  const resetResponse = page.waitForResponse((r) => isResetPost(r.request()))
  await resetButton(page).click()
  const reset = await resetResponse
  expect(reset.status()).toBe(200)
  const initial = (await reset.json()) as QueueSnapshot
  const { demoSessionId, ...rest } = initial
  expect(rest).toEqual({ now: '09:00', windows: INITIAL_WINDOWS, tickets: [] })
  expect(typeof demoSessionId).toBe('string')
  expect(demoSessionId, 'reset starts a new demo session').not.toBe(sessionBefore)
  expect(await api.queue()).toEqual(initial)
  await expectWindowsMatch(page, initial)
  await expectJournalMatches(page, initial)
  await expectEmptyTicketCard(page)

  const next = await issueViaUi(page, 'Currency')
  expect((next.body as IssueResponse).ticket).toMatchObject({ number: 'B-001', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
})
