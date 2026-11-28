// T08 / T13.2 — comparison C is server-computed and read-only; hash routes; two independent browser contexts.
import { expect, test } from '../support/fixtures'
import {
  expectEmptyTicketCard,
  expectJournalMatches,
  expectTicketCard,
  isComparisonGet,
  issueViaUi,
  journalTable,
  openBoard,
  refreshButton,
  resetButton,
  type IssueResponse,
} from '../support/queue'

interface GroupTotals { sumMinutes: number; count: number; meanSeconds: number | null; maxMinutes: number | null }
interface ComparisonDto {
  simulationStart: string
  durations: Record<string, number>
  order: string[]
  strategies: Array<{
    id: string
    assignments: Array<{ client: string; serviceType: string; windowId: string; waitMinutes: number }>
    totals: { all: GroupTotals; regular: GroupTotals; currency: GroupTotals }
  }>
}

// Reference example (order RRRRFRRFRRFF, same remaining minutes, lower ID on ties).
const ORDER = 'RRRRFRRFRRFF'
const PAIRS: Array<[string, string, number, string, number]> = [
  ['R1', '02', 4, '01', 2],
  ['R2', '03', 5, '02', 4],
  ['R3', '02', 7, '01', 5],
  ['R4', '05', 7, '03', 5],
  ['F1', '01', 2, '04', 6],
  ['R5', '03', 8, '02', 7],
  ['R6', '02', 10, '05', 7],
  ['F2', '04', 6, '01', 8],
  ['R7', '05', 10, '03', 8],
  ['R8', '03', 11, '02', 10],
  ['F3', '01', 7, '04', 11],
  ['F4', '04', 11, '01', 13],
]
const TOTALS: Record<'A' | 'B', Record<'all' | 'regular' | 'currency', GroupTotals>> = {
  A: {
    all: { sumMinutes: 88, count: 12, meanSeconds: 440, maxMinutes: 11 },
    regular: { sumMinutes: 62, count: 8, meanSeconds: 465, maxMinutes: 11 },
    currency: { sumMinutes: 26, count: 4, meanSeconds: 390, maxMinutes: 11 },
  },
  B: {
    all: { sumMinutes: 86, count: 12, meanSeconds: 430, maxMinutes: 13 },
    regular: { sumMinutes: 48, count: 8, meanSeconds: 360, maxMinutes: 10 },
    currency: { sumMinutes: 38, count: 4, meanSeconds: 570, maxMinutes: 13 },
  },
}

const mmss = (minutes: number) => `${minutes}:00`

