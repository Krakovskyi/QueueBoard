// Acceptance tests for the static standby page (docs/standby/index.html), project `standby` (npm run test:standby).
// Fully offline: the page and the app's /healthz are mocks on isolated origins (see harness.ts). The page is
// exercised in real Chromium; visibility is driven through document.visibilityState plus a real `visibilitychange`.
// The numbers in the describe titles are the acceptance criteria of the standby page.
import { APP_ORIGIN, HEALTHZ_URL, READY, STANDBY_ORIGIN, expect, ready, respond, test, type Reply, type Standby } from './harness'

const READY_TEXT = 'Демо готове.'
const CHECKING = /Запускаємо демо/
const CANCELLED = /скасовано/
const FAILED = /Не вдалося перевірити/
const NO_ANSWER = /ще не відповіло/

/** The open link sits below the status line, so a text that points at it must say "нижче", never "вище" (QA-S-4). */
async function expectPointsDown(app: Standby): Promise<void> {
  await expect(app.status).toContainText('кнопкою нижче')
  await expect(app.status).not.toContainText('вище')
  const status = await app.status.boundingBox()
  const open = await app.open.boundingBox()
  expect(status && open).toBeTruthy()
  expect(open!.y, 'the open link is below the status line').toBeGreaterThan(status!.y)
}

test.describe('1. visible landing visit', () => {
  test('sends exactly one GET: no-store, no credentials, CORS; then shows success', async ({ app }) => {
    await app.goto()
    await expect(app.status).toHaveText(READY_TEXT)
    await app.quiet()

    expect(app.count).toBe(1)
    const request = app.health[0]
    expect(request.method()).toBe('GET')
    expect(request.url()).toBe(HEALTHZ_URL)
    expect((await request.allHeaders()).origin, 'a cross-origin CORS request').toBe(STANDBY_ORIGIN)
    // The browser hides cookies and the cache policy of an intercepted request, so read the policy of the fetch call.
    expect(await app.fetches()).toEqual([
      { url: HEALTHZ_URL, method: 'GET', cache: 'no-store', credentials: 'omit', mode: 'cors' },
    ])
  })

  test('accepts the application/json content type with a charset suffix and extra fields', async ({ app }) => {
    app.reply = respond({ ...READY, extra: 1 }, { contentType: 'application/json; charset=utf-8' })
    await app.goto()
    await expect(app.status).toHaveText(READY_TEXT)
    await expect(app.retry).toBeHidden()
  })
})

test.describe('2. page that starts hidden', () => {
  test('sends nothing while hidden, even after minutes', async ({ app }) => {
    await app.goto('hidden')
    await app.quiet()
    await app.advance(11 * 60_000)
    expect(app.count).toBe(0)
    await expect(app.status).not.toHaveText(READY_TEXT)
    await expect(app.retry).toBeHidden()
  })

  test('the first transition to visible starts the single attempt', async ({ app }) => {
    await app.goto('hidden')
    await app.quiet()
    expect(app.count).toBe(0)

    await app.setVisibility('visible')
    await expect(app.status).toHaveText(READY_TEXT)
    expect(app.count).toBe(1)
    expect(app.health[0].method()).toBe('GET')
    expect(app.health[0].url()).toBe(HEALTHZ_URL)

    await app.setVisibility('hidden')
    await app.setVisibility('visible')
    await app.quiet()
    expect(app.count, 'later visibility changes do not check again').toBe(1)
  })

  test('a prerendered page sends nothing until it is shown', async ({ app }) => {
    await app.goto('prerender')
    await app.quiet()
    expect(app.count).toBe(0)
    await app.setVisibility('visible')
    await expect(app.status).toHaveText(READY_TEXT)
    expect(app.count).toBe(1)
  })

  test('a hidden page that is shown while the attempt is pending still sends one request only', async ({ app }) => {
    app.hold()
    await app.goto('hidden')
    await app.quiet()
    expect(app.count, 'nothing while hidden').toBe(0)
    await app.setVisibility('visible')
    await app.waitForRequests(1)
    await app.setVisibility('visible')
    await app.quiet()
    expect(app.count).toBe(1)
  })
})

