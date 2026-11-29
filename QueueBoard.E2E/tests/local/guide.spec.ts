// UX-06 / UX-07 — the static guide served by the app at /guide/ and its link from the board header. Local only.
// Structural checks (links, search, images, layout, live widget = API); no exact numbers of the guide's own text.
// Nothing here follows an external link: the diagnostics fixture blocks and records any non-loopback request.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { expectJournalMatches, expectTicketCard, isQueueGet, issueViaUi, openBoard, type QueueSnapshot } from '../support/queue'

const GUIDE_LINK_NAME = 'Документація (відкривається в новій вкладці)'
const GITHUB_URL = 'https://github.com/Krakovskyi/QueueBoard'

const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900, githubName: 'GitHub · Вихідний код', boardName: 'Відкрити табло' },
  { name: '390x844', width: 390, height: 844, githubName: 'GitHub', boardName: 'Табло' },
] as const

test.beforeEach(async ({ api }) => {
  await api.reset()
})

/** Scrolls every content image into view (they are loaded lazily) and waits until all of them are decoded. */
async function expectAllImagesLoaded(page: Page): Promise<number> {
  const images = page.locator('img[src]') // the lightbox <img> has no src until an image is enlarged
  const count = await images.count()
  expect(count, 'the guide has content images').toBeGreaterThanOrEqual(9)
  for (let i = 0; i < count; i++) await images.nth(i).scrollIntoViewIfNeeded()
  await expect
    .poll(
      () =>
        images.evaluateAll((list) =>
          list.map((img) => ({ src: (img as HTMLImageElement).currentSrc, ok: (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0 })).filter((x) => !x.ok),
        ),
      { message: 'every <img> of the guide is loaded (naturalWidth > 0)' },
    )
    .toEqual([])
  for (let i = 0; i < count; i++) expect(await images.nth(i).getAttribute('alt'), `alt of image ${i + 1}`).toBeTruthy()
  return count
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => ({
    document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.documentElement.clientWidth,
  }))

test.describe('UX-06 header link and guide page', () => {
  test('the "i" link opens /guide/ in a new tab; clean load, all images; the board tab keeps its journal and ticket', async ({ page, context, diagnostics, api }) => {
    await openBoard(page)
    await issueViaUi(page, 'Currency')
    await issueViaUi(page, 'Regular')
    const journalBefore = await api.queue()

    const link = page.getByRole('link', { name: GUIDE_LINK_NAME })
    await expect(link).toHaveCount(1)
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', '/guide/')
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)

    const guideResponse = context.waitForEvent('response', { predicate: (r) => new URL(r.url()).pathname === '/guide/' })
    const newPage = context.waitForEvent('page')
    await link.click()
    const popup = await newPage
    const response = await guideResponse
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('text/html')
    await popup.waitForLoadState('load')
    expect(new URL(popup.url()).pathname).toBe('/guide/')
    await expect(popup).toHaveTitle(/QueueBoard — документація/)
    await expect(popup.getByRole('heading', { level: 1, name: 'QueueBoard' })).toBeVisible()
    await expect(page).toHaveURL(/\/$/) // the board tab did not navigate

    await expectAllImagesLoaded(popup)
    expect(await noHorizontalScroll(popup)).toEqual({ document: 0, body: 0 })

    // The guide page itself is clean ...
    expect(diagnostics.consoleErrors, 'console errors').toEqual([])
    expect(diagnostics.failedRequests, 'failed requests').toEqual([])
    expect(diagnostics.offOrigin, 'requests to a non-loopback origin').toEqual([])
    expect(diagnostics.pageErrors, 'uncaught errors').toEqual([])

    // ... and the board tab is exactly as it was left: journal and personal ticket, no reload, no new request.
    await page.bringToFront()
    await expect(page).toHaveURL(/\/$/)
    await expectJournalMatches(page, journalBefore)
    await expectTicketCard(page, journalBefore.tickets[1])
    await popup.close()
    await expectJournalMatches(page, journalBefore)
  })

  test('/guide without the trailing slash redirects to /guide/ (relative image links keep working)', async ({ page }) => {
    const response = await page.goto('/guide')
    expect(response?.status()).toBe(200)
    expect(new URL(page.url()).pathname).toBe('/guide/')
    expect(response?.request().redirectedFrom()?.url()).toMatch(/\/guide$/)
    await expectAllImagesLoaded(page)
  })

  test('structure: one h1, unique ids, internal anchors resolve, every link and button has a name, external links are safe', async ({ page }) => {
    await page.goto('/guide/')
    const report = await page.evaluate(() => {
      const ids = new Map<string, number>()
      document.querySelectorAll('[id]').forEach((e) => ids.set(e.id, (ids.get(e.id) ?? 0) + 1))
      const nameOf = (e: Element) => (e.getAttribute('aria-label') ?? e.textContent ?? e.getAttribute('title') ?? '').trim()
      const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      return {
        lang: document.documentElement.lang,
        h1: document.querySelectorAll('h1').length,
        duplicateIds: Array.from(ids).filter(([, n]) => n > 1).map(([id]) => id),
        unnamed: Array.from(document.querySelectorAll('a[href], button')).filter((e) => nameOf(e) === '').map((e) => e.outerHTML.slice(0, 80)),
        brokenAnchors: [...new Set(links.map((a) => a.getAttribute('href') ?? '').filter((h) => h.length > 1 && h.startsWith('#') && !document.getElementById(h.slice(1))))],
        unsafeBlank: links.filter((a) => a.target === '_blank' && !a.rel.includes('noopener')).map((a) => a.href),
        externalHosts: [...new Set(links.filter((a) => a.protocol.startsWith('http') && a.host !== location.host).map((a) => a.host))],
      }
    })
    expect(report.lang).toBe('uk')
    expect(report.h1).toBe(1)
    expect(report.duplicateIds).toEqual([])
    expect(report.unnamed).toEqual([])
    expect(report.brokenAnchors).toEqual([])
    expect(report.unsafeBlank).toEqual([])
    // external links go only to GitHub and to the project's own Azure hosts (the page itself requests none of them)
    for (const host of report.externalHosts) {
      expect(host === 'github.com' || host.endsWith('.azurewebsites.net') || host.endsWith('.azurestaticapps.net'), `external host ${host}`).toBe(true)
    }
  })

  test('opening /guide/ directly: 200 and no console error, failed request or external request', async ({ page, diagnostics }) => {
    const response = await page.goto('/guide/')
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1, name: 'QueueBoard' })).toBeVisible()
    await expectAllImagesLoaded(page)
    expect(diagnostics.consoleErrors).toEqual([])
    expect(diagnostics.failedRequests).toEqual([])
    expect(diagnostics.offOrigin).toEqual([])
  })
})

