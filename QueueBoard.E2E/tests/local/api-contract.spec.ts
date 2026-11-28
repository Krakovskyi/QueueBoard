// T05 / T06 / T13.5 — real HTTP against the local production server (no browser, no interception).
// Every refusal must leave GET /api/queue unchanged. The 50-request burst runs only locally.
import { expect, test } from '../support/fixtures'
import { DURATION, INITIAL_WINDOWS, startAt, type IssueResponse, type QueueSnapshot, type ServiceType } from '../support/queue'

const INVALID_SERVICE_TYPE: Array<[string, string]> = [
  ['empty string', '{"serviceType":""}'],
  ['lower-case "currency"', '{"serviceType":"currency"}'],
  ['"FX"', '{"serviceType":"FX"}'],
  ['"1"', '{"serviceType":"1"}'],
  ['number 1', '{"serviceType":1}'],
  ['null', '{"serviceType":null}'],
  ['array []', '{"serviceType":[]}'],
  ['object {}', '{"serviceType":{}}'],
  ['boolean true', '{"serviceType":true}'],
  ['missing property', '{}'],
  ['wrong property case', '{"ServiceType":"Currency"}'],
  ['duplicate key (different values)', '{"serviceType":"Regular","serviceType":"Currency"}'],
  ['duplicate key (same value)', '{"serviceType":"Currency","serviceType":"Currency"}'],
  ['padded " Regular"', '{"serviceType":" Regular"}'],
]

const MALFORMED: Array<[string, string]> = [
  ['empty body', ''],
  ['non-JSON text', 'serviceType=Currency'],
  ['truncated JSON', '{"serviceType":"Currency"'],
  ['JSON array', '[{"serviceType":"Currency"}]'],
  ['JSON string', '"Currency"'],
  ['JSON null', 'null'],
  ['trailing comma', '{"serviceType":"Currency",}'],
]

test.describe('POST /api/tickets refusals (state unchanged)', () => {
  let before: QueueSnapshot

  test.beforeEach(async ({ api }) => {
    await api.reset()
    // Non-initial state so that any accidental mutation is visible.
    await api.issue('Currency')
    await api.issue('Regular')
    before = await api.queue()
    expect(before.tickets).toHaveLength(2)
  })

  for (const [name, body] of INVALID_SERVICE_TYPE) {
    test(`T05 400 invalid_service_type: ${name}`, async ({ request, api }) => {
      const response = await request.post('/api/tickets', { data: body, headers: { 'Content-Type': 'application/json' } })
      expect(response.status()).toBe(400)
      expect(response.headers()['content-type']).toContain('application/json')
      const error = await response.json()
      expect(error.code).toBe('invalid_service_type')
      expect(typeof error.message).toBe('string')
      expect(error.message.length).toBeGreaterThan(0)
      expect(await api.queue()).toEqual(before)
    })
  }

  for (const [name, body] of MALFORMED) {
    test(`T05 400 malformed_request: ${name}`, async ({ request, api }) => {
      const response = await request.post('/api/tickets', { data: body, headers: { 'Content-Type': 'application/json' } })
      expect(response.status()).toBe(400)
      expect((await response.json()).code).toBe('malformed_request')
      expect(await api.queue()).toEqual(before)
    })
  }

  test('T05 413 for an oversized body (valid JSON, 64 KiB) and for 1 MiB', async ({ request, api }) => {
    for (const size of [64 * 1024, 1024 * 1024]) {
      const body = JSON.stringify({ serviceType: 'Currency', pad: 'x'.repeat(size) })
      const response = await request.post('/api/tickets', { data: body, headers: { 'Content-Type': 'application/json' } })
      expect(response.status(), `${size} bytes`).toBe(413)
      expect((await response.json()).code).toBe('payload_too_large')
      expect(await api.queue()).toEqual(before)
    }
  })

  test('T05 unknown routes are 404 without SPA fallback; refusals are no-store', async ({ request, api }) => {
    for (const [method, path] of [['GET', '/api/nope'], ['POST', '/api/nope'], ['GET', '/api/tickets/B-001'], ['GET', '/nope']] as const) {
      const response = method === 'GET' ? await request.get(path) : await request.post(path, { data: {} })
      expect(response.status(), `${method} ${path}`).toBe(404)
      expect(await response.text(), `${method} ${path} must not return the React index`).not.toContain('<div id="root">')
    }
    const refused = await request.post('/api/tickets', { data: '{"serviceType":"FX"}', headers: { 'Content-Type': 'application/json' } })
    expect(refused.headers()['cache-control']).toBe('no-store')
    expect(await api.queue()).toEqual(before)
  })
})

