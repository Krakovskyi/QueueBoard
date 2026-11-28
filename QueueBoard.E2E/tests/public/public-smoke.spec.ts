// T12 / T13.6 — opt-in public smoke (npm run test:public). Never part of `npm test`.
// Rules: explicit HTTPS allowlist (QB_PUBLIC_APP_URL, QB_PUBLIC_STANDBY_URL); at most 20 app API/readiness
// requests per run (counted from request events and asserted); no retry, no loop, no negative/malformed/load
// requests; reset is never called (another visitor's tickets are never deleted). Ticket checks are relative and
// response-coherent; exact walkthrough values are asserted only when the response proves there was no interleaving.
import { expect, test, type Page, type Response } from '@playwright/test'
import { resolvePublicTargets, type PublicTargets } from '../support/targets'
import { INITIAL_WINDOWS, startAt, type IssueResponse, type QueueSnapshot } from '../support/queue'

const MAX_APP_REQUESTS = 20
const CAPACITY = 200

test.describe.configure({ retries: 0 })

function expectCoherent(own: IssueResponse, pre: QueueSnapshot | null): void {
  const { ticket, queue } = own
  expect(ticket.serviceType).toBe('Currency')
  expect(['01', '04']).toContain(ticket.windowId)
  expect(ticket.status).toBe('Waiting')
  expect(ticket.estimatedStartAt).toBe(startAt(ticket.estimatedWaitMinutes))
  // The response snapshot is taken atomically right after this ticket was appended.
  expect(queue.tickets.at(-1)).toEqual(ticket)
  const assigned = queue.windows.find((w) => w.id === ticket.windowId)!
  expect(assigned.nextAvailableWaitMinutes, 'assigned load = own wait + 5').toBe(ticket.estimatedWaitMinutes + 5)
  // Earliest eligible window (lower ID on ties) at the moment of allocation.
  const other = queue.windows.find((w) => w.id === (ticket.windowId === '01' ? '04' : '01'))!
  if (ticket.windowId === '01') expect(ticket.estimatedWaitMinutes).toBeLessThanOrEqual(other.nextAvailableWaitMinutes)
  else expect(ticket.estimatedWaitMinutes).toBeLessThan(other.nextAvailableWaitMinutes)
  // Relative check only when the response proves nothing interleaved since the pre-snapshot
  // (same demo session, exactly one more ticket).
  const sameSession = pre !== null && (pre.demoSessionId === undefined || pre.demoSessionId === queue.demoSessionId)
  if (pre && sameSession && queue.tickets.length === pre.tickets.length + 1) {
    for (const w of queue.windows) {
      const before = pre.windows.find((x) => x.id === w.id)!
      expect(w.nextAvailableWaitMinutes).toBe(before.nextAvailableWaitMinutes + (w.id === ticket.windowId ? 5 : 0))
    }
  }
}

async function issueFx(page: Page): Promise<IssueResponse> {
  await page.getByRole('radio', { name: /Валютна операція/ }).check()
  const request = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/tickets')
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/tickets')
  await page.getByRole('button', { name: /^Видати (новий )?талон$/ }).click()
  expect((await request).postDataJSON()).toEqual({ serviceType: 'Currency' })
  const res = await response
  if (res.status() !== 201) throw new Error(`NOT VERIFIED: own POST returned ${res.status()} ${await res.text()}`)
  const body = (await res.json()) as IssueResponse
  const card = page.getByRole('region', { name: 'Талон видано' })
  await expect(card).toContainText(body.ticket.number)
  await expect(card).toContainText(`№ ${body.ticket.windowId}`)
  await expect(card).toContainText(`Орієнтовний початок: ${body.ticket.estimatedStartAt}`)
  return body
}