test.describe('3. hiding or leaving after the attempt started', () => {
  test('visibilitychange to hidden aborts the request, says so and offers a retry; showing again does not retry', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await expect(app.status).toHaveText(CHECKING)

    await app.setVisibility('hidden')
    await app.expectAborted(0)
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.retry).toBeVisible()

    await app.setVisibility('visible')
    await app.quiet()
    expect(app.count, 'no automatic retry').toBe(1)
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.retry).toBeVisible()
  })

  test('a click on the retry button while hidden sends nothing; a click while visible sends exactly one request', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.setVisibility('hidden')
    await expect(app.retry).toBeVisible()

    await app.retry.click()
    await app.quiet()
    expect(app.count, 'click while hidden').toBe(1)

    await app.setVisibility('visible')
    await app.retry.click()
    await app.waitForRequests(2)
    await expect(app.status).toHaveText(CHECKING)
    await expect(app.retry).toBeHidden()

    expect(await app.release(1, ready)).toBe(true)
    await expect(app.status).toHaveText(READY_TEXT)
    await app.quiet()
    expect(app.count).toBe(2)
    const policy = { url: HEALTHZ_URL, method: 'GET', cache: 'no-store', credentials: 'omit', mode: 'cors' }
    expect(await app.fetches(), 'the retry uses the same request policy').toEqual([policy, policy])
  })

  test('pagehide aborts the request, says so and offers a retry; no automatic retry', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)

    await app.pagehide()
    await app.expectAborted(0)
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.retry).toBeVisible()

    await app.setVisibility('hidden')
    await app.setVisibility('visible')
    await app.quiet()
    expect(app.count).toBe(1)

    await app.retry.click()
    await app.waitForRequests(2)
  })

  test('a page that is hidden while the request is already answered keeps its success text', async ({ app }) => {
    await app.goto()
    await expect(app.status).toHaveText(READY_TEXT)
    await app.setVisibility('hidden')
    await app.pagehide()
    await app.setVisibility('visible')
    await app.quiet()
    await expect(app.status).toHaveText(READY_TEXT)
    await expect(app.retry).toBeHidden()
    expect(app.count).toBe(1)
  })

  test('a page that is hidden after a failed check keeps its failure text and sends nothing', async ({ app }) => {
    app.reply = respond({ ready: false }, { status: 503 })
    await app.goto()
    await expect(app.status).toHaveText(FAILED)
    await app.setVisibility('hidden')
    await app.pagehide()
    await app.setVisibility('visible')
    await app.quiet()
    await expect(app.status).toHaveText(FAILED)
    await expect(app.retry).toBeVisible()
    expect(app.count).toBe(1)
  })
})

test.describe('4. no duplicates, no polling', () => {
  test('visibility events that overlap with a visible startup add no request', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.setVisibility('visible', 3)
    await app.waitForRequests(1)
    await app.quiet()
    expect(app.count).toBe(1)
  })

  test('several visible events in one tick on a hidden start add up to one request', async ({ app }) => {
    app.hold()
    await app.goto('hidden')
    await app.quiet()
    expect(app.count, 'nothing while hidden').toBe(0)
    await app.setVisibility('visible', 3)
    await app.waitForRequests(1)
    await app.quiet()
    expect(app.count).toBe(1)
  })

  test('after success nothing more is sent, whatever the clock does', async ({ app }) => {
    await app.goto()
    await expect(app.status).toHaveText(READY_TEXT)
    await app.advance(11 * 60_000)
    await app.setVisibility('hidden')
    await app.setVisibility('visible')
    await app.advance(11 * 60_000)
    await app.quiet()
    expect(app.count).toBe(1)
    await expect(app.status).toHaveText(READY_TEXT)
  })

  test('after a cancelled check nothing more is sent, whatever the clock does', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.setVisibility('hidden')
    await app.expectAborted(0)
    await app.advance(11 * 60_000)
    await app.setVisibility('visible')
    await app.advance(11 * 60_000)
    await app.quiet()
    expect(app.count).toBe(1)
  })
})

test.describe('5. a cancelled request never shows success', () => {
  test('a late success for a request cancelled by hiding is ignored', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.setVisibility('hidden')
    await app.expectAborted(0)

    await app.release(0, ready)
    await app.quiet()
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.status).not.toHaveText(READY_TEXT)
    await expect(app.retry).toBeVisible()
  })

  test('a late success for a request cancelled by pagehide is ignored', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.pagehide()
    await app.expectAborted(0)

    await app.release(0, ready)
    await app.quiet()
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.retry).toBeVisible()
  })

  test('an answer to a cancelled request does not touch the status of the retry that replaced it', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.setVisibility('hidden')
    await app.setVisibility('visible')
    await app.retry.click()
    await app.waitForRequests(2)

    await app.release(0, ready) // the cancelled request answers late
    await app.quiet()
    await expect(app.status).toHaveText(CHECKING)
    await expect(app.retry).toBeHidden()

    expect(await app.release(1, respond({ ready: false }, { status: 503 }))).toBe(true)
    await expect(app.status).toHaveText(FAILED)
    await expect(app.retry).toBeVisible()
  })
})

