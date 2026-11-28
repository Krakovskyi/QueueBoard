// API contract types, reference data and small helpers for the QueueBoard E2E suite.
import { expect, type APIRequestContext, type Page, type Request, type Response } from '@playwright/test'

export type ServiceType = 'Regular' | 'Currency'

export interface QueueWindow {
  id: string
  serviceTypes: string[]
  currentOperationRemainingMinutes: number
  nextAvailableWaitMinutes: number
  waitingTicketCount: number
}

export interface Ticket {
  number: string
  serviceType: string
  windowId: string
  estimatedWaitMinutes: number
  estimatedStartAt: string
  status: string
}

export interface QueueSnapshot {
  now: string
  /** Opaque id of the current demo session: new on process start and on every reset. */
  demoSessionId?: string
  windows: QueueWindow[]
  tickets: Ticket[]
}

export interface IssueResponse {
  ticket: Ticket
  queue: QueueSnapshot
}

/** Fixed demo configuration: windows 01-05, remaining minutes 2/4/5/6/7, 01/04 also serve Currency. */
export const INITIAL_WINDOWS: ReadonlyArray<QueueWindow> = [
  { id: '01', serviceTypes: ['Regular', 'Currency'], currentOperationRemainingMinutes: 2, nextAvailableWaitMinutes: 2, waitingTicketCount: 0 },
  { id: '02', serviceTypes: ['Regular'], currentOperationRemainingMinutes: 4, nextAvailableWaitMinutes: 4, waitingTicketCount: 0 },
  { id: '03', serviceTypes: ['Regular'], currentOperationRemainingMinutes: 5, nextAvailableWaitMinutes: 5, waitingTicketCount: 0 },
  { id: '04', serviceTypes: ['Regular', 'Currency'], currentOperationRemainingMinutes: 6, nextAvailableWaitMinutes: 6, waitingTicketCount: 0 },
  { id: '05', serviceTypes: ['Regular'], currentOperationRemainingMinutes: 7, nextAvailableWaitMinutes: 7, waitingTicketCount: 0 },
]

export const DURATION: Record<ServiceType, number> = { Regular: 3, Currency: 5 }

export const DEMO_LABEL = 'CLienofBank1 (демо)'

