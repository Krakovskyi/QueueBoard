// R3: a ticket PDF that is still being made must never be saved once the card no longer shows that ticket as the
// confirmed ticket of the current demo session (reset, someone else's reset seen on refresh, the next ticket, an
// unknown issue result, leaving the board). The font responses are held by a route until the test releases them, so
// every step happens in a fixed order. Real clicks, real requests, real download events. Local only.
import type { Page } from '@playwright/test'
import { expect, test, type Diagnostics } from '../support/fixtures'
import { downloadBytes, readPdf } from '../support/files'
import {
  DEMO_LABEL,
  deferred,
  expectEmptyTicketCard,
  issueButton,
  issueViaUi,
  openBoard,
  refreshButton,
  resetButton,
  type IssueResponse,
} from '../support/queue'

const FONTS = '**/assets/NotoSans-*.ttf'
const isFont = (url: string) => /\/assets\/NotoSans-[^/]*\.ttf$/.test(new URL(url).pathname)
const QUEUE_GET = 'GET /api/queue'
const RESET_POST = 'POST /api/demo/reset'
const TICKET_POST = 'POST /api/tickets'
const PDF_FAILURE_TEXT = 'Не вдалося створити PDF або перевірити, що талон ще в черзі. Талон не змінився — спробуйте ще раз.'
const PDF_CANCELLED_TEXT = 'PDF не збережено: поки файл готувався, почалася видача талона або скидання демо. Перевірте картку і натисніть ще раз.'
const STALE_HINT = 'PDF стане доступним після успішного оновлення стану черги — зараз не можна підтвердити, що талон ще в черзі.'

const pdfButton = (page: Page) => page.getByRole('button', { name: 'Завантажити талон (PDF)' })
const workingButton = (page: Page) => page.getByRole('button', { name: 'Готуємо PDF…' })
const anyPdfButton = (page: Page) => page.getByRole('button', { name: /Завантажити талон|Готуємо PDF/ })
const issuedCard = (page: Page) => page.getByRole('region', { name: 'Талон видано' })
const flat = (text: string) => text.replace(/\s+/g, ' ')

interface Recorder {
  /** Every API request the page sends, as "METHOD /path", in order. */
  calls: string[]
  /** Suggested file names of every download the page starts, in order. */
  downloads: string[]
}

function record(page: Page): Recorder {
  const r: Recorder = { calls: [], downloads: [] }
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) r.calls.push(`${request.method()} ${pathname}`)
  })
  page.on('download', (download) => r.downloads.push(download.suggestedFilename()))
  return r
}

/** Holds both font responses of the next PDF build until release(). */
async function holdFonts(page: Page) {
  const gate = deferred()
  const held: string[] = []
  const settled: string[] = []
  page.on('requestfinished', (request) => {
    if (isFont(request.url())) settled.push(`finished ${request.url()}`)
  })
  page.on('requestfailed', (request) => {
    if (isFont(request.url())) settled.push(`failed ${request.url()}`)
  })
  await page.route(FONTS, async (route) => {
    held.push(route.request().url())
    await gate.promise
    try {
      await route.continue()
    } catch {
      // the page cancelled this request while it was held
    }
  })
  return {
    /** URLs of the font requests held so far. */
    held,
    /** Both font requests of the build are on their way and held. */
    async waitHeld() {
      await expect.poll(() => held.length, { message: 'both font requests are held' }).toBeGreaterThanOrEqual(2)
    },
    /** Lets the held responses through and waits until the page has them (or has cancelled them). */
    async release() {
      gate.resolve()
      await page.unroute(FONTS)
      await expect.poll(() => settled.length, { message: 'both font requests settled' }).toBe(2)
    },
  }
}

/**
 * After release() the old build would finish and save within a few milliseconds. Wait well beyond that, then require
 * that no file was saved. (Each test also does a later positive step that must yield exactly one, correct file.)
 */
async function expectNoFile(page: Page, r: Recorder, why: string) {
  await page.waitForTimeout(1000)
  expect(r.downloads, why).toEqual([])
}