test.describe('5b. a response that is parsed just as the page is hidden', () => {
  test('is ignored: the status stays "cancelled"', async ({ app }) => {
    // Hide the page right after the body is parsed, before the page's own handler sees it.
    await app.page.addInitScript(() => {
      const parse = Response.prototype.json
      Response.prototype.json = async function (this: Response) {
        const body = await parse.call(this)
        ;(window as unknown as { __setVisibility(s: string): void }).__setVisibility('hidden')
        return body
      }
    })
    await app.goto()
    await expect(app.status).toHaveText(CANCELLED)
    await app.quiet()
    await expect(app.status).toHaveText(CANCELLED)
    await expect(app.retry).toBeVisible()
    expect(app.count).toBe(1)
  })
})

const invalid: Array<[string, Reply]> = [
  ['HTTP 503', respond({ ready: false }, { status: 503 })],
  ['200 text/html', respond('<h1>Starting</h1>', { contentType: 'text/html' })],
  ['200 text/html carrying a ready JSON body', respond(READY, { contentType: 'text/html' })],
  ['200 JSON ready:false', respond({ ready: false, generation: 'g-1' })],
  ['200 JSON without generation', respond({ ready: true })],
  ['200 JSON with an empty generation', respond({ ready: true, generation: '' })],
  ['200 JSON with a non-string generation', respond({ ready: true, generation: 7 })],
  ['200 malformed JSON', respond('{"ready": tru', { contentType: 'application/json' })],
  ['network failure', (route) => route.abort('connectionrefused')],
  ['CORS failure (Access-Control-Allow-Origin names another origin)', respond(READY, { cors: false })],
]

test.describe('6. invalid, failed and unanswered readiness', () => {
  for (const [name, reply] of invalid) {
    test(`${name}: honest error, retry button, no automatic retry; the retry works`, async ({ app }) => {
      app.reply = reply
      await app.goto()
      await expect(app.status).toHaveText(FAILED)
      await expect(app.status).not.toHaveText(READY_TEXT)
      await expect(app.retry).toBeVisible()
      await expectPointsDown(app)

      await app.advance(11 * 60_000)
      await app.quiet()
      expect(app.count, 'no automatic retry').toBe(1)
      await expect(app.status).toHaveText(FAILED)

      app.reply = ready
      await app.retry.click()
      await expect(app.status).toHaveText(READY_TEXT)
      await expect(app.retry).toBeHidden()
      expect(app.count).toBe(2)
    })
  }

  test('no answer within 60 s: the request is aborted at 60 s, the text says "not answered yet", retry is offered', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)

    await app.advance(59_000)
    await expect(app.status).toHaveText(CHECKING)
    expect(app.health[0].failure(), 'still pending at 59 s').toBeNull()
    await expect(app.retry).toBeHidden()

    await app.advance(1_000)
    await app.expectAborted(0)
    await expect(app.status).toHaveText(NO_ANSWER)
    await expect(app.status).not.toHaveText(FAILED)
    await expect(app.retry).toBeVisible()
    await expectPointsDown(app)

    await app.release(0, ready) // a late answer is ignored
    await app.advance(11 * 60_000)
    await app.quiet()
    expect(app.count, 'no automatic retry').toBe(1)
    await expect(app.status).toHaveText(NO_ANSWER)

    await app.retry.click() // the retry gets its own 60 s
    await app.waitForRequests(2)
    await app.advance(59_000)
    expect(app.health[1].failure()).toBeNull()
    await app.advance(1_000)
    await app.expectAborted(1)
    await expect(app.status).toHaveText(NO_ANSWER)
  })

  test('the 60 s start when the hidden page first becomes visible, not at load', async ({ app }) => {
    app.hold()
    await app.goto('hidden')
    await app.advance(5 * 60_000)
    await app.setVisibility('visible')
    await app.waitForRequests(1)
    await app.advance(59_000)
    expect(app.health[0].failure()).toBeNull()
    await app.advance(1_000)
    await app.expectAborted(0)
    await expect(app.status).toHaveText(NO_ANSWER)
  })

  test('success cancels the deadline: no abort and no error 60 s later', async ({ app }) => {
    await app.goto()
    await expect(app.status).toHaveText(READY_TEXT)
    await app.advance(61_000)
    await app.quiet()
    await expect(app.status).toHaveText(READY_TEXT)
    expect(app.health[0].failure()).toBeNull()
  })
})