function expectReferenceComparison(dto: ComparisonDto): void {
  expect(dto.simulationStart).toBe('09:00')
  expect(dto.durations).toEqual({ Regular: 3, Currency: 5 })
  expect(dto.order.map((t) => (t === 'Currency' ? 'F' : 'R')).join('')).toBe(ORDER)
  for (const id of ['A', 'B'] as const) {
    const s = dto.strategies.find((x) => x.id === id)
    expect(s, `strategy ${id}`).toBeDefined()
    expect(s!.assignments.map((a) => [a.client, a.windowId, a.waitMinutes])).toEqual(
      PAIRS.map(([client, aw, aWait, bw, bWait]) => (id === 'A' ? [client, aw, aWait] : [client, bw, bWait])),
    )
    expect(s!.totals).toEqual(TOTALS[id])
  }
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test('T08/T13.2 comparison shows server-computed values, is read-only, survives reload/back/forward; board keeps journal', async ({ page, api }, testInfo) => {
  const comparisonResponses: ComparisonDto[] = []
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(`${r.method()} ${r.url()}`)
  })
  const calc = async (trigger: () => Promise<unknown>): Promise<ComparisonDto> => {
    const response = page.waitForResponse(isComparisonGet)
    await trigger()
    const dto = (await (await response).json()) as ComparisonDto
    comparisonResponses.push(dto)
    return dto
  }

  await openBoard(page)
  const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
  const before = await api.queue()
  expect(before.tickets.map((t) => t.number)).toEqual(['B-001'])
  posts.length = 0

  // Open C from the navigation (hash route).
  const dto = await calc(() => page.getByRole('link', { name: 'Порівняння стратегій · C' }).click())
  await expect(page).toHaveURL(/#\/comparison$/)
  expectReferenceComparison(dto)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')
  await expect(page.getByRole('link', { name: 'Порівняння стратегій · C' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Порядок обрано нами; результат залежить від порядку')).toBeVisible()

  // Three headline metrics (mm:ss, from meanSeconds / maxMinutes).
  const metric = (name: string) => page.getByRole('region', { name })
  await expect(metric('Середнє очікування · всі 12')).toContainText('A · Резерв FX7:20')
  await expect(metric('Середнє очікування · всі 12')).toContainText('B · Найраніше придатне7:10')
  await expect(metric('Середнє очікування · 4 FX')).toContainText('A · Резерв FX6:30')
  await expect(metric('Середнє очікування · 4 FX')).toContainText('B · Найраніше придатне9:30')
  await expect(metric('Максимальне очікування · FX')).toContainText('A · Резерв FX11:00')
  await expect(metric('Максимальне очікування · FX')).toContainText('B · Найраніше придатне13:00')
  await expect(metric('Середнє очікування · всі 12')).toContainText('На 10 сек менше загалом')
  await expect(metric('Середнє очікування · 4 FX')).toContainText('+3 хв для валютних клієнтів')
  await expect(metric('Максимальне очікування · FX')).toContainText('+2 хв до максимального очікування FX')
  await expect(
    page.getByText('Висновок: стратегія B зменшує загальне середнє, але валютні клієнти очікують довше, ніж за стратегії A.'),
  ).toBeVisible()
  await expect(page.getByText('Це приклад для одного фіксованого порядку клієнтів, а не загальний висновок про те, яка стратегія краща.')).toBeVisible()

  // Details: sum / n / mean for all, R, FX and max all / R / FX.
  const details = page.getByRole('table', { name: /Контроль розрахунку/ })
  await expect(details.getByRole('row', { name: /^A ·/ }).getByRole('cell')).toHaveText(['88 / 12 / 7:20', '62 / 8 / 7:45', '26 / 4 / 6:30', '11:00 / 11:00 / 11:00'])
  await expect(details.getByRole('row', { name: /^B ·/ }).getByRole('cell')).toHaveText(['86 / 12 / 7:10', '48 / 8 / 6:00', '38 / 4 / 9:30', '13:00 / 10:00 / 13:00'])

  // All 12 assignment pairs.
  const assignments = page.getByRole('table', { name: /Призначення кожного клієнта/ })
  const rows = assignments.locator('tbody tr')
  await expect(rows).toHaveCount(12)
  for (const [i, [client, aw, aWait, bw, bWait]] of PAIRS.entries()) {
    await expect(rows.nth(i).locator('th, td')).toHaveText([
      client, client.startsWith('F') ? 'Валютна' : 'Звичайна', `№ ${aw}`, mmss(aWait), `№ ${bw}`, mmss(bWait),
    ])
  }
  await page.screenshot({ path: testInfo.outputPath('T08-comparison-1440.png'), fullPage: true })

  // Opening C did not touch the live queue and sent no mutation.
  expect(posts).toEqual([])
  expect(await api.queue()).toEqual(before)

  // Back to the board through the tab: journal and personal ticket are kept.
  await page.getByRole('link', { name: 'Табло черги' }).click()
  await expect(page).toHaveURL(/#\/$/)
  await expectJournalMatches(page, before)
  await expectTicketCard(page, issued.ticket)

  // Hash route + F5 on C: a fresh, identical server calculation.
  await calc(() => page.getByRole('link', { name: 'Порівняння стратегій · C' }).click())
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')
  await calc(() => page.reload())
  await expect(page).toHaveURL(/#\/comparison$/)
  await expect(metric('Середнє очікування · всі 12')).toContainText('7:20')

  // Back / forward.
  await page.goBack()
  await expect(page).toHaveURL(/#\/$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Стан черги')
  await expectJournalMatches(page, before)
  await calc(() => page.goForward())
  await expect(page).toHaveURL(/#\/comparison$/)
  await expect(metric('Середнє очікування · 4 FX')).toContainText('9:30')

  expect(comparisonResponses).toHaveLength(4)
  for (const r of comparisonResponses) expect(r).toEqual(dto)
  expect(posts).toEqual([])
  expect(await api.queue()).toEqual(before)
})

test('T13.2 two independent browser contexts: shared state after refresh, no false personal ticket', async ({ browser, diagnostics, api, baseURL }) => {
  const contextA = await browser.newContext({ baseURL })
  const contextB = await browser.newContext({ baseURL })
  await diagnostics.watch(contextA)
  await diagnostics.watch(contextB)
  try {
    const a = await contextA.newPage()
    const b = await contextB.newPage()

    await openBoard(a)
    const ticketA = ((await issueViaUi(a, 'Currency')).body as IssueResponse).ticket
    expect(ticketA.number).toBe('B-001')
    await expectTicketCard(a, ticketA)

    // B sees the shared journal, but A's ticket is not B's personal ticket.
    await openBoard(b)
    await expectJournalMatches(b, await api.queue())
    await expectEmptyTicketCard(b)

    const ticketB = ((await issueViaUi(b, 'Currency')).body as IssueResponse).ticket
    expect(ticketB).toMatchObject({ number: 'B-002', windowId: '04' })
    await expectTicketCard(b, ticketB)

    // A refreshes: shared journal has both, A's personal card still shows only A's ticket.
    await refreshButton(a).click()
    await expect(a.getByText('Стан черги оновлено з сервера.')).toBeVisible()
    const shared = await api.queue()
    await expectJournalMatches(a, shared)
    await expectTicketCard(a, ticketA)

    // F5 in A: journal from GET, personal card cleared (never B's ticket).
    await a.reload()
    await expectJournalMatches(a, shared)
    await expectEmptyTicketCard(a)

    // B resets; A sees the reset after refresh.
    await resetButton(b).click()
    await expect(b.getByText(/Демо скинуто/)).toBeVisible()
    await expectEmptyTicketCard(b)
    await refreshButton(a).click()
    await expect(journalTable(a).locator('tbody tr')).toHaveText(['Виданих талонів поки немає.'])

    // A issues the new B-001; B refreshes and still has no personal ticket.
    const fresh = ((await issueViaUi(a, 'Currency')).body as IssueResponse).ticket
    expect(fresh.number).toBe('B-001')
    await refreshButton(b).click()
    await expect(b.getByText('Стан черги оновлено з сервера.')).toBeVisible()
    await expectJournalMatches(b, await api.queue())
    await expectEmptyTicketCard(b)
  } finally {
    await contextA.close()
    await contextB.close()
  }
})