const FONT_CANCELLED = /^GET http:\/\/[^/]+\/assets\/NotoSans-(Regular|Bold)-subset-[^/]+\.ttf -> net::ERR_ABORTED$/
const BOTH_FONTS_CANCELLED = [FONT_CANCELLED, FONT_CANCELLED]

/** Exactly the expected failed requests happened (each pattern once), nothing else failed, no other console error. */
function expectFailedRequests(d: Diagnostics, expected: RegExp[]) {
  const rest = [...d.failedRequests]
  for (const pattern of expected) {
    const i = rest.findIndex((x) => pattern.test(x))
    expect(i, `expected failed request ${pattern} in ${JSON.stringify(d.failedRequests)}`).toBeGreaterThanOrEqual(0)
    rest.splice(i, 1)
  }
  expect(rest, 'no other failed request').toEqual([])
  expect(d.consoleErrors.filter((e) => !e.startsWith('Failed to load resource')), 'no console error from the app').toEqual([])
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test.describe('R3 a PDF still being made is not saved after the ticket stops being current', () => {
  // Cancelling the font download of a card that left the screen is part of the fix; each test lists exactly which
  // requests are expected to fail (often none) instead of the blanket happy-path rule.
  test.use({ strictDiagnostics: false })

  test('own reset while the fonts load: the reset is confirmed, no old file; the new B-001 saves its own PDF', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    const first = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const oldSession = first.queue.demoSessionId
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await expect(workingButton(page)).toHaveAttribute('aria-disabled', 'true')
    await fonts.waitHeld()
    expect(r.calls, 'the click re-read the queue once; the ticket was still current').toEqual([QUEUE_GET])

    // Reset stays available (it is the visitor's action); it wins, the PDF of the old ticket loses.
    await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true')
    await resetButton(page).click()
    await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
    await expectEmptyTicketCard(page)
    const afterReset = await api.queue()
    expect(afterReset.tickets).toEqual([])
    expect(afterReset.demoSessionId).not.toBe(oldSession)

    await fonts.release()
    await expectNoFile(page, r, 'the B-001 of the old session must not be saved after a confirmed reset')
    expect(r.calls).toEqual([QUEUE_GET, RESET_POST])

    // A new B-001 in the new session: its own PDF, with the new session, exactly one file.
    const second = (await issueViaUi(page, 'Currency')).body as IssueResponse
    expect(second.ticket).toMatchObject({ number: 'B-001', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    const pdf = await readPdf(await downloadBytes(download))
    expect(flat(pdf.text)).toContain(`Сесія демо: ${afterReset.demoSessionId}.`)
    expect(flat(pdf.text)).not.toContain(String(oldSession))
    for (const part of ['B-001', 'Валютна операція', '№ 01', '2 хв', '09:02', 'Очікує', DEMO_LABEL]) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(r.downloads).toEqual(['QueueBoard-B-001.pdf'])
    expect(r.calls).toEqual([QUEUE_GET, RESET_POST, TICKET_POST, QUEUE_GET])
    expectFailedRequests(diagnostics, BOTH_FONTS_CANCELLED) // the old card left the screen: its build was cancelled
  })

  test("someone else's reset seen by \"Оновити\" while the fonts load: no file of the old ticket", async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    // Another visitor resets the shared demo and gets a new B-001 (Regular) in the new session.
    await api.reset()
    const foreign = await api.issue('Regular')
    expect(foreign.ticket.number).toBe('B-001')

    await refreshButton(page).click()
    await expect(page.getByRole('region', { name: 'Демо скинуто' })).toBeVisible()
    await expect(anyPdfButton(page)).toHaveCount(0)

    await fonts.release()
    await expectNoFile(page, r, 'a ticket of the old session must not become a PDF')
    expect(r.calls, 'two read-only GETs, nothing else from this page').toEqual([QUEUE_GET, QUEUE_GET])
    expect((await api.queue()).tickets.map((t) => [t.number, t.serviceType])).toEqual([['B-001', 'Regular']])
    expectFailedRequests(diagnostics, BOTH_FONTS_CANCELLED)
  })

  test('own next ticket while the fonts load: no B-001 file; B-002 then saves its own PDF', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    const next = (await issueViaUi(page, 'Regular')).body as IssueResponse
    expect(next.ticket).toMatchObject({ number: 'B-002', windowId: '02', estimatedWaitMinutes: 4, estimatedStartAt: '09:04' })
    await expect(issuedCard(page)).toContainText('B-002')

    await fonts.release()
    await expectNoFile(page, r, 'the replaced B-001 must not be saved')
    await expect(pdfButton(page)).toBeEnabled()

    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-002.pdf')
    const pdf = await readPdf(await downloadBytes(download))
    for (const part of ['B-002', 'Звичайна операція', '№ 02', '4 хв', '09:04']) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(pdf.text).not.toContain('B-001')
    expect(r.downloads).toEqual(['QueueBoard-B-002.pdf'])
    expect(r.calls).toEqual([QUEUE_GET, TICKET_POST, QUEUE_GET])
    expect((await api.queue()).tickets.map((t) => t.number)).toEqual(['B-001', 'B-002'])
    expectFailedRequests(diagnostics, BOTH_FONTS_CANCELLED)
  })

  test('an issue with unknown result while the fonts load: no file for the earlier ticket, one POST, no retry', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    await page.route('**/api/tickets', (route) => route.abort('failed'))
    await issueButton(page).click()
    await expect(page.getByRole('region', { name: 'Результат видачі невідомий' })).toBeVisible()
    await expect(anyPdfButton(page)).toHaveCount(0)

    await fonts.release()
    await expectNoFile(page, r, 'the card shows an unknown result: no file')
    expect(r.calls.filter((c) => c === TICKET_POST), 'exactly one POST, no retry').toHaveLength(1)
    expect(r.calls).toEqual([QUEUE_GET, TICKET_POST, QUEUE_GET]) // re-check, the aborted POST, its follow-up GET
    await page.unroute('**/api/tickets')
    expect((await api.queue()).tickets.map((t) => t.number)).toEqual(['B-001'])
    expectFailedRequests(diagnostics, [/^POST http:\/\/[^/]+\/api\/tickets -> net::ERR_FAILED$/, ...BOTH_FONTS_CANCELLED])
  })

  test('leaving the board while the fonts load: no file; back on the board the button is ready and saves once', async ({ page, diagnostics }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    await page.getByRole('link', { name: 'Порівняння стратегій · C' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Порівняння стратегій')

    await fonts.release()
    await expectNoFile(page, r, 'a card that is no longer on screen saves nothing')

    await page.getByRole('link', { name: 'Табло черги' }).click()
    await expect(issuedCard(page)).toContainText(issued.ticket.number)
    await expect(pdfButton(page), 'not stuck in "Готуємо PDF…"').toBeEnabled()
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    const pdf = await readPdf(await downloadBytes(download))
    for (const part of ['B-001', 'Валютна операція', '№ 01', '2 хв', '09:02', 'Очікує']) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(r.downloads).toEqual(['QueueBoard-B-001.pdf'])
    expect(r.calls.filter((c) => !c.startsWith('GET ')), 'nothing but GETs').toEqual([])
    expectFailedRequests(diagnostics, BOTH_FONTS_CANCELLED)
  })

  test('a reset that fails while the fonts load: the file is not saved, the card says why, a retry saves it', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const before = await api.queue()
    const r = record(page)
    const fonts = await holdFonts(page)
    const resetGate = deferred()
    await page.route('**/api/demo/reset', async (route) => {
      await resetGate.promise
      await route.fulfill({ status: 409, json: { code: 'conflict', message: 'тестова відмова' } })
    })

    await pdfButton(page).click()
    await fonts.waitHeld()
    await resetButton(page).click()
    await expect(page.getByText('Скидаємо демо…')).toBeVisible()
    await fonts.release() // the file is ready while the reset is still pending: it must not be saved
    await expectNoFile(page, r, 'no file while a reset of this demo is pending')
    resetGate.resolve()
    await expect(page.getByText(/Демо не скинуто/)).toBeVisible()

    await expect(issuedCard(page)).toContainText(issued.ticket.number)
    await expect(issuedCard(page)).toContainText(PDF_CANCELLED_TEXT)
    await expect(pdfButton(page)).toBeEnabled()
    await page.unroute('**/api/demo/reset')
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    await expect(issuedCard(page)).not.toContainText(PDF_CANCELLED_TEXT)
    expect(r.downloads).toEqual(['QueueBoard-B-001.pdf'])
    expect(r.calls).toEqual([QUEUE_GET, RESET_POST, QUEUE_GET, QUEUE_GET])
    expect(await api.queue()).toEqual(before)
    expectFailedRequests(diagnostics, [/^POST http:\/\/[^/]+\/api\/demo\/reset -> HTTP 409$/]) // the fonts arrived; only the refused reset
  })

  test('own reset with an unknown result while the fonts load: no file; the follow-up GET then shows the reset', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const r = record(page)
    const fonts = await holdFonts(page)
    await page.route('**/api/demo/reset', async (route) => {
      await api.reset() // the server does reset ...
      await route.fulfill({ status: 500, json: { code: 'internal_error' } }) // ... but the page gets a 5xx: result unknown
    })

    await pdfButton(page).click()
    await fonts.waitHeld()
    const followUp = deferred()
    await page.route('**/api/queue', async (route) => {
      await followUp.promise // hold the reset's follow-up GET: the page does not know yet whether the demo was reset
      await route.continue()
    })
    await resetButton(page).click()
    await expect(page.getByText('Результат скидання невідомий: демо могло бути скинуте або ні.')).toBeVisible()
    await expect(issuedCard(page)).toContainText('B-001') // the card is unchanged while the follow-up GET is on its way

    await fonts.release()
    await expectNoFile(page, r, 'the demo may have been reset: the old ticket must not be saved')
    await expect(issuedCard(page)).toContainText(PDF_CANCELLED_TEXT)
    followUp.resolve()
    await expect(page.getByRole('region', { name: 'Демо скинуто' })).toBeVisible()
    await expect(anyPdfButton(page)).toHaveCount(0)
    await page.unroute('**/api/queue')
    expect(r.downloads).toEqual([])
    expect(r.calls).toEqual([QUEUE_GET, RESET_POST, QUEUE_GET])
    expect((await api.queue()).tickets).toEqual([])
    expectFailedRequests(diagnostics, [/^POST http:\/\/[^/]+\/api\/demo\/reset -> HTTP 500$/])
  })

  test('"Оновити" fails while the fonts load: no file; after a successful retry the button saves once', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const before = await api.queue()
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    await page.route('**/api/queue', (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }))
    await refreshButton(page).click()
    await expect(page.getByText('Не вдалося оновити стан черги')).toBeVisible()
    await expect(issuedCard(page)).toContainText(STALE_HINT)
    await expect(anyPdfButton(page)).toHaveCount(0)

    await fonts.release()
    await expectNoFile(page, r, 'the ticket cannot be confirmed while the state is stale')
    await page.unroute('**/api/queue')
    await page.getByRole('button', { name: 'Спробувати ще раз' }).click()
    await expect(pdfButton(page)).toBeEnabled()
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    expect(r.downloads).toEqual(['QueueBoard-B-001.pdf'])
    expect(r.calls).toEqual([QUEUE_GET, QUEUE_GET, QUEUE_GET, QUEUE_GET]) // re-check, failed refresh, retry, re-check
    expect(await api.queue()).toEqual(before)
    expectFailedRequests(diagnostics, [/^GET http:\/\/[^/]+\/api\/queue -> HTTP 503$/, ...BOTH_FONTS_CANCELLED])
  })

  test('the fonts never arrive: after 30 s the card says so, the board stays usable, a retry saves the file', async ({ page, api, diagnostics }) => {
    await page.clock.install() // before the page loads: its timers run on this clock
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const before = await api.queue()
    const r = record(page)
    const fonts = await holdFonts(page)

    await pdfButton(page).click()
    await fonts.waitHeld()
    // Nothing on the board waits for the PDF.
    await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true')
    await expect(issueButton(page)).not.toHaveAttribute('aria-disabled', 'true')
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled', 'true')

    await page.clock.fastForward(30_000)
    await expect(issuedCard(page)).toContainText(PDF_FAILURE_TEXT)
    await expect(pdfButton(page)).toBeEnabled()
    await fonts.release() // the cancelled requests settle as failed
    await expectNoFile(page, r, 'a timed-out build saves nothing')

    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    expect((await readPdf(await downloadBytes(download))).text).toContain('B-001')
    await expect(issuedCard(page)).not.toContainText(PDF_FAILURE_TEXT)
    expect(r.calls).toEqual([QUEUE_GET, QUEUE_GET])
    expect(await api.queue()).toEqual(before)
    expectFailedRequests(diagnostics, BOTH_FONTS_CANCELLED) // cancelled by the 30 s limit
  })
  test('repeated clicks and keys while the file is being made: one GET, one file, the button comes back', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    const r = record(page)
    const fonts = await holdFonts(page)

    // Two clicks in one task, before React re-renders the button: only the synchronous guard can stop the second.
    await pdfButton(page).evaluate((button: HTMLButtonElement) => {
      button.click()
      button.click()
    })
    await fonts.waitHeld()
    expect(r.calls, 'two clicks before the re-render: one save started').toEqual([QUEUE_GET])
    expect(fonts.held, 'one build: two font requests').toHaveLength(2)
    await expect(workingButton(page)).toHaveAttribute('aria-disabled', 'true')
    await workingButton(page).click({ force: true, clickCount: 2, delay: 0 })
    await workingButton(page).focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    expect(r.calls, 'one re-check GET for the one started save').toEqual([QUEUE_GET])

    const downloadEvent = page.waitForEvent('download')
    await fonts.release()
    const download = await downloadEvent
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    await page.waitForTimeout(1000)
    expect(r.downloads, 'exactly one file').toEqual(['QueueBoard-B-001.pdf'])
    const pdf = await readPdf(await downloadBytes(download))
    const t = issued.ticket
    for (const part of [t.number, 'Валютна операція', `№ ${t.windowId}`, `${t.estimatedWaitMinutes} хв`, t.estimatedStartAt, 'Очікує', DEMO_LABEL]) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(flat(pdf.text)).toContain(`Сесія демо: ${issued.queue.demoSessionId}.`)
    expect(r.calls).toEqual([QUEUE_GET])
    await expect(pdfButton(page)).toBeEnabled()
    expect((await api.queue()).tickets).toEqual([t])
    expectFailedRequests(diagnostics, [])
  })

  test('reset while the re-check GET is on its way: its late answer (old session) makes no file', async ({ page, api, diagnostics }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const r = record(page)
    const fonts: string[] = []
    page.on('request', (request) => {
      if (isFont(request.url())) fonts.push(request.url())
    })
    const fetched = deferred()
    const gate = deferred()
    let held = false
    await page.route('**/api/queue', async (route) => {
      if (held) return route.continue()
      held = true
      const response = await route.fetch() // the server answers now, before the reset (old session) ...
      fetched.resolve()
      await gate.promise // ... and the answer reaches the page only after the reset
      await route.fulfill({ response })
    })

    await pdfButton(page).click()
    await fetched.promise
    await resetButton(page).click()
    await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
    await expectEmptyTicketCard(page)
    gate.resolve()
    await expectNoFile(page, r, 'the late answer of the old session must not lead to a file')
    expect(fonts, 'no PDF build was started').toEqual([])
    expect(r.calls).toEqual([QUEUE_GET, RESET_POST])
    expect((await api.queue()).tickets).toEqual([])
    expectFailedRequests(diagnostics, [])
  })
})
