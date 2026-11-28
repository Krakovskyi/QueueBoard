// HTTP client for the QueueBoard API. Relative URLs only: the UI is served
// from the same origin as the API (the Vite dev server proxies /api).
// The UI never computes allocation or ETA; it renders server snapshots.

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
  windows: QueueWindow[]
  tickets: Ticket[]
  /**
   * Opaque id of the current demo session; changes on every successful reset.
   * Optional so the UI keeps working with a server that does not send it.
   */
  demoSessionId?: string | null
}

export interface GroupTotals {
  sumMinutes: number
  count: number
  meanSeconds: number | null
  maxMinutes: number | null
}

export interface StrategyTotals {
  all: GroupTotals
  regular: GroupTotals
  currency: GroupTotals
}

export interface Assignment {
  client: string
  serviceType: string
  windowId: string
  waitMinutes: number
}

export interface StrategyResult {
  id: string
  assignments: Assignment[]
  totals: StrategyTotals
}

export interface ComparisonResult {
  simulationStart: string
  durations: Record<string, number>
  order: string[]
  strategies: StrategyResult[]
}

/**
 * Client-side timeout for every request. A ticket POST that does not complete
 * within this time is reported as an unknown outcome and is never retried.
 */
export const REQUEST_TIMEOUT_MS = 30_000

// ---------------------------------------------------------------------------
// Runtime shape checks (a response that does not match is "unparseable").

type JsonObject = Record<string, unknown>

const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const isNumberOrNull = (v: unknown): v is number | null => v === null || isNumber(v)

const isString = (v: unknown): v is string => typeof v === 'string'

function isQueueWindow(v: unknown): v is QueueWindow {
  return (
    isObject(v) &&
    isString(v.id) &&
    Array.isArray(v.serviceTypes) &&
    v.serviceTypes.every(isString) &&
    isNumber(v.currentOperationRemainingMinutes) &&
    isNumber(v.nextAvailableWaitMinutes) &&
    isNumber(v.waitingTicketCount)
  )
}

function isTicket(v: unknown): v is Ticket {
  return (
    isObject(v) &&
    isString(v.number) &&
    isString(v.serviceType) &&
    isString(v.windowId) &&
    isNumber(v.estimatedWaitMinutes) &&
    isString(v.estimatedStartAt) &&
    isString(v.status)
  )
}

export function isQueueSnapshot(v: unknown): v is QueueSnapshot {
  return (
    isObject(v) &&
    isString(v.now) &&
    Array.isArray(v.windows) &&
    v.windows.every(isQueueWindow) &&
    Array.isArray(v.tickets) &&
    v.tickets.every(isTicket) &&
    (v.demoSessionId === undefined || v.demoSessionId === null || isString(v.demoSessionId))
  )
}

function isGroupTotals(v: unknown): v is GroupTotals {
  return (
    isObject(v) &&
    isNumber(v.sumMinutes) &&
    isNumber(v.count) &&
    isNumberOrNull(v.meanSeconds) &&
    isNumberOrNull(v.maxMinutes)
  )
}

function isAssignment(v: unknown): v is Assignment {
  return (
    isObject(v) &&
    isString(v.client) &&
    isString(v.serviceType) &&
    isString(v.windowId) &&
    isNumber(v.waitMinutes)
  )
}

function isStrategyResult(v: unknown): v is StrategyResult {
  return (
    isObject(v) &&
    isString(v.id) &&
    Array.isArray(v.assignments) &&
    v.assignments.every(isAssignment) &&
    isObject(v.totals) &&
    isGroupTotals(v.totals.all) &&
    isGroupTotals(v.totals.regular) &&
    isGroupTotals(v.totals.currency)
  )
}

function isComparisonResult(v: unknown): v is ComparisonResult {
  return (
    isObject(v) &&
    isString(v.simulationStart) &&
    isObject(v.durations) &&
    Object.values(v.durations).every(isNumber) &&
    Array.isArray(v.order) &&
    v.order.every(isString) &&
    Array.isArray(v.strategies) &&
    v.strategies.every(isStrategyResult) &&
    v.strategies.some((s) => s.id === 'A') &&
    v.strategies.some((s) => s.id === 'B')
  )
}

function readErrorBody(v: unknown): { code: string | null; message: string | null } {
  if (!isObject(v)) return { code: null, message: null }
  return {
    code: isString(v.code) ? v.code : null,
    message: isString(v.message) && v.message.trim() !== '' ? v.message : null,
  }
}

// ---------------------------------------------------------------------------
// Transport

type HttpOutcome =
  | { kind: 'response'; status: number; body: unknown; parsed: boolean }
  | { kind: 'timeout' }
  | { kind: 'network' }
  | { kind: 'cancelled' }

interface RequestOptions {
  method: 'GET' | 'POST'
  body?: string
  signal?: AbortSignal
}

async function request(path: string, options: RequestOptions): Promise<HttpOutcome> {
  const controller = new AbortController()
  let timedOut = false
  // The timer covers headers AND body: it is cleared only after the body is read.
  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)

  const external = options.signal
  const onExternalAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onExternalAbort, { once: true })
  }

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  try {
    const response = await fetch(path, {
      method: options.method,
      headers,
      body: options.body,
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    })
    const text = await response.text()
    let body: unknown = undefined
    let parsed = false
    if (text.length > 0) {
      try {
        body = JSON.parse(text)
        parsed = true
      } catch {
        parsed = false
      }
    }
    return { kind: 'response', status: response.status, body, parsed }
  } catch {
    if (timedOut) return { kind: 'timeout' }
    if (external?.aborted) return { kind: 'cancelled' }
    return { kind: 'network' }
  } finally {
    window.clearTimeout(timer)
    external?.removeEventListener('abort', onExternalAbort)
  }
}

