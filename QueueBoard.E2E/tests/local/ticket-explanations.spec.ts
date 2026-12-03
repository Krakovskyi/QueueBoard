// UX-02 "why this window", UX-03 load meters, UX-04 comparison link in the issue panel. Local only, real UI, real API.
// The UI only explains what the server confirmed: every expected value below comes from a 201 response or from
// GET /api/queue, next to the literal numbers of the reference scenario.
import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import {
  expectJournalMatches,
  expectTicketCard,
  expectWindowsMatch,
  isComparisonGet,
  issueViaUi,
  openBoard,
  refreshButton,
  windowCard,
  windowsRegion,
  type IssueResponse,
  type QueueSnapshot,
} from '../support/queue'

const issuedCard = (page: Page) => page.getByRole('region', { name: 'Талон видано' })
const issuePanel = (page: Page) => page.getByRole('region', { name: 'Видача талона' })
const whyDetails = (page: Page) => issuedCard(page).locator('details')
const norm = (text: string) => text.replace(/\s+/g, ' ').trim()

test.beforeEach(async ({ api }) => {
  await api.reset()
})

/** "Чому вікно № NN?" is open by default (no click needed); returns its normalised text. */
async function whyText(page: Page, windowId: string): Promise<string> {
  const details = whyDetails(page)
  await expect(details.getByText(`Чому вікно № ${windowId}?`, { exact: true })).toBeVisible()
  await expect(details).toHaveAttribute('open', '')
  return norm(await details.innerText())
}

/** The sentence about the current load of the assigned window, from GET /api/queue. */
function loadSentence(snapshot: QueueSnapshot, windowId: string): string {
  const w = snapshot.windows.find((x) => x.id === windowId)
  expect(w, `window ${windowId} in the snapshot`).toBeDefined()
  return `Зараз навантаження вікна № ${windowId} — ${w!.nextAvailableWaitMinutes} хв: стільки чекатиме наступний клієнт, якого направлять у це вікно.`
}