/** "09:00" + minutes -> "HH:mm" (simulation clock). */
export function startAt(waitMinutes: number): string {
  const total = 9 * 60 + waitMinutes
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** Thin wrapper over the real HTTP API (no mocks). */
export class QueueApi {
  constructor(private readonly request: APIRequestContext) {}

  async reset(): Promise<QueueSnapshot> {
    const response = await this.request.post('/api/demo/reset')
    expect(response.status(), 'POST /api/demo/reset').toBe(200)
    return (await response.json()) as QueueSnapshot
  }

  async queue(): Promise<QueueSnapshot> {
    const response = await this.request.get('/api/queue')
    expect(response.status(), 'GET /api/queue').toBe(200)
    return (await response.json()) as QueueSnapshot
  }

  async issue(serviceType: ServiceType): Promise<IssueResponse> {
    const response = await this.request.post('/api/tickets', { data: { serviceType } })
    expect(response.status(), `POST /api/tickets ${serviceType}`).toBe(201)
    return (await response.json()) as IssueResponse
  }
}

export const isTicketPost = (request: Request): boolean =>
  request.method() === 'POST' && new URL(request.url()).pathname === '/api/tickets'

export const isResetPost = (request: Request): boolean =>
  request.method() === 'POST' && new URL(request.url()).pathname === '/api/demo/reset'

export const isQueueGet = (response: Response): boolean =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/queue'

export const isComparisonGet = (response: Response): boolean =>
  response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/comparison'

// ---------------------------------------------------------------------------
// UI helpers (accessible locators only)

export const windowsRegion = (page: Page) => page.getByRole('region', { name: 'Вікна обслуговування' })
export const windowCard = (page: Page, id: string) => windowsRegion(page).getByRole('listitem', { name: `№ ${id}` })
export const issueButton = (page: Page) => page.getByRole('button', { name: /^Видати (новий )?талон$/ })
export const resetButton = (page: Page) => page.getByRole('button', { name: 'Скинути демо' })
export const refreshButton = (page: Page) => page.getByRole('button', { name: 'Оновити', exact: true })
export const regularRadio = (page: Page) => page.getByRole('radio', { name: /Звичайна операція/ })
export const currencyRadio = (page: Page) => page.getByRole('radio', { name: /Валютна операція/ })
export const journalTable = (page: Page) => page.getByRole('table', { name: /Журнал талонів/ })
export const ticketCard = (page: Page) =>
  page.getByRole('region', {
    name: /^(Поточний талон|Талон видано|Результат видачі невідомий|Демо скинуто|Талона немає в журналі)$/,
  })

/** Opens the board and waits until a server snapshot is rendered (issue button enabled). */
export async function openBoard(page: Page, path = '/'): Promise<QueueSnapshot> {
  const queueResponse = page.waitForResponse(isQueueGet)
  await page.goto(path)
  const response = await queueResponse
  expect(response.status()).toBe(200)
  const snapshot = (await response.json()) as QueueSnapshot
  await expect(windowsRegion(page).getByRole('listitem')).toHaveCount(5)
  await expect(issueButton(page)).toBeEnabled()
  return snapshot
}

const capability = (types: string[]): string =>
  types.includes('Currency') ? 'Звичайні + валютні' : 'Лише звичайні'

/** Every window card shows exactly the server values for current op, wait for a new client, count, capability. */
export async function expectWindowsMatch(page: Page, snapshot: QueueSnapshot): Promise<void> {
  await expect(windowsRegion(page).getByRole('listitem')).toHaveCount(snapshot.windows.length)
  for (const w of snapshot.windows) {
    const card = windowCard(page, w.id)
    await expect(card).toContainText(capability(w.serviceTypes))
    await expect(card).toContainText(`Поточна операція: ще ${w.currentOperationRemainingMinutes} хв`)
    await expect(card).toContainText(`${w.nextAvailableWaitMinutes} хв Очікування нового клієнта`)
    await expect(card).toContainText(`У черзі: ${w.waitingTicketCount}`)
  }
}

const journalLabel = (number: string) => (number === 'B-001' ? `B-001 · ${DEMO_LABEL}` : number)
const shortService = (type: string) => (type === 'Currency' ? 'Валютна' : 'Звичайна')

/** Journal rows equal the server ticket list, in order (label rule BR-07 included). */
export async function expectJournalMatches(page: Page, snapshot: QueueSnapshot): Promise<void> {
  const table = journalTable(page)
  const rows = table.locator('tbody tr')
  if (snapshot.tickets.length === 0) {
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toHaveText('Виданих талонів поки немає.')
  } else {
    await expect(rows).toHaveCount(snapshot.tickets.length)
    const expected = snapshot.tickets.map((t) =>
      [journalLabel(t.number), shortService(t.serviceType), `№ ${t.windowId}`, `${t.estimatedWaitMinutes} хв · ${t.estimatedStartAt}`, t.status === 'Waiting' ? 'Очікує' : t.status].join(' | '),
    )
    await expect
      .poll(async () =>
        rows.evaluateAll((trs) =>
          trs.map((tr) =>
            Array.from(tr.querySelectorAll('th, td'))
              .map((c) => (c.textContent ?? '').trim())
              .join(' | '),
          ),
        ),
      )
      .toEqual(expected)
  }
  await expect(page.getByText(`Видано: ${snapshot.tickets.length}`, { exact: true })).toBeVisible()
}

/** Ticket card shows the confirmed ticket from the 201 response. */
export async function expectTicketCard(page: Page, ticket: Ticket): Promise<void> {
  const card = page.getByRole('region', { name: 'Талон видано' })
  await expect(card).toBeVisible()
  await expect(card).toContainText(ticket.number)
  await expect(card).toContainText(ticket.serviceType === 'Currency' ? 'Валютна операція' : 'Звичайна операція')
  await expect(card).toContainText(`Призначене вікно № ${ticket.windowId}`)
  await expect(card).toContainText(`Орієнтовне очікування ${ticket.estimatedWaitMinutes} хв`)
  await expect(card).toContainText(`Орієнтовний початок: ${ticket.estimatedStartAt}`)
  // BR-09 / QA-5: the caveat sits inside the ticket card, next to the ETA.
  await expect(card).toContainText('Прогноз до початку операції, не гарантія.')
}

export async function expectEmptyTicketCard(page: Page): Promise<void> {
  const card = page.getByRole('region', { name: 'Поточний талон' })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Ще немає талона')
}

/** Clicks the issue button and returns the real POST payload and 201/4xx response. */
export async function issueViaUi(page: Page, service: ServiceType): Promise<{ payload: unknown; status: number; body: unknown }> {
  await (service === 'Currency' ? currencyRadio(page) : regularRadio(page)).check()
  const requestPromise = page.waitForRequest(isTicketPost)
  const responsePromise = page.waitForResponse((r) => isTicketPost(r.request()))
  await issueButton(page).click()
  const request = await requestPromise
  const response = await responsePromise
  return { payload: request.postDataJSON(), status: response.status(), body: await response.json() }
}

export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