function describeReadFailure(outcome: HttpOutcome): string {
  switch (outcome.kind) {
    case 'timeout':
      return 'сервер не відповів за 30 секунд'
    case 'network':
      return 'немає з’єднання з сервером'
    case 'cancelled':
      return 'запит скасовано'
    case 'response':
      return outcome.status >= 200 && outcome.status < 300
        ? 'сервер повернув некоректну відповідь'
        : `сервер повернув код ${outcome.status}`
  }
}

// ---------------------------------------------------------------------------
// Endpoints

export type QueueLoadResult =
  | { ok: true; snapshot: QueueSnapshot }
  | { ok: false; reason: string }

export async function fetchQueue(): Promise<QueueLoadResult> {
  const outcome = await request('/api/queue', { method: 'GET' })
  if (outcome.kind === 'response' && outcome.status === 200 && isQueueSnapshot(outcome.body)) {
    return { ok: true, snapshot: outcome.body }
  }
  return { ok: false, reason: describeReadFailure(outcome) }
}

export type UnknownReason = 'timeout' | 'network' | 'invalid-response' | 'server-error'

export type IssueResult =
  | { kind: 'success'; ticket: Ticket; queue: QueueSnapshot }
  | { kind: 'rejected'; status: number; code: string | null; message: string }
  | { kind: 'unknown'; reason: UnknownReason }

const DEMO_LIMIT_MESSAGE = 'Демо заповнене. Скиньте демо.'

function fallbackRejectMessage(status: number): string {
  switch (status) {
    case 400:
      return 'Сервер відхилив запит як некоректний.'
    case 409:
      return 'Сервер відхилив видачу талона.'
    case 413:
      return 'Запит завеликий.'
    default:
      return `Сервер відхилив запит (код ${status}).`
  }
}

/**
 * POST /api/tickets. Never retried automatically.
 * - 201 with a valid body: success.
 * - 4xx: explicit refusal (server message shown, nothing created).
 * - timeout / network error / unparseable 201 / 5xx / other: outcome unknown.
 */
export async function issueTicket(serviceType: ServiceType): Promise<IssueResult> {
  const outcome = await request('/api/tickets', {
    method: 'POST',
    body: JSON.stringify({ serviceType }),
  })
  if (outcome.kind === 'timeout') return { kind: 'unknown', reason: 'timeout' }
  if (outcome.kind !== 'response') return { kind: 'unknown', reason: 'network' }

  if (outcome.status === 201) {
    const body = outcome.body
    if (isObject(body) && isTicket(body.ticket) && isQueueSnapshot(body.queue)) {
      return { kind: 'success', ticket: body.ticket, queue: body.queue }
    }
    return { kind: 'unknown', reason: 'invalid-response' }
  }

  if (outcome.status >= 400 && outcome.status < 500) {
    const error = readErrorBody(outcome.body)
    const message =
      error.code === 'demo_limit_reached'
        ? DEMO_LIMIT_MESSAGE
        : (error.message ?? fallbackRejectMessage(outcome.status))
    return { kind: 'rejected', status: outcome.status, code: error.code, message }
  }

  if (outcome.status >= 500) return { kind: 'unknown', reason: 'server-error' }
  return { kind: 'unknown', reason: 'invalid-response' }
}

export type ResetResult =
  | { kind: 'success'; queue: QueueSnapshot }
  | { kind: 'rejected'; status: number; message: string | null }
  | { kind: 'unknown'; reason: UnknownReason }

/** POST /api/demo/reset. Never retried automatically. */
export async function resetDemo(): Promise<ResetResult> {
  const outcome = await request('/api/demo/reset', { method: 'POST' })
  if (outcome.kind === 'timeout') return { kind: 'unknown', reason: 'timeout' }
  if (outcome.kind !== 'response') return { kind: 'unknown', reason: 'network' }
  if (outcome.status === 200) {
    return isQueueSnapshot(outcome.body)
      ? { kind: 'success', queue: outcome.body }
      : { kind: 'unknown', reason: 'invalid-response' }
  }
  if (outcome.status >= 400 && outcome.status < 500) {
    return { kind: 'rejected', status: outcome.status, message: readErrorBody(outcome.body).message }
  }
  if (outcome.status >= 500) return { kind: 'unknown', reason: 'server-error' }
  return { kind: 'unknown', reason: 'invalid-response' }
}

export type ComparisonLoadResult =
  | { ok: true; data: ComparisonResult }
  | { ok: false; cancelled: boolean; reason: string }

export async function fetchComparison(signal: AbortSignal): Promise<ComparisonLoadResult> {
  const outcome = await request('/api/comparison', { method: 'GET', signal })
  if (outcome.kind === 'response' && outcome.status === 200 && isComparisonResult(outcome.body)) {
    return { ok: true, data: outcome.body }
  }
  return {
    ok: false,
    cancelled: outcome.kind === 'cancelled',
    reason: describeReadFailure(outcome),
  }
}