for (const vp of VIEWPORTS) {
  test.describe(`UX-07 top bar @${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('GitHub link (exact URL) and "Відкрити табло" (/) are visible inside the viewport; no horizontal scroll', async ({ page }) => {
      await page.goto('/guide/')
      const top = page.getByRole('banner')
      await expect(top).toBeVisible()

      const github = top.getByRole('link', { name: vp.githubName, exact: true })
      await expect(github).toHaveCount(1)
      await expect(github).toBeVisible()
      await expect(github).toHaveAttribute('href', GITHUB_URL)
      await expect(github).toHaveAttribute('target', '_blank')
      await expect(github).toHaveAttribute('rel', /noopener/)

      const board = top.getByRole('link', { name: vp.boardName, exact: true })
      await expect(board).toHaveCount(1)
      await expect(board).toBeVisible()
      expect(await board.getAttribute('href')).toBe('/')

      for (const [name, locator] of [['GitHub', github], ['Відкрити табло', board]] as const) {
        const box = await locator.boundingBox()
        expect(box, `${name} link is laid out`).toBeTruthy()
        expect(box!.x, `${name} starts inside the viewport`).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width, `${name} ends inside the viewport`).toBeLessThanOrEqual(vp.width)
      }
      expect(await noHorizontalScroll(page)).toEqual({ document: 0, body: 0 })
    })

    test('"Відкрити табло" leads back to the board', async ({ page }) => {
      await page.goto('/guide/')
      const queue = page.waitForResponse(isQueueGet)
      await page.getByRole('banner').getByRole('link', { name: vp.boardName, exact: true }).click()
      expect((await queue).status()).toBe(200)
      expect(new URL(page.url()).pathname).toBe('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Стан черги' })).toBeVisible()
    })
  })
}

test.describe('UX-07 search (Ctrl+K)', () => {
  for (const [term, pattern] of [
    ['Azure', /azure/i],
    ['_gate', /_gate/i],
  ] as const) {
    test(`"${term}": results appear and Enter scrolls to the match`, async ({ page }) => {
      await page.goto('/guide/')
      expect(await page.evaluate(() => window.scrollY)).toBe(0)

      await page.keyboard.press('Control+K')
      const dialog = page.getByRole('dialog', { name: 'Пошук у документації' })
      await expect(dialog).toBeVisible()
      const input = dialog.getByRole('searchbox', { name: 'Пошуковий запит' })
      await expect(input).toBeFocused()
      await input.fill(term)

      const options = dialog.getByRole('option')
      await expect(options.first()).toBeVisible()
      expect(await options.count(), `results for "${term}"`).toBeGreaterThan(0)
      await expect(options.first()).toHaveAttribute('aria-selected', 'true')
      await expect(options.first()).toContainText(pattern)

      await page.keyboard.press('Enter')
      await expect(dialog).toBeHidden()
      // The target block is highlighted, contains the term, and has been scrolled into view.
      const target = page.locator('.flash')
      await expect(target).toHaveCount(1)
      await expect(target).toContainText(pattern)
      await expect(target).toBeInViewport()
      await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the page scrolled' }).toBeGreaterThan(0)
    })
  }

  test('"/" also opens the search, Esc closes it, an unknown word shows an empty-result message', async ({ page }) => {
    await page.goto('/guide/')
    const dialog = page.getByRole('dialog', { name: 'Пошук у документації' })
    await expect(dialog).toBeHidden()
    await page.keyboard.press('/')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: 'Пошук у документації (Ctrl+K)' }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('searchbox').fill('такого-слова-немає-xyz')
    await expect(dialog.getByRole('option')).toHaveCount(0)
    await expect(dialog).toContainText('Нічого не знайдено')
  })
})

/** Reads the "Демо зараз" widget as plain data. */
async function readWidget(page: Page) {
  return page.evaluate(() => ({
    off: document.getElementById('live')!.classList.contains('off'),
    time: document.getElementById('live-time')!.textContent ?? '',
    count: document.getElementById('live-count')!.textContent ?? '',
    bars: Array.from(document.querySelectorAll('#live-bars .bar')).map((bar) => ({
      kind: bar.classList.contains('fx') ? 'fx' : bar.classList.contains('reg') ? 'reg' : '?',
      value: bar.querySelector('.bar-val')?.textContent ?? '',
      label: bar.querySelector('.bar-id')?.textContent ?? '',
    })),
  }))
}

function expectedWidget(snapshot: QueueSnapshot) {
  return {
    off: false,
    time: `симуляція ${snapshot.now}`,
    count: `Видано талонів: ${snapshot.tickets.length} з 200`,
    bars: snapshot.windows.map((w) => ({
      kind: w.serviceTypes.includes('Currency') ? 'fx' : 'reg',
      value: `${w.nextAvailableWaitMinutes} хв`,
      label: `№ ${w.id} · ${w.waitingTicketCount}`,
    })),
  }
}

test.describe('UX-07 "Демо зараз" widget', () => {
  test('numbers equal GET /api/queue, also after the live "Оновити" and a change made by someone else', async ({ page, api }) => {
    await api.issue('Currency')
    await api.issue('Regular')
    const loaded = page.waitForResponse(isQueueGet)
    await page.goto('/guide/')
    const own = (await (await loaded).json()) as QueueSnapshot // the guide's own GET /api/queue
    const server = await api.queue()
    expect(own).toEqual(server)
    expect(server.tickets).toHaveLength(2)

    await expect.poll(() => readWidget(page)).toEqual(expectedWidget(server))
    expect(expectedWidget(server).bars.map((b) => b.value)).toEqual(['7 хв', '7 хв', '5 хв', '6 хв', '7 хв']) // B-001 -> 01, B-002 -> 02

    // Another visitor issues a ticket; the widget shows it only after its own refresh button (one GET per click).
    await api.issue('Currency')
    const refreshed = page.waitForResponse(isQueueGet)
    await page.locator('#live').getByRole('button', { name: 'Оновити' }).click()
    await refreshed
    const after = await api.queue()
    expect(after.tickets).toHaveLength(3)
    await expect.poll(() => readWidget(page)).toEqual(expectedWidget(after))
  })
})

test.describe('UX-06/07 layout of the page that links to the guide', () => {
  for (const vp of VIEWPORTS) {
    test(`the board with a ticket, "Чому вікно" (open by default) and both export buttons has no horizontal scroll @${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await openBoard(page)
      await issueViaUi(page, 'Currency')
      await issueViaUi(page, 'Regular')
      // "Чому вікно" is open by default: the longest text of the card is on screen without a click
      await expect(page.getByRole('region', { name: 'Талон видано' }).locator('details')).toHaveAttribute('open', '')
      await expect(page.getByRole('region', { name: 'Талон видано' })).toContainText('Зараз навантаження вікна')
      await expect(page.getByRole('button', { name: 'Завантажити талон (PDF)' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Експорт журналу (CSV)' })).toBeVisible()
      await expect(page.getByRole('link', { name: GUIDE_LINK_NAME })).toBeVisible()
      expect(await noHorizontalScroll(page)).toEqual({ document: 0, body: 0 })
    })
  }
})