test.describe('UX-02 why this window', () => {
  test('Currency B-001 and B-002: open by default; names windows № 01 і № 04, the assigned window, the wait, the start sum and the current load', async ({ page, api }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const { ticket, queue } = issued
    expect(ticket).toMatchObject({ number: 'B-001', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
    await expectTicketCard(page, ticket)
    await expect(whyDetails(page)).toHaveAttribute('open', '') // visible without an extra click

    const text = await whyText(page, '01')
    // literal reference text
    expect(text).toContain('Чому вікно № 01?')
    expect(text).toContain('Валютну операцію обслуговують вікна № 01 і № 04.')
    expect(text).toContain('Для цього талона це № 01: перед вами 2 хв.')
    expect(text).toContain('Початок 09:02 = 09:00 (час симуляції) + 2 хв.')
    // the eligible windows come from the snapshot of the 201 response, and only they are named
    const eligible = queue.windows.filter((w) => w.serviceTypes.includes('Currency')).map((w) => `№ ${w.id}`)
    expect(eligible).toEqual(['№ 01', '№ 04'])
    const firstSentence = text.split('. ')[0]
    for (const w of queue.windows) {
      const named = firstSentence.includes(`№ ${w.id}`)
      expect(named, `window ${w.id} named in "${firstSentence}"`).toBe(w.serviceTypes.includes('Currency'))
    }
    expect(text).toContain(`Початок ${ticket.estimatedStartAt} = ${queue.now} (час симуляції) + ${ticket.estimatedWaitMinutes} хв.`)
    // B-001 is not a tie: nothing may say that one happened (the rule is only described as a conditional)
    expect(text).not.toMatch(/ніч|однаков|порівну|рівн[іо]|збіг|співпа/i)
    expect(text.replace('якщо таких кілька', '')).not.toMatch(/кілька|декілька|кількох/i)
    // current load of the assigned window: window 01 now has 2 + 5 = 7 minutes for the next client (= GET /api/queue)
    expect(text).toContain('Зараз навантаження вікна № 01 — 7 хв: стільки чекатиме наступний клієнт, якого направлять у це вікно.')
    expect(text).toContain(loadSentence(await api.queue(), '01'))

    // B-002 goes to № 04 (6 min): the card explains its own window and shows the load of that window, 6 + 5 = 11
    const second = (await issueViaUi(page, 'Currency')).body as IssueResponse
    expect(second.ticket).toMatchObject({ number: 'B-002', windowId: '04', estimatedWaitMinutes: 6, estimatedStartAt: '09:06' })
    await expect(issuedCard(page)).toContainText('B-002')
    const text2 = await whyText(page, '04')
    expect(text2).toContain('Валютну операцію обслуговують вікна № 01 і № 04.')
    expect(text2).toContain('Для цього талона це № 04: перед вами 6 хв.')
    expect(text2).toContain('Початок 09:06 = 09:00 (час симуляції) + 6 хв.')
    expect(text2).toContain('Зараз навантаження вікна № 04 — 11 хв: стільки чекатиме наступний клієнт, якого направлять у це вікно.')
    expect(text2).toContain(loadSentence(await api.queue(), '04'))
    expect(text2).not.toMatch(/ніч|однаков|порівну|рівн[іо]|збіг|співпа/i)
  })

  test('Regular: names all 5 windows; the second ticket explains its own window, wait, start and current load', async ({ page, api }) => {
    await openBoard(page)
    const first = (await issueViaUi(page, 'Regular')).body as IssueResponse
    expect(first.ticket).toMatchObject({ windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
    let text = await whyText(page, '01')
    expect(text).toContain('Звичайну операцію обслуговують усі 5 вікон.')
    expect(text).toContain('Для цього талона це № 01: перед вами 2 хв.')
    expect(text).toContain('Початок 09:02 = 09:00 (час симуляції) + 2 хв.')
    expect(text).toContain('Зараз навантаження вікна № 01 — 5 хв:') // 2 + 3
    expect(text).toContain(loadSentence(await api.queue(), '01'))
    expect(first.queue.windows).toHaveLength(5)
    expect(first.queue.windows.every((w) => w.serviceTypes.includes('Regular'))).toBe(true)

    // Second Regular ticket: window 01 is now busy until 7, so the server picks № 02 (4 min). The text follows.
    const second = (await issueViaUi(page, 'Regular')).body as IssueResponse
    expect(second.ticket).toMatchObject({ windowId: '02', estimatedWaitMinutes: 4, estimatedStartAt: '09:04' })
    await expect(issuedCard(page)).toContainText(second.ticket.number)
    text = await whyText(page, '02')
    expect(text).toContain('Звичайну операцію обслуговують усі 5 вікон.')
    expect(text).toContain('Для цього талона це № 02: перед вами 4 хв.')
    expect(text).toContain('Початок 09:04 = 09:00 (час симуляції) + 4 хв.')
    expect(text).toContain('Зараз навантаження вікна № 02 — 7 хв:') // 4 + 3
    expect(text).toContain(loadSentence(await api.queue(), '02'))
    expect(text).not.toMatch(/ніч|однаков|порівну|рівн[іо]|збіг|співпа/i)
  })

  test('it stays a real details/summary: starts open; Enter / Space and a click close and reopen it', async ({ page }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const details = whyDetails(page)
    const summary = details.locator('summary')
    await expect(details).toHaveAttribute('open', '') // open by default
    const paragraphs = details.locator('p')
    await expect(paragraphs).toHaveCount(3)
    await expect(paragraphs.first()).toBeVisible()
    await expect(paragraphs.first()).toContainText('Валютну операцію обслуговують')
    await summary.focus()
    await expect(summary).toBeFocused() // the summary is a tab stop
    await page.keyboard.press('Enter')
    await expect(details).not.toHaveAttribute('open', '')
    await expect(paragraphs.first()).toBeHidden() // closed: the text is not shown
    await expect(summary).toBeFocused()
    await page.keyboard.press('Space')
    await expect(details).toHaveAttribute('open', '')
    await expect(paragraphs.last()).toBeVisible()
    await expect(paragraphs.last()).toContainText('Зараз навантаження вікна № 01 — 7 хв')
    await summary.click() // mouse: close, then reopen
    await expect(details).not.toHaveAttribute('open', '')
    await summary.click()
    await expect(details).toHaveAttribute('open', '')
  })

  test('the load sentence follows the current snapshot: another visitor changes window № 01, then "Оновити"', async ({ page, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency') // B-001 -> № 01, load 7
    expect(await whyText(page, '01')).toContain('Зараз навантаження вікна № 01 — 7 хв:')
    await api.issue('Currency') // B-002 -> № 04
    await api.issue('Currency') // B-003 -> № 01 (7 < 11): its load becomes 12
    const server = await api.queue()
    await page.getByRole('button', { name: 'Оновити', exact: true }).click()
    await expect(page.getByText('Стан черги оновлено з сервера.')).toBeVisible()
    await expect(issuedCard(page)).toContainText('B-001') // still the visitor's own ticket
    const text = await whyText(page, '01')
    expect(text).toContain('Зараз навантаження вікна № 01 — 12 хв:')
    expect(text).toContain(loadSentence(server, '01'))
    expect(text, 'the confirmed wait of the ticket itself is unchanged').toContain('перед вами 2 хв.')
  })
})

interface MeterExpectation {
  id: string
  now: number
  max: number
}

function meters(snapshot: QueueSnapshot): MeterExpectation[] {
  const max = Math.max(...snapshot.windows.map((w) => w.nextAvailableWaitMinutes))
  return snapshot.windows.map((w) => ({ id: w.id, now: w.nextAvailableWaitMinutes, max }))
}

/** Every window card has a meter equal to GET /api/queue; the minutes are still plain visible text. */
async function expectMeters(page: Page, snapshot: QueueSnapshot): Promise<void> {
  for (const { id, now, max } of meters(snapshot)) {
    const card = windowCard(page, id)
    const meter: Locator = card.getByRole('meter')
    await expect(card.getByRole('meter')).toHaveCount(1)
    await expect(meter).toHaveAttribute('aria-valuemin', '0')
    await expect(meter).toHaveAttribute('aria-valuenow', String(now))
    await expect(meter).toHaveAttribute('aria-valuemax', String(max))
    await expect(meter).toHaveAttribute('aria-label', `Навантаження вікна ${id}`)
    await expect(meter).toHaveAttribute('aria-valuetext', `${now} хв; найбільше серед вікон — ${max} хв`)
    // minutes stay readable as text, not only in the bar
    await expect(card.getByText(`${now} хв`, { exact: true })).toBeVisible()
    await expect(card).toContainText(`${now} хв Очікування нового клієнта`)
    // the bar is drawn in proportion to the load (4 % minimum so that it never disappears)
    const box = await meter.boundingBox()
    const bar = await meter.locator('span').boundingBox()
    expect(box && bar, `bar of window ${id} is rendered`).toBeTruthy()
    const share = Math.max(4, Math.round((now / max) * 100)) / 100
    expect(bar!.width / box!.width, `bar width of window ${id}`).toBeCloseTo(share, 1)
  }
}

test.describe('UX-03 load meters', () => {
  test('initial demo: valuenow = wait of each window, valuemax = the largest wait (GET /api/queue)', async ({ page, api }) => {
    const ui = await openBoard(page)
    const server = await api.queue()
    expect(ui).toEqual(server)
    expect(meters(server)).toEqual([
      { id: '01', now: 2, max: 7 },
      { id: '02', now: 4, max: 7 },
      { id: '03', now: 5, max: 7 },
      { id: '04', now: 6, max: 7 },
      { id: '05', now: 7, max: 7 },
    ])
    await expectWindowsMatch(page, server)
    await expectMeters(page, server)
    await expect(page.getByRole('meter')).toHaveCount(5)
  })

  test('after tickets the meters follow the confirmed snapshot (new maximum 11), also after F5', async ({ page, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    await issueViaUi(page, 'Currency')
    await issueViaUi(page, 'Regular')
    const server = await api.queue()
    expect(meters(server).map((m) => [m.id, m.now, m.max])).toEqual([
      ['01', 7, 11],
      ['02', 7, 11],
      ['03', 5, 11],
      ['04', 11, 11],
      ['05', 7, 11],
    ])
    await expectMeters(page, server)

    const reloaded = await openBoard(page)
    expect(reloaded).toEqual(server)
    await expectMeters(page, server)
  })
})

test.describe('UX-04 comparison link in the issue panel', () => {
  test('the link goes to #/comparison, shows the server comparison, and the board state is unchanged', async ({ page, api }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const before = await api.queue()
    const mutations: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET') mutations.push(`${r.method()} ${r.url()}`)
    })

    const link = issuePanel(page).getByRole('link', { name: /^Порівняння стратегій A і B/ })
    await expect(link).toHaveCount(1)
    await expect(link).toHaveAttribute('href', '#/comparison')
    await expect(link).toContainText('Розрахунок на сервері, табло не змінюється.')

    const response = page.waitForResponse(isComparisonGet)
    await link.focus()
    await page.keyboard.press('Enter') // keyboard activation of a plain link
    const comparison = await response
    expect(comparison.status()).toBe(200)
    const dto = (await comparison.json()) as {
      strategies: Array<{ id: string; totals: { all: { meanSeconds: number }; currency: { meanSeconds: number; maxMinutes: number } } }>
    }
    await expect(page).toHaveURL(/#\/comparison$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')
    await expect(page.getByRole('link', { name: 'Порівняння стратегій · C' })).toHaveAttribute('aria-current', 'page')

    // The numbers on screen are the server's: mean of all 12 and of the 4 FX clients, A and B (m:ss).
    const mmss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`
    const [a, b] = ['A', 'B'].map((id) => dto.strategies.find((s) => s.id === id)!)
    const allMean = page.getByRole('region', { name: 'Середнє очікування · всі 12' })
    await expect(allMean).toContainText(mmss(a.totals.all.meanSeconds))
    await expect(allMean).toContainText(mmss(b.totals.all.meanSeconds))
    await expect(allMean).toContainText('7:20')
    await expect(allMean).toContainText('7:10')
    const fxMean = page.getByRole('region', { name: 'Середнє очікування · 4 FX' })
    await expect(fxMean).toContainText(mmss(a.totals.currency.meanSeconds))
    await expect(fxMean).toContainText(mmss(b.totals.currency.meanSeconds))

    // Read-only: nothing was sent except GETs, the live queue is the same, and the board keeps its journal and ticket.
    expect(mutations).toEqual([])
    expect(await api.queue()).toEqual(before)
    await page.getByRole('link', { name: 'Табло черги' }).click()
    await expect(page).toHaveURL(/#\/$/)
    await expectJournalMatches(page, before)
    await expectTicketCard(page, issued.ticket)
    await expect(page.getByRole('region', { name: 'Видача талона' }).getByRole('link', { name: /^Порівняння стратегій A і B/ })).toBeVisible()
    expect(mutations).toEqual([])
  })

  test('a mouse click on the link works the same and the link is reachable in the Tab order of the issue panel', async ({ page }) => {
    await openBoard(page)
    const link = issuePanel(page).getByRole('link', { name: /^Порівняння стратегій A і B/ })
    // Tab from the issue button reaches the link next (form note and status are not tab stops).
    await page.getByRole('button', { name: /^Видати (новий )?талон$/ }).focus()
    await page.keyboard.press('Tab')
    await expect(link).toBeFocused()
    const response = page.waitForResponse(isComparisonGet)
    await link.click()
    expect((await response).status()).toBe(200)
    await expect(page).toHaveURL(/#\/comparison$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')
  })
})

test.describe('Board marks the window of your ticket and the last ticket of the journal', () => {
  test('issue → "Ваше вікно" on the assigned window and "number → window" on the last-ticket tile; a foreign reset clears both', async ({ page, api }) => {
    await openBoard(page)
    const board = windowsRegion(page)
    await expect(board.getByText('Талонів ще не видано', { exact: true })).toBeVisible()
    await expect(board.getByText('Ваше вікно', { exact: true })).toHaveCount(0)

    const first = ((await issueViaUi(page, 'Currency')).body as IssueResponse).ticket
    expect(first).toMatchObject({ number: 'B-001', windowId: '01' })
    await expect(windowCard(page, '01').getByText('Ваше вікно', { exact: true })).toBeVisible()
    await expect(board.getByText('Ваше вікно', { exact: true })).toHaveCount(1)
    await expect(board.getByText(`Вікно № 01 · очікування 2 хв · початок ${first.estimatedStartAt}`, { exact: true })).toBeVisible()

    // The next currency ticket goes to 04 (6 < 7): the mark and the last-ticket tile follow the server's answer.
    const second = ((await issueViaUi(page, 'Currency')).body as IssueResponse).ticket
    expect(second).toMatchObject({ number: 'B-002', windowId: '04' })
    await expect(windowCard(page, '04').getByText('Ваше вікно', { exact: true })).toBeVisible()
    await expect(windowCard(page, '01').getByText('Ваше вікно', { exact: true })).toHaveCount(0)
    await expect(board.getByText(`Вікно № 04 · очікування ${second.estimatedWaitMinutes} хв · початок ${second.estimatedStartAt}`, { exact: true })).toBeVisible()

    // Someone else resets the shared demo: after a refresh the ticket is no longer current, so nothing is marked.
    await api.reset()
    await refreshButton(page).click()
    await expect(page.getByRole('region', { name: 'Демо скинуто' })).toBeVisible()
    await expect(board.getByText('Ваше вікно', { exact: true })).toHaveCount(0)
    await expect(board.getByText('Талонів ще не видано', { exact: true })).toBeVisible()
  })
})
