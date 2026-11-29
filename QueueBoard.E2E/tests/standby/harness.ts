// Test harness for the static standby page (project `standby`).
// The page under test is served byte-for-byte from an isolated fake HTTPS origin; the app's /healthz is a controlled
// mock. Every other request is aborted and recorded, and a test fails if any occurred, so no real Azure or Internet
// traffic is possible. The `standby` project also maps every host name to NOTFOUND at the browser level.
import { test as base, expect, type BrowserContext, type Locator, type Page, type Request, type Route } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const STANDBY_ORIGIN = 'https://standby.test'
export const APP_ORIGIN = 'https://queueboard-demo.azurewebsites.net'
export const HEALTHZ_URL = `${APP_ORIGIN}/healthz`

/** QB_STANDBY_FILE (absolute path) overrides the default docs/standby/index.html of this repository. */
export const STANDBY_FILE = process.env.QB_STANDBY_FILE ?? path.resolve(__dirname, '../../../docs/standby/index.html')

export type Visibility = 'visible' | 'hidden' | 'prerender'
export type Reply = (route: Route) => Promise<void>

export interface ReplyOptions {
  status?: number
  contentType?: string
  /** false: allow another origin only, so the browser must reject the response (Playwright adds a missing header itself). */
  cors?: boolean
}

/** Fulfils a healthz request; `body` objects are sent as JSON. */
export function respond(body: unknown, { status = 200, contentType = 'application/json', cors = true }: ReplyOptions = {}): Reply {
  return (route) =>
    route.fulfill({
      status,
      headers: { 'content-type': contentType, 'access-control-allow-origin': cors ? '*' : 'https://other.test' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
}

export const READY = { ready: true, generation: 'g-1' }
export const ready: Reply = respond(READY)

export class Standby {
  /** Every request to <app>/healthz, in order, whatever its outcome. */
  readonly health: Request[] = []
  /** Requests that reached nobody (outside the page, the healthz mock and the optional app home stub). */
  readonly stray: string[] = []
  readonly pageErrors: string[] = []
  /** healthz routes parked by `hold()`, in request order. */
  readonly held: Route[] = []
  reply: Reply = ready
  readonly status: Locator
  readonly retry: Locator
  readonly open: Locator

  /** Number of healthz requests so far. */
  get count(): number {
    return this.health.length
  }

  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
  ) {
    this.status = page.locator('#status')
    this.retry = page.getByRole('button', { name: 'Перевірити ще раз' })
    this.open = page.getByRole('link', { name: 'Відкрити QueueBoard' })
  }

  async install(): Promise<void> {
    if (!existsSync(STANDBY_FILE)) throw new Error(`Standby page not found: ${STANDBY_FILE}`)
    const html = readFileSync(STANDBY_FILE)
    const { context, page } = this
    // Playwright tries routes in reverse registration order, so the catch-all goes first and matches last.
    await context.route('**/*', (route) => {
      this.stray.push(`${route.request().method()} ${route.request().url()}`)
      return route.abort('blockedbyclient')
    })
    await context.route(`${STANDBY_ORIGIN}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }),
    )
    await context.route(HEALTHZ_URL, (route) => this.reply(route))
    context.on('request', (request) => {
      if (request.url().split('?')[0] === HEALTHZ_URL) this.health.push(request)
    })
    page.on('pageerror', (error) => this.pageErrors.push(error.message))
    await page.addInitScript(recordFetches)
    await page.clock.install() // before goto: the page's timers (the 60 s deadline, any polling) run on this clock
  }

  /** Stub for the app home, so that following the "open" link can be observed without leaving the sandbox. */
  async serveAppHome(): Promise<void> {
    await this.context.route(`${APP_ORIGIN}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<title>app-home-stub</title>' }),
    )
  }

  /** Makes healthz park requests until `release()`. */
  hold(): void {
    this.reply = async (route) => {
      this.held.push(route)
    }
  }

  /** Answers a parked request. Playwright accepts a late answer for an aborted request; the page never sees it. */
  async release(index: number, reply: Reply): Promise<boolean> {
    try {
      await reply(this.held[index])
      return true
    } catch {
      return false
    }
  }

  /** Loads the page with the given initial document.visibilityState. */
  async goto(visibility: Visibility = 'visible'): Promise<void> {
    await this.page.addInitScript(installVisibility, visibility)
    await this.page.goto(`${STANDBY_ORIGIN}/`)
  }

  /** Changes document.visibilityState and fires a real `visibilitychange` event (also when unchanged). */
  async setVisibility(state: Visibility, times = 1): Promise<void> {
    await this.page.evaluate(([next, n]) => {
      for (let i = 0; i < n; i++) (window as unknown as { __setVisibility(s: string): void }).__setVisibility(next)
    }, [state, times] as const)
  }

  /** Fires a real `pagehide` event on window. */
  async pagehide(): Promise<void> {
    await this.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })))
  }

  /** The effective options of every fetch() the page made (the browser hides them from an intercepted request). */
  async fetches(): Promise<FetchRecord[]> {
    return this.page.evaluate(() => (window as unknown as { __fetches: FetchRecord[] }).__fetches)
  }

  /** Runs the page clock forward, firing every timer on the way (also repeating ones). */
  async advance(ms: number): Promise<void> {
    await this.page.clock.runFor(ms)
  }

  /** A short bounded window in which something that must not happen would have happened. */
  async quiet(ms = 300): Promise<void> {
    await this.page.waitForTimeout(ms)
  }

  async waitForRequests(count: number): Promise<void> {
    await expect.poll(() => this.count, { message: `healthz request #${count}` }).toBe(count)
  }

  /** The browser, not the page script, reports the request as aborted. */
  async expectAborted(index: number): Promise<void> {
    await expect.poll(() => this.health[index]?.failure()?.errorText, { message: `healthz request #${index + 1} aborted` }).toBe(
      'net::ERR_ABORTED',
    )
  }
}

export interface FetchRecord {
  url: string
  method: string
  cache: string
  credentials: string
  mode: string
}

/** Installed in the page before any script: records the effective options of each fetch() call. */
function recordFetches(): void {
  const records: FetchRecord[] = []
  const original = window.fetch
  ;(window as unknown as { __fetches: FetchRecord[] }).__fetches = records
  window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
    const request = new Request(...args)
    records.push({ url: request.url, method: request.method, cache: request.cache, credentials: request.credentials, mode: request.mode })
    return original.apply(this, args)
  }
}

/** Installed in the page before any script: a controllable document.visibilityState / document.hidden. */
function installVisibility(initial: string): void {
  let state = initial
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => state })
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => state !== 'visible' })
  ;(window as unknown as { __setVisibility(s: string): void }).__setVisibility = (next: string) => {
    state = next
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }
}

export const test = base.extend<{ app: Standby }>({
  app: async ({ context, page }, use) => {
    const app = new Standby(context, page)
    await app.install()
    await use(app)
    expect.soft(app.stray, 'no request may leave the sandbox').toEqual([])
    expect.soft(app.pageErrors, 'no uncaught error in the page').toEqual([])
  },
})
export { expect }