test.describe('7. visible note', () => {
  test('does not promise "до хвилини"; the 60 s deadline is for this single check only', async ({ app }) => {
    await app.goto()
    const text = (await app.page.locator('body').innerText()).replace(/\s+/g, ' ')
    expect(text).not.toMatch(/до\s+хвилини/i)
    const note = (await app.page.locator('.note').first().innerText()).replace(/\s+/g, ' ')
    expect(note).toContain('60 секунд')
    expect(note).toContain('лише цієї перевірки')
  })
})

test.describe('8. without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('the direct link to the app is present and works; no readiness request is sent', async ({ app }) => {
    await app.serveAppHome()
    await app.goto()
    await expect(app.open).toBeVisible()
    await expect(app.open).toHaveAttribute('href', `${APP_ORIGIN}/`)
    await app.quiet()
    expect(app.count).toBe(0)
    await expect(app.retry).toBeHidden()

    await app.open.click()
    await expect(app.page).toHaveURL(`${APP_ORIGIN}/`)
    await expect(app.page).toHaveTitle('app-home-stub')
  })
})

test.describe('QA-S-1 without JavaScript the status line does not claim that anything is starting', () => {
  test.use({ javaScriptEnabled: false })

  test('static text asks the visitor to open the demo with the button below; no "Запускаємо", no check', async ({ app }) => {
    await app.goto()
    await expect(app.status).toContainText('Відкрийте демо кнопкою нижче.')
    await expect(app.status).toContainText('Після простою перше відкриття може тривати довше.')
    await expect(app.status).not.toContainText('Запускаємо')
    await expect(app.page.locator('body')).not.toContainText('Запускаємо')
    // "нижче" is true: the open link sits below the status line
    const status = await app.status.boundingBox()
    const open = await app.open.boundingBox()
    expect(status && open).toBeTruthy()
    expect(open!.y, 'the open link is below the status line').toBeGreaterThan(status!.y)
    await app.quiet()
    expect(app.count).toBe(0)
  })
})

test.describe('QA-S-2 keyboard focus stays usable around a retry', () => {
  for (const way of ['keyboard', 'mouse'] as const) {
    test(`${way}: focus goes from the hidden retry button to the status line, and back when the check fails again`, async ({ app }) => {
      app.reply = respond({ ready: false }, { status: 503 })
      await app.goto()
      await expect(app.status).toHaveText(FAILED)
      await expect(app.retry).toBeVisible()

      app.hold()
      if (way === 'keyboard') {
        await app.retry.focus()
        await expect(app.retry).toBeFocused()
        await app.page.keyboard.press('Enter')
      } else {
        await app.retry.click() // a real click focuses the button in Chromium
      }
      await app.waitForRequests(2)
      await expect(app.retry).toBeHidden()
      await expect(app.status, 'focus is kept on the page, on the status line').toBeFocused()
      await expect(app.status).toHaveText(CHECKING)

      expect(await app.release(0, respond({ ready: false }, { status: 503 }))).toBe(true) // held[0]: only parked requests are indexed
      await expect(app.status).toHaveText(FAILED)
      await expect(app.retry).toBeVisible()
      await expect(app.retry, 'the retry button gets the focus back').toBeFocused()

      // and it is usable again: Enter retries once more
      app.reply = ready
      await app.page.keyboard.press('Enter')
      await expect(app.status).toHaveText(READY_TEXT)
      expect(app.count).toBe(3)
    })
  }

  test('a check that fails does not steal focus from where the visitor moved meanwhile', async ({ app }) => {
    app.reply = respond({ ready: false }, { status: 503 })
    await app.goto()
    await expect(app.status).toHaveText(FAILED)
    app.hold()
    await app.retry.focus()
    await app.page.keyboard.press('Enter')
    await app.waitForRequests(2)
    await expect(app.status).toBeFocused()

    await app.page.keyboard.press('Tab') // the status line is not a tab stop; the next one is the open link
    await expect(app.open).toBeFocused()
    expect(await app.release(0, respond({ ready: false }, { status: 503 }))).toBe(true)
    await expect(app.retry).toBeVisible()
    await expect(app.open, 'focus stays where the visitor put it').toBeFocused()
  })

  test('a timeout (no answer within 60 s) keeps the focus usable too', async ({ app }) => {
    app.hold()
    await app.goto()
    await app.waitForRequests(1)
    await app.advance(60_000)
    await expect(app.status).toHaveText(NO_ANSWER)
    await app.retry.focus()
    await app.page.keyboard.press('Enter')
    await app.waitForRequests(2)
    await expect(app.status).toBeFocused()
    await app.advance(60_000)
    await expect(app.status).toHaveText(NO_ANSWER)
    await expect(app.retry).toBeFocused()
  })
})