test.describe('accepted variants and read endpoints', () => {
  test.beforeEach(async ({ api }) => {
    await api.reset()
  })

  test('T05 extra windowId is ignored (real allocator decides); Content-Type does not decide validity', async ({ request, api }) => {
    const withWindow = await request.post('/api/tickets', { data: { serviceType: 'Currency', windowId: '05' } })
    expect(withWindow.status()).toBe(201)
    expect(((await withWindow.json()) as IssueResponse).ticket).toMatchObject({ number: 'B-001', windowId: '01', estimatedWaitMinutes: 2 })

    const textPlain = await request.post('/api/tickets', { data: '{"serviceType":"Currency"}', headers: { 'Content-Type': 'text/plain' } })
    expect(textPlain.status()).toBe(201)
    expect(((await textPlain.json()) as IssueResponse).ticket).toMatchObject({ number: 'B-002', windowId: '04', estimatedWaitMinutes: 6 })
    expect((await api.queue()).tickets).toHaveLength(2)
  })

  test('T03b/T04 twelve sequential requests RRRRFRRFRRFF through the live allocator equal strategy B (incl. tie R3 -> 01)', async ({ api }) => {
    const order: ServiceType[] = [...'RRRRFRRFRRFF'].map((c) => (c === 'F' ? 'Currency' : 'Regular'))
    const expected: Array<[string, number]> = [
      ['01', 2], ['02', 4], ['01', 5], ['03', 5], ['04', 6], ['02', 7], ['05', 7], ['01', 8], ['03', 8], ['02', 10], ['04', 11], ['01', 13],
    ]
    const issued: IssueResponse[] = []
    for (const type of order) issued.push(await api.issue(type))
    expect(issued.map((r) => [r.ticket.windowId, r.ticket.estimatedWaitMinutes])).toEqual(expected)
    expect(issued.map((r) => r.ticket.number)).toEqual(Array.from({ length: 12 }, (_, i) => `B-${String(i + 1).padStart(3, '0')}`))
    expect(issued[0].queue.windows[0].nextAvailableWaitMinutes, 'first Regular: 01 load 2 -> 5').toBe(5)
    const queue = await api.queue()
    expect(queue.tickets.reduce((sum, t) => sum + t.estimatedWaitMinutes, 0)).toBe(86)
    expect(queue.windows.reduce((sum, w) => sum + w.nextAvailableWaitMinutes, 0)).toBe(24 + 8 * 3 + 4 * 5)
  })

  test('T05 GET /healthz is JSON readiness, no-store, no CORS for a foreign origin, no mutation', async ({ request, api }) => {
    const before = await api.queue()
    const health = await request.get('/healthz', { headers: { Origin: 'https://example.invalid' } })
    expect(health.status()).toBe(200)
    expect(health.headers()['content-type']).toContain('application/json')
    expect(health.headers()['cache-control']).toBe('no-store')
    expect(health.headers()['access-control-allow-origin']).toBeUndefined()
    const body = await health.json()
    expect(body.ready).toBe(true)
    expect(typeof body.generation).toBe('string')
    expect(body.generation.length).toBeGreaterThan(0)
    const queue = await request.get('/api/queue', { headers: { Origin: 'https://example.invalid' } })
    expect(queue.headers()['access-control-allow-origin']).toBeUndefined()
    expect(queue.headers()['cache-control']).toBe('no-store')
    expect(await api.queue()).toEqual(before)
  })
})

/** Reference replay of strategy B (earliest eligible window, lower ID on ties) used as an oracle. */
function replay(types: ServiceType[]): Array<{ windowId: string; wait: number }> {
  const load = new Map(INITIAL_WINDOWS.map((w) => [w.id, w.nextAvailableWaitMinutes]))
  return types.map((type) => {
    const eligible = INITIAL_WINDOWS.filter((w) => w.serviceTypes.includes(type)).map((w) => w.id)
    const windowId = eligible.reduce((best, id) => (load.get(id)! < load.get(best)! ? id : best))
    const wait = load.get(windowId)!
    load.set(windowId, wait + DURATION[type])
    return { windowId, wait }
  })
}

test.describe('T06 concurrent burst (local only)', () => {
  test('T06/T13.5 50 concurrent POSTs (25 R + 25 FX): B-001…B-050 unique, no gaps, allocation equals a sequential replay', async ({ request, api }) => {
    await api.reset()
    const types: ServiceType[] = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? 'Regular' : 'Currency'))
    const responses = await Promise.all(types.map((serviceType) => request.post('/api/tickets', { data: { serviceType } })))
    expect(responses.map((r) => r.status())).toEqual(Array(50).fill(201))
    const tickets = await Promise.all(responses.map(async (r) => ((await r.json()) as IssueResponse).ticket))
    const numbers = tickets.map((t) => t.number).sort()
    // Evidence that the requests really overlapped: send order and accepted order differ.
    const reordered = tickets.filter((t, i) => t.number !== `B-${String(i + 1).padStart(3, '0')}`).length
    test.info().annotations.push({ type: 'burst', description: `${reordered}/50 responses accepted out of send order` })
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => `B-${String(i + 1).padStart(3, '0')}`))

    const queue = await api.queue()
    expect(queue.tickets).toHaveLength(50)
    expect(queue.tickets.map((t) => t.number)).toEqual(numbers)
    for (const t of queue.tickets) {
      if (t.serviceType === 'Currency') expect(['01', '04']).toContain(t.windowId)
      expect(t.estimatedStartAt).toBe(startAt(t.estimatedWaitMinutes))
    }
    // Replaying the accepted order (by ticket number) through the reference rule gives identical results.
    const expected = replay(queue.tickets.map((t) => t.serviceType as ServiceType))
    expect(queue.tickets.map((t) => ({ windowId: t.windowId, wait: t.estimatedWaitMinutes }))).toEqual(expected)
    const totalLoad = queue.windows.reduce((sum, w) => sum + w.nextAvailableWaitMinutes, 0)
    expect(totalLoad).toBe(24 + 25 * 3 + 25 * 5)
    expect(queue.windows.reduce((sum, w) => sum + w.waitingTicketCount, 0)).toBe(50)
  })

  test('T06 50 concurrent FX: 25 each on 01/04, final loads 127/131, other windows unchanged', async ({ request, api }) => {
    await api.reset()
    const responses = await Promise.all(Array.from({ length: 50 }, () => request.post('/api/tickets', { data: { serviceType: 'Currency' } })))
    expect(responses.every((r) => r.status() === 201)).toBe(true)
    const queue = await api.queue()
    expect(new Set(queue.tickets.map((t) => t.number)).size).toBe(50)
    expect(queue.windows.map((w) => w.nextAvailableWaitMinutes)).toEqual([127, 4, 5, 131, 7])
    expect(queue.windows.map((w) => w.waitingTicketCount)).toEqual([25, 0, 0, 25, 0])
  })
})
