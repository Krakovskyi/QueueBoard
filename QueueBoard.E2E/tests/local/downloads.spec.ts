// UX-01 ticket PDF and UX-05 journal CSV — real clicks, real downloads, real file bytes. Local only.
// Both files are built in the browser from data the server already confirmed: saving them must never send an API
// request, and must never change the queue.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { downloadBytes, readCsv, readPdf } from '../support/files'
import {
  DEMO_LABEL,
  deferred,
  expectEmptyTicketCard,
  expectJournalMatches,
  isTicketPost,
  issueButton,
  issueViaUi,
  journalTable,
  openBoard,
  resetButton,
  ticketCard,
  type IssueResponse,
  type QueueSnapshot,
  type Ticket,
} from '../support/queue'

const pdfButton = (page: Page) => page.getByRole('button', { name: 'Завантажити талон (PDF)' })
const csvButton = (page: Page) => page.getByRole('button', { name: 'Експорт журналу (CSV)' })
const issuedCard = (page: Page) => page.getByRole('region', { name: 'Талон видано' })
const unknownCard = (page: Page) => page.getByRole('region', { name: 'Результат видачі невідомий' })

const PDF_FAILURE_TEXT = 'Не вдалося створити PDF або перевірити, що талон ще в черзі. Талон не змінився — спробуйте ще раз.'
const QUEUE_GET = 'GET /api/queue'
const STALE_HINT = 'PDF стане доступним після успішного оновлення стану черги — зараз не можна підтвердити, що талон ще в черзі.'
const flat = (text: string) => text.replace(/\s+/g, ' ')

/** Requests that could change the server: everything but GET. */
const mutations = (calls: string[]) => calls.filter((c) => !c.startsWith('GET '))
const serviceName = (t: Ticket) => (t.serviceType === 'Currency' ? 'Валютна операція' : 'Звичайна операція')

/** Every API request the page sends, as "METHOD /path". */
function recordApiCalls(page: Page): string[] {
  const calls: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) calls.push(`${request.method()} ${pathname}`)
  })
  return calls
}

