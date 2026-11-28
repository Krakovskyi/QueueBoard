// UI-06 — load / error / retry states (local only). Failures are injected by the test (UI-only checks):
// the first matching GET is answered with 503, later requests reach the real server.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { isTicketPost, issueButton, openBoard, refreshButton, resetButton, windowsRegion } from '../support/queue'

test.use({ strictDiagnostics: false }) // the injected 503 responses are expected; asserted per test

async function failNext(page: Page, pattern: string, times = 1): Promise<void> {
  let left = times
  await page.route(pattern, async (route) => {
    if (route.request().method() === 'GET' && left > 0) {
      left -= 1
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"unavailable","message":"test"}' })
    } else {
      await route.fallback()
    }
  })
}

const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement
    return el ? `${el.tagName} ${(el.textContent ?? '').trim().slice(0, 30)}` : 'null'
  })

test.beforeEach(async ({ api }) => {
  await api.reset()
})

test('UI-06 initial GET fails: error text, issue and reset unavailable (no POST), keyboard retry loads the board and keeps focus usable', async ({ page, diagnostics }) => {
  await failNext(page, '**/api/queue')
  const posts: string[] = []
  page.on('request', (r) => {
    if (isTicketPost(r)) posts.push(r.url())
  })
  await page.goto('/')
  await expect(page.getByText(/Не вдалося завантажити стан черги/)).toBeVisible()
  await expect(page.getByText(/сервер повернув код 503/)).toBeVisible()
  await expect(issueButton(page)).toBeDisabled()
  await expect(resetButton(page)).toBeDisabled()
  await issueButton(page).click({ force: true })
  expect(posts).toEqual([])

  const retry = page.getByRole('button', { name: 'Спробувати ще раз' })
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(windowsRegion(page).getByRole('listitem')).toHaveCount(5)
  await expect(issueButton(page)).toBeEnabled()
  await expect(retry).toHaveCount(0)
  await expect.poll(() => focusedName(page), { message: 'focus must not fall to the body after retry' }).toBe('BUTTON Оновити')
  expect(diagnostics.failedRequests).toEqual([expect.stringMatching(/GET .*\/api\/queue -> HTTP 503/)])
})

test('UI-06 refresh fails with a snapshot on screen: last confirmed state kept and marked, retry clears it', async ({ page, api, diagnostics }) => {
  await api.issue('Currency')
  await openBoard(page)
  await expect(windowsRegion(page).getByRole('listitem', { name: '№ 01' })).toContainText('7 хв Очікування нового клієнта')
  await failNext(page, '**/api/queue')
  await refreshButton(page).click()
  await expect(page.getByText(/Не вдалося оновити стан черги/)).toBeVisible()
  await expect(page.getByText(/Показано останній підтверджений стан/)).toBeVisible()
  await expect(page.getByText('Останній підтверджений стан', { exact: true })).toBeVisible()
  await expect(windowsRegion(page).getByRole('listitem', { name: '№ 01' })).toContainText('7 хв Очікування нового клієнта')

  const retry = page.getByRole('button', { name: 'Спробувати ще раз' })
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Не вдалося оновити стан черги/)).toHaveCount(0)
  await expect(page.getByText('Очікування враховує вже видані талони')).toBeVisible()
  await expect.poll(() => focusedName(page)).toBe('BUTTON Оновити')
  expect(diagnostics.failedRequests).toEqual([expect.stringMatching(/GET .*\/api\/queue -> HTTP 503/)])
})

test('UI-06 comparison fails: own message, live queue untouched, keyboard retry shows the calculation and moves focus to the heading', async ({ page, api, diagnostics }) => {
  await api.issue('Regular')
  const before = await api.queue()
  await failNext(page, '**/api/comparison')
  await page.goto('/#/comparison')
  await expect(page.getByText(/Не вдалося отримати розрахунок/)).toBeVisible()
  await expect(page.getByText(/Жива черга не змінювалась/)).toBeVisible()
  expect(await api.queue()).toEqual(before)

  const retry = page.getByRole('button', { name: 'Повторити розрахунок' })
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Середнє очікування · всі 12' })).toContainText('7:20')
  await expect(retry).toHaveCount(0)
  await expect.poll(() => focusedName(page)).toBe('H1 Порівняння стратегій')
  expect(await api.queue()).toEqual(before)
  expect(diagnostics.failedRequests).toEqual([expect.stringMatching(/GET .*\/api\/comparison -> HTTP 503/)])
})
