// Shared fixtures for the local project:
// - off-origin guard: any navigation or request that leaves the loopback target is blocked and fails the test;
// - diagnostics: page errors always fail; console errors / failed requests fail unless a test opts out
//   (negative tests assert their expected failures themselves);
// - api: real HTTP helper bound to the same loopback base URL.
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { QueueApi } from './queue'
import { isSameOrigin } from './targets'

export interface Diagnostics {
  pageErrors: string[]
  consoleErrors: string[]
  failedRequests: string[]
  offOrigin: string[]
  /** Starts collecting for an additional context (e.g. a second browser context). */
  watch(context: BrowserContext): Promise<void>
}

interface Fixtures {
  /** true: zero console errors and zero failed requests are required (happy path). */
  strictDiagnostics: boolean
  diagnostics: Diagnostics
  api: QueueApi
}

function watchPage(page: Page, origin: string, d: Diagnostics): void {
  page.on('pageerror', (error) => d.pageErrors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') d.consoleErrors.push(message.text())
  })
  page.on('requestfailed', (request) =>
    d.failedRequests.push(`${request.method()} ${request.url()} -> ${request.failure()?.errorText ?? 'failed'}`),
  )
  page.on('response', (response) => {
    if (response.status() >= 400) d.failedRequests.push(`${response.request().method()} ${response.url()} -> HTTP ${response.status()}`)
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && !isSameOrigin(frame.url(), origin)) d.offOrigin.push(`navigation: ${frame.url()}`)
  })
}

export const test = base.extend<Fixtures>({
  strictDiagnostics: [true, { option: true }],

  diagnostics: async ({ context, baseURL, strictDiagnostics }, use, testInfo) => {
    if (!baseURL) throw new Error('baseURL is required for the local project')
    const origin = new URL(baseURL).origin
    const d: Diagnostics = {
      pageErrors: [],
      consoleErrors: [],
      failedRequests: [],
      offOrigin: [],
      watch: async (ctx: BrowserContext) => {
        // Block (and record) anything that is not the loopback target.
        await ctx.route(
          (url) => !isSameOrigin(url.href, origin),
          async (route) => {
            d.offOrigin.push(`request: ${route.request().url()}`)
            await route.abort('blockedbyclient')
          },
        )
        ctx.pages().forEach((p) => watchPage(p, origin, d))
        ctx.on('page', (p) => watchPage(p, origin, d))
      },
    }
    await d.watch(context)

    await use(d)

    await testInfo.attach('diagnostics.json', {
      body: JSON.stringify({ strictDiagnostics, ...d, watch: undefined }, null, 2),
      contentType: 'application/json',
    })
    expect(d.offOrigin, 'page left the loopback origin').toEqual([])
    expect(d.pageErrors, 'uncaught page errors').toEqual([])
    if (strictDiagnostics) {
      expect(d.consoleErrors, 'console errors on the happy path').toEqual([])
      expect(d.failedRequests, 'failed requests on the happy path').toEqual([])
    }
  },

  // Every test that opens a page gets the guard + diagnostics automatically.
  page: async ({ page, diagnostics }, use) => {
    void diagnostics
    await use(page)
  },

  api: async ({ request }, use) => {
    await use(new QueueApi(request))
  },
})

export { expect }