/** Counts the downloads the page starts. */
function recordDownloads(page: Page): string[] {
  const names: string[] = []
  page.on('download', (download) => names.push(download.suggestedFilename()))
  return names
}

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test.describe('UX-01 ticket PDF', () => {
  test('a real PDF named after the ticket, with the confirmed values; saving it again sends no issue request', async ({ page, api }) => {
    await openBoard(page)
    await expect(pdfButton(page)).toHaveCount(0) // nothing to save before a ticket exists
    const calls = recordApiCalls(page)

    const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
    expect(issued.ticket).toMatchObject({ number: 'B-001', windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
    await expect(pdfButton(page)).toBeVisible()
    await expect(pdfButton(page)).toBeEnabled()
    expect(calls).toEqual(['POST /api/tickets']) // the one and only issue request (the page load was before recording)
    const afterIssue = calls.length

    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    const bytes = await downloadBytes(download)
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(bytes.subarray(-6).toString('latin1')).toContain('%%EOF')

    const pdf = await readPdf(bytes)
    expect(pdf.pages).toBe(1)
    expect(pdf.size.width).toBeCloseTo(297.64, 1) // A6
    expect(pdf.size.height).toBeCloseTo(419.53, 1)
    expect(pdf.title).toBe('QueueBoard — талон B-001')
    // The literal values of the first FX ticket ...
    for (const part of ['B-001', 'Валютна операція', '№ 01', '2 хв', '09:02', 'Очікує', DEMO_LABEL]) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    // ... equal the 201 response and the server journal.
    const server = await api.queue()
    expect(server.tickets).toEqual([issued.ticket])
    const t = server.tickets[0]
    for (const part of [t.number, serviceName(t), `№ ${t.windowId}`, `${t.estimatedWaitMinutes} хв`, t.estimatedStartAt, 'Очікує']) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(flat(pdf.text)).toContain(`Сесія демо: ${server.demoSessionId}.`)
    // The click first re-reads the queue (one read-only GET) to confirm the ticket is still in this demo session.
    expect(calls.slice(afterIssue), 'one GET /api/queue and nothing else for the first save').toEqual([QUEUE_GET])

    // Saving it again: same file name, same content; one more read-only GET, and never a second issue request.
    const [again] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(again.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    expect((await readPdf(await downloadBytes(again))).runs).toEqual(pdf.runs)
    expect(calls.slice(afterIssue), 'one GET per click, no POST').toEqual([QUEUE_GET, QUEUE_GET])
    expect(calls.filter((c) => c === 'POST /api/tickets'), 'exactly one POST /api/tickets in total').toHaveLength(1)
    expect(mutations(calls)).toEqual(['POST /api/tickets'])
    expect(await api.queue(), 'the queue is unchanged').toEqual(server)
    await expect(issuedCard(page)).toContainText('B-001')
    await expect(pdfButton(page)).toBeEnabled()
  })

  test('the second ticket gets its own file: QueueBoard-B-002.pdf with № 04, 6 хв, 09:06 and no demo label', async ({ page, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const second = (await issueViaUi(page, 'Currency')).body as IssueResponse
    expect(second.ticket).toMatchObject({ number: 'B-002', windowId: '04', estimatedWaitMinutes: 6, estimatedStartAt: '09:06' })
    await expect(issuedCard(page)).toContainText('B-002')

    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe('QueueBoard-B-002.pdf')
    const pdf = await readPdf(await downloadBytes(download))
    for (const part of ['B-002', 'Валютна операція', '№ 04', '6 хв', '09:06', 'Очікує']) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
    expect(pdf.text, 'the demo label belongs to B-001 only').not.toContain(DEMO_LABEL)
    expect(pdf.text).not.toContain('B-001')
    const server = await api.queue()
    expect(server.tickets.map((t) => t.number)).toEqual(['B-001', 'B-002'])
    expect(flat(pdf.text)).toContain(`Сесія демо: ${server.demoSessionId}.`)
  })

  test('a Regular ticket PDF says "Звичайна операція" with the values of its 201 response', async ({ page }) => {
    await openBoard(page)
    const issued = (await issueViaUi(page, 'Regular')).body as IssueResponse
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
    expect(download.suggestedFilename()).toBe(`QueueBoard-${issued.ticket.number}.pdf`)
    const pdf = await readPdf(await downloadBytes(download))
    for (const part of [
      issued.ticket.number,
      'Звичайна операція',
      `№ ${issued.ticket.windowId}`,
      `${issued.ticket.estimatedWaitMinutes} хв`,
      issued.ticket.estimatedStartAt,
    ]) {
      expect(pdf.text, `PDF text has "${part}"`).toContain(part)
    }
  })

  test('after "Скинути демо" the card offers no personal ticket download', async ({ page }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    await expect(pdfButton(page)).toBeVisible()
    const downloads = recordDownloads(page)

    await resetButton(page).click()
    await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
    await expect(ticketCard(page)).toContainText('Ще немає талона')
    await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
    expect(downloads).toEqual([])
  })

  test('a ticket from before another visitor\'s reset is not offered either (stale card)', async ({ page, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    await api.reset() // another visitor resets the shared demo
    await api.issue('Regular') // and a new B-001 appears in the new session
    await page.getByRole('button', { name: 'Оновити', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Демо скинуто' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
  })

  test('the PDF status live region exists before any click and is empty', async ({ page }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    // Rendered up front (a live region must exist before its text changes to be announced), empty without an error.
    const region = issuedCard(page).getByRole('status')
    await expect(region).toHaveCount(1)
    await expect(region).toHaveText('')
    await expect(pdfButton(page)).toBeVisible()
  })

  test.describe('stale state (the last GET failed)', () => {
    test.use({ strictDiagnostics: false }) // the injected 503 is expected

    test('the confirmed ticket card offers no PDF, says why, and the button returns after a successful refresh', async ({ page, api }) => {
      await openBoard(page)
      const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
      await expect(pdfButton(page)).toBeVisible()
      const downloads = recordDownloads(page)

      await page.route('**/api/queue', (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }))
      await page.getByRole('button', { name: 'Оновити', exact: true }).click()
      await expect(page.getByText('Не вдалося оновити стан черги')).toBeVisible()

      // The last confirmed ticket stays on screen, but it cannot be saved while the journal cannot be confirmed.
      await expect(issuedCard(page)).toContainText(issued.ticket.number)
      await expect(pdfButton(page)).toHaveCount(0)
      await expect(issuedCard(page)).toContainText(STALE_HINT)
      // The journal export is blocked for the same reason.
      await expect(csvButton(page)).toHaveAttribute('aria-disabled', 'true')
      await expect(page.getByText('Експорт стане доступним після успішного оновлення стану.')).toBeVisible()
      expect(downloads).toEqual([])

      // After a successful refresh both come back.
      await page.unroute('**/api/queue')
      await page.getByRole('button', { name: 'Спробувати ще раз' }).click()
      await expect(page.getByText('Не вдалося оновити стан черги')).toHaveCount(0)
      await expect(pdfButton(page)).toBeVisible()
      await expect(issuedCard(page)).not.toContainText('PDF стане доступним')
      await expect(csvButton(page)).not.toHaveAttribute('aria-disabled', 'true')
      const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
      expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
      expect(await api.queue()).toMatchObject({ tickets: [issued.ticket] })
    })
  })

  test.describe('PDF error does not carry over', () => {
    test.use({ strictDiagnostics: false }) // the 500 for the font is expected

    test('a new ticket, and a new demo session, start without the previous PDF error text', async ({ page }) => {
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      await page.route('**/assets/NotoSans-*.ttf', (route) => route.fulfill({ status: 500, body: 'font unavailable' }))
      await pdfButton(page).click()
      await expect(page.getByText(PDF_FAILURE_TEXT)).toBeVisible()
      await page.unroute('**/assets/NotoSans-*.ttf')

      // next ticket in the same session
      const second = (await issueViaUi(page, 'Regular')).body as IssueResponse
      await expect(issuedCard(page)).toContainText(second.ticket.number)
      await expect(page.getByText(PDF_FAILURE_TEXT)).toHaveCount(0)
      await expect(pdfButton(page)).toBeEnabled()

      // fail again, then reset and issue a new B-001 of the new session
      await page.route('**/assets/NotoSans-*.ttf', (route) => route.fulfill({ status: 500, body: 'font unavailable' }))
      await pdfButton(page).click()
      await expect(page.getByText(PDF_FAILURE_TEXT)).toBeVisible()
      await page.unroute('**/assets/NotoSans-*.ttf')
      await resetButton(page).click()
      await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
      await expect(page.getByText(PDF_FAILURE_TEXT)).toHaveCount(0)
      await issueViaUi(page, 'Currency')
      await expect(issuedCard(page)).toContainText('B-001')
      await expect(page.getByText(PDF_FAILURE_TEXT)).toHaveCount(0)
      const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
      expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
    })
  })

  test.describe('the click re-reads the queue before building the file', () => {
    test.use({ strictDiagnostics: false }) // one case injects a 503

    test("another visitor's reset between the issue and the click: no file, the card explains, no second POST", async ({ page, api }) => {
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      const calls = recordApiCalls(page)
      const downloads = recordDownloads(page)
      await api.reset() // the shared demo is reset by someone else, and a new B-001 appears
      await api.issue('Regular')

      await pdfButton(page).click()
      await expect(page.getByRole('region', { name: 'Демо скинуто' })).toBeVisible()
      await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
      await page.waitForTimeout(500) // a file, if one were made, would have been saved by now
      expect(downloads, 'a ticket of the old session must not become a PDF').toEqual([])
      expect(calls, 'one read-only GET and nothing else').toEqual([QUEUE_GET])
      expect((await api.queue()).tickets.map((t) => [t.number, t.serviceType])).toEqual([['B-001', 'Regular']])
    })

    test('the ticket is not in the journal of the same session (intercepted GET): "Талона немає в журналі", no file', async ({ page }) => {
      await openBoard(page)
      const mine = ((await issueViaUi(page, 'Currency')).body as IssueResponse).ticket
      const downloads = recordDownloads(page)
      await page.route('**/api/queue', async (route) => {
        const response = await route.fetch()
        const body = await response.json()
        body.tickets = body.tickets.filter((t: { number: string }) => t.number !== mine.number)
        await route.fulfill({ response, json: body }) // artificial snapshot: tests the UI state only
      })
      await pdfButton(page).click()
      await expect(page.getByRole('region', { name: 'Талона немає в журналі' })).toBeVisible()
      await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
      await page.waitForTimeout(500)
      expect(downloads).toEqual([])
    })

    test('the re-read fails (503): no file, no POST; the card says why and the button returns after a refresh', async ({ page, api }) => {
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      const before = await api.queue()
      const calls = recordApiCalls(page)
      const downloads = recordDownloads(page)
      await page.route('**/api/queue', (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }))

      await pdfButton(page).click()
      await expect(issuedCard(page)).toContainText(STALE_HINT)
      await expect(pdfButton(page)).toHaveCount(0)
      await page.waitForTimeout(500)
      expect(downloads).toEqual([])
      expect(mutations(calls)).toEqual([])
      expect(await api.queue()).toEqual(before)

      await page.unroute('**/api/queue')
      await page.getByRole('button', { name: 'Спробувати ще раз' }).click()
      await expect(pdfButton(page)).toBeVisible()
      await expect(issuedCard(page)).not.toContainText(STALE_HINT)
    })
  })

  test('a double click and repeated Enter on the PDF button give one file and one read-only GET', async ({ page }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    const calls = recordApiCalls(page)
    const downloads = recordDownloads(page)

    await pdfButton(page).click({ clickCount: 2, delay: 0 })
    await expect.poll(() => downloads.length).toBe(1)
    await pdfButton(page).focus()
    for (let i = 0; i < 4; i++) await page.keyboard.press('Enter')
    await expect.poll(() => downloads.length, { message: 'repeated Enter while the file is being made' }).toBeGreaterThanOrEqual(2)
    await page.waitForTimeout(500)
    // every started save is exactly one GET and one file; none of them is an issue request
    expect(calls.filter((c) => c === QUEUE_GET)).toHaveLength(downloads.length)
    expect(mutations(calls)).toEqual([])
    expect(downloads.every((name) => name === 'QueueBoard-B-001.pdf')).toBe(true)
    await expect(pdfButton(page)).toBeFocused()
  })

  test.describe('QA-7 the PDF button is inactive while an issue or reset request is pending', () => {
    test('pending issue POST: aria-disabled, a forced click or key sends nothing and makes no file; the answer is applied in full', async ({ page, api }) => {
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      const gate = deferred()
      await page.route('**/api/tickets', async (route) => {
        await gate.promise // the POST reaches the server only after the attempts below (slow link)
        await route.continue()
      })
      const calls = recordApiCalls(page)
      const downloads = recordDownloads(page)
      await issueButton(page).click()
      await expect(page.getByText('Видаємо талон… Зачекайте на відповідь сервера.')).toBeVisible()

      await expect(pdfButton(page)).toHaveAttribute('aria-disabled', 'true')
      await expect(pdfButton(page)).toBeDisabled()
      await pdfButton(page).click({ force: true })
      await pdfButton(page).focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space')
      await page.waitForTimeout(500) // a re-check GET or a file would have started by now
      expect(downloads).toEqual([])
      expect(calls, 'only the pending POST: no re-check GET while it is in flight').toEqual(['POST /api/tickets'])
      gate.resolve()

      // the 201 snapshot is applied: B-002 is on the card, the journal has both rows and equals the server
      await expect(issuedCard(page)).toContainText('B-002')
      await expect(page.getByRole('region', { name: 'Талона немає в журналі' })).toHaveCount(0)
      const server = await api.queue()
      expect(server.tickets.map((t) => t.number)).toEqual(['B-001', 'B-002'])
      await expectJournalMatches(page, server)
      await expect(pdfButton(page)).toBeEnabled()
      await expect(pdfButton(page)).not.toHaveAttribute('aria-disabled', 'true')

      // and the button works again, for the new ticket
      const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
      expect(download.suggestedFilename()).toBe('QueueBoard-B-002.pdf')
      expect(calls.slice(1), 'after the POST: one read-only GET for the click').toEqual([QUEUE_GET])
    })

    test('pending reset: aria-disabled, nothing sent, no file; after the answer the board is empty like the server', async ({ page, api }) => {
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      const gate = deferred()
      await page.route('**/api/demo/reset', async (route) => {
        await gate.promise
        await route.continue()
      })
      const calls = recordApiCalls(page)
      const downloads = recordDownloads(page)
      await resetButton(page).click()
      await expect(page.getByText('Скидаємо демо…')).toBeVisible()

      await expect(pdfButton(page)).toHaveAttribute('aria-disabled', 'true')
      await pdfButton(page).click({ force: true })
      await page.waitForTimeout(500)
      expect(downloads).toEqual([])
      expect(calls, 'only the pending reset: no re-check GET while it is in flight').toEqual(['POST /api/demo/reset'])
      gate.resolve()

      await expect(page.getByText(/Демо скинуто\. Черга повернулася/)).toBeVisible()
      const server = await api.queue()
      expect(server.tickets).toEqual([])
      await expectJournalMatches(page, server) // not the old journal of the old session
      await expectEmptyTicketCard(page)
      await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
      expect(downloads).toEqual([])
    })
  })

  test.describe('unknown outcome', () => {
    test.use({ strictDiagnostics: false }) // the aborted POST is expected

    for (const [name, withEarlierTicket] of [
      ['no earlier ticket', false],
      ['an earlier confirmed ticket exists', true],
    ] as const) {
      test(`aborted POST (${name}): "Результат видачі невідомий" offers no download`, async ({ page, api }) => {
        await openBoard(page)
        if (withEarlierTicket) await issueViaUi(page, 'Currency')
        const posts: string[] = []
        page.on('request', (r) => {
          if (isTicketPost(r)) posts.push(r.url())
        })
        await page.route('**/api/tickets', (route) => route.abort('failed'))
        await page.getByRole('button', { name: /^Видати (новий )?талон$/ }).click()

        await expect(unknownCard(page)).toBeVisible()
        await expect(page.getByRole('button', { name: /Завантажити талон/ })).toHaveCount(0)
        expect(posts, 'exactly one aborted POST, no retry').toHaveLength(1)
        await page.unrouteAll({ behavior: 'wait' })
        expect((await api.queue()).tickets).toHaveLength(withEarlierTicket ? 1 : 0)
      })
    }
  })

  test.describe('forced PDF failure', () => {
    test.use({ strictDiagnostics: false }) // the 500 for the font is expected

    test('font 500 -> error text, nothing issued, no file; after unrouting a retry saves the PDF', async ({ page, api }) => {
      await openBoard(page)
      const issued = (await issueViaUi(page, 'Currency')).body as IssueResponse
      const before = await api.queue()
      const calls = recordApiCalls(page)
      const downloads = recordDownloads(page)

      await page.route('**/assets/NotoSans-*.ttf', (route) => route.fulfill({ status: 500, body: 'font unavailable' }))
      await pdfButton(page).click()
      await expect(page.getByText(PDF_FAILURE_TEXT)).toBeVisible()
      await expect(pdfButton(page)).toBeEnabled()
      expect(downloads, 'no file after a failed build').toEqual([])
      expect(calls, 'the failed attempt re-read the queue once and sent nothing else').toEqual([QUEUE_GET])
      expect(await api.queue(), 'nothing was issued or changed').toEqual(before)
      await expect(issuedCard(page)).toContainText(issued.ticket.number)

      await page.unroute('**/assets/NotoSans-*.ttf')
      const [download] = await Promise.all([page.waitForEvent('download'), pdfButton(page).click()])
      expect(download.suggestedFilename()).toBe('QueueBoard-B-001.pdf')
      const bytes = await downloadBytes(download)
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-')
      expect((await readPdf(bytes)).text).toContain('B-001')
      await expect(page.getByText(PDF_FAILURE_TEXT)).toHaveCount(0)
      expect(calls, 'the retry is one more read-only GET').toEqual([QUEUE_GET, QUEUE_GET])
      expect(mutations(calls)).toEqual([])
      expect(await api.queue()).toEqual(before)
    })
  })
})

test.describe('UX-05 journal CSV', () => {
  test('empty journal: the button is unavailable (aria-disabled) with an explanation; a click saves and sends nothing', async ({ page }) => {
    await openBoard(page)
    const button = csvButton(page)
    await expect(button).toBeVisible()
    await expect(button).toHaveAttribute('aria-disabled', 'true')
    await expect(button).toBeDisabled()
    const hint = page.locator(`#${await button.getAttribute('aria-describedby')}`)
    await expect(hint).toHaveText('Експорт стане доступним після першого талона.')

    const calls = recordApiCalls(page)
    const downloads = recordDownloads(page)
    await button.click({ force: true }) // Playwright waits for an enabled button otherwise
    await button.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await expect(button).toBeFocused() // still focusable, as for the other unavailable buttons
    await page.waitForTimeout(500) // a download would have started by now
    expect(downloads).toEqual([])
    expect(calls).toEqual([])
  })

  test('two tickets: QueueBoard-journal-<session>.csv with BOM, ";" and CRLF; rows equal the API; the click changes nothing', async ({ page, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    await issueViaUi(page, 'Regular')
    const server = await api.queue()
    expect(server.tickets).toHaveLength(2)
    const button = csvButton(page)
    await expect(button).not.toHaveAttribute('aria-disabled', 'true')
    await expect(button).toBeEnabled()
    await expect(button).not.toHaveAttribute('aria-describedby', /.+/)

    const calls = recordApiCalls(page)
    const cardBefore = await issuedCard(page).innerText()
    const tableBefore = await journalTable(page).innerText()
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
    expect(download.suggestedFilename()).toBe(`QueueBoard-journal-${server.demoSessionId}.csv`)

    const csv = readCsv(await downloadBytes(download))
    expect(csv.hasBom, 'UTF-8 BOM').toBe(true)
    expect(csv.crlfOnly, 'CRLF line ends, trailing CRLF, no bare LF or CR').toBe(true)
    expect(csv.rows[0]).toEqual(['Талон', 'Мітка', 'Послуга', 'Вікно', 'Очікування, хв', 'Орієнтовний початок', 'Статус'])
    expect(csv.text.split('\r\n')[0]).toBe('Талон;Мітка;Послуга;Вікно;Очікування, хв;Орієнтовний початок;Статус')
    // Literal rows of the reference scenario ...
    expect(csv.rows.slice(1)).toEqual([
      ['B-001', DEMO_LABEL, 'Валютна', '№ 01', '2', '09:02', 'Очікує'],
      ['B-002', '', 'Звичайна', '№ 02', '4', '09:04', 'Очікує'],
    ])
    // ... and the same rows derived from the server journal.
    expect(csv.rows.slice(1)).toEqual(
      server.tickets.map((t) => [
        t.number,
        t.number === 'B-001' ? DEMO_LABEL : '',
        t.serviceType === 'Currency' ? 'Валютна' : 'Звичайна',
        `№ ${t.windowId}`,
        String(t.estimatedWaitMinutes),
        t.estimatedStartAt,
        t.status === 'Waiting' ? 'Очікує' : t.status,
      ]),
    )

    // Nothing was sent, nothing changed; saving again gives the same bytes.
    const again = await Promise.all([page.waitForEvent('download'), button.click()])
    expect(await downloadBytes(again[0])).toEqual(await downloadBytes(download))
    expect(calls, 'no API request for the export').toEqual([])
    expect(await api.queue()).toEqual(server)
    expect(await issuedCard(page).innerText()).toBe(cardBefore)
    expect(await journalTable(page).innerText()).toBe(tableBefore)
    await expectJournalMatches(page, server as QueueSnapshot)
  })
})