test('T13.6 public smoke: standby -> /healthz -> app, two FX coherent, comparison read-only, bounded requests', async ({ page }) => {
  test.setTimeout(180_000)
  let targets: PublicTargets
  try {
    targets = resolvePublicTargets()
  } catch (error) {
    throw new Error(`${(error as Error).message} Nothing was requested.`)
  }

  const appRequests: string[] = []
  const blocked: string[] = []
  const isAppApi = (url: URL) => url.origin === targets.appOrigin && (url.pathname === '/healthz' || url.pathname.startsWith('/api/'))
  page.context().on('request', (r) => {
    const url = new URL(r.url())
    if (isAppApi(url)) appRequests.push(`${r.method()} ${url.pathname}`)
  })
  await page.context().route(
    (url) => (url.protocol === 'http:' || url.protocol === 'https:') && !targets.allowedOrigins.has(url.origin),
    async (route) => {
      blocked.push(route.request().url())
      await route.abort('blockedbyclient')
    },
  )

  // 1. Static standby page wakes the app with one readiness request.
  const health = page.waitForResponse((r) => r.url() === `${targets.appOrigin}/healthz`, { timeout: 90_000 })
  await page.goto(targets.standbyUrl)
  const healthResponse = await health
  expect(healthResponse.status()).toBe(200)
  const healthBody = await healthResponse.json()
  expect(healthBody.ready).toBe(true)
  await expect(page.getByRole('status')).toHaveText('Демо готове.', { timeout: 30_000 })

  // 2. Open the app from the standby link.
  const firstQueue = page.waitForResponse((r: Response) => r.request().method() === 'GET' && r.url() === `${targets.appOrigin}/api/queue`, { timeout: 90_000 })
  await page.getByRole('link', { name: 'Відкрити QueueBoard' }).click()
  await page.waitForURL((url) => url.origin === targets.appOrigin)
  const pre = (await (await firstQueue).json()) as QueueSnapshot
  expect(pre.now).toBe('09:00')
  expect(pre.windows.map((w) => [w.id, w.serviceTypes, w.currentOperationRemainingMinutes])).toEqual(
    INITIAL_WINDOWS.map((w) => [w.id, w.serviceTypes, w.currentOperationRemainingMinutes]),
  )
  await expect(page.getByRole('region', { name: 'Вікна обслуговування' }).getByRole('listitem')).toHaveCount(5)
  await expect(page.getByRole('note')).toContainText('Спільне демо')
  if (pre.tickets.length > CAPACITY - 2) {
    throw new Error(`NOT VERIFIED: shared demo has ${pre.tickets.length} tickets (capacity ${CAPACITY}); reset is not allowed here.`)
  }
  const emptyAtStart = pre.tickets.length === 0
  test.info().annotations.push({ type: 'pre-state', description: `${pre.tickets.length} existing tickets` })

  // 3. Two FX through the UI, each verified against its own 201 response.
  const first = await issueFx(page)
  expectCoherent(first, pre)
  if (emptyAtStart && first.ticket.number === 'B-001' && first.queue.tickets.length === 1) {
    // A new B-001 in a one-ticket snapshot means the queue was at its initial state when this ticket was allocated.
    expect(first.ticket).toMatchObject({ windowId: '01', estimatedWaitMinutes: 2, estimatedStartAt: '09:02' })
  }
  const second = await issueFx(page)
  expectCoherent(second, first.queue)
  if (
    first.ticket.number === 'B-001' &&
    second.ticket.number === 'B-002' &&
    second.queue.tickets.length === 2 &&
    second.queue.demoSessionId === first.queue.demoSessionId
  ) {
    expect(second.ticket).toMatchObject({ windowId: '04', estimatedWaitMinutes: 6, estimatedStartAt: '09:06' })
    expect(second.queue.windows.filter((w) => w.id === '01' || w.id === '04').map((w) => w.nextAvailableWaitMinutes)).toEqual([7, 11])
  }

  // 4. Comparison C (read-only, server-computed).
  const calc = page.waitForResponse((r) => r.url() === `${targets.appOrigin}/api/comparison`)
  await page.getByRole('link', { name: 'Порівняння стратегій · C' }).click()
  const comparison = await (await calc).json()
  const totals = Object.fromEntries(comparison.strategies.map((s: { id: string; totals: unknown }) => [s.id, s.totals]))
  expect([totals.A.all.meanSeconds, totals.B.all.meanSeconds]).toEqual([440, 430])
  expect([totals.A.currency.meanSeconds, totals.B.currency.meanSeconds]).toEqual([390, 570])
  expect([totals.A.currency.maxMinutes, totals.B.currency.maxMinutes]).toEqual([11, 13])
  await expect(page.getByRole('region', { name: 'Середнє очікування · всі 12' })).toContainText('7:20')
  await expect(page.getByRole('region', { name: 'Середнє очікування · всі 12' })).toContainText('7:10')

  // 5. Back to the board: the UI shows exactly the server's current journal.
  const back = page.waitForResponse((r) => r.request().method() === 'GET' && r.url() === `${targets.appOrigin}/api/queue`)
  await page.getByRole('link', { name: 'Табло черги' }).click()
  const now = (await (await back).json()) as QueueSnapshot
  await expect(page.getByText(`Видано: ${now.tickets.length}`, { exact: true })).toBeVisible()
  const ownStillListed = [first.ticket.number, second.ticket.number].every((n) => now.tickets.some((t) => t.number === n))
  test.info().annotations.push({ type: 'own tickets listed after return', description: String(ownStillListed) })

  // 6. Bounds: no off-allowlist traffic, no polling, at most 20 app API/readiness requests.
  test.info().annotations.push({ type: 'app API/readiness requests', description: `${appRequests.length}: ${appRequests.join(', ')}` })
  expect(blocked, 'requests outside the HTTPS allowlist').toEqual([])
  expect(appRequests.filter((r) => r === 'POST /api/demo/reset'), 'reset must never be called').toEqual([])
  expect(appRequests.filter((r) => r === 'POST /api/tickets')).toHaveLength(2)
  expect(appRequests.filter((r) => r === 'GET /api/queue').length, 'no background polling').toBeLessThanOrEqual(3)
  expect(appRequests.length).toBeLessThanOrEqual(MAX_APP_REQUESTS)
})
