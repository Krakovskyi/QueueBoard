// Layout probes for narrow-screen checks (T13.4): readable cells, no hidden sideways scrolling.
import type { Locator, Page } from '@playwright/test'

/**
 * Body cells (th/td) of a table that are not fully readable inside the viewport:
 * outside [0, innerWidth], zero-sized, hidden, clipped text, tiny font, or inside a horizontally scrolled container.
 */
export async function cellsOutsideViewport(page: Page, table: Locator): Promise<string[]> {
  await table.waitFor()
  return table.locator('tbody th, tbody td').evaluateAll((cells) => {
    const problems: string[] = []
    const viewport = window.innerWidth
    for (const cell of cells as HTMLElement[]) {
      const label = `${cell.tagName} "${(cell.textContent ?? '').trim().slice(0, 40)}"`
      const style = getComputedStyle(cell)
      const rect = cell.getBoundingClientRect()
      if (style.display === 'none' || style.visibility === 'hidden') problems.push(`${label}: hidden`)
      else if (rect.width < 1 || rect.height < 1) problems.push(`${label}: zero size`)
      else if (rect.left < -0.5 || rect.right > viewport + 0.5) problems.push(`${label}: x ${Math.round(rect.left)}..${Math.round(rect.right)} outside 0..${viewport}`)
      if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`${label}: text clipped (${cell.scrollWidth} > ${cell.clientWidth})`)
      if (parseFloat(style.fontSize) < 12) problems.push(`${label}: font ${style.fontSize}`)
      for (let el = cell.parentElement; el && el !== document.body; el = el.parentElement) {
        const overflowX = getComputedStyle(el).overflowX
        if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
          problems.push(`${label}: inside a sideways scroller (${el.scrollWidth} > ${el.clientWidth})`)
          break
        }
      }
    }
    return problems
  })
}

/** Data cells whose visible field label (::before from data-label) is missing in the stacked narrow layout. */
export async function cellsWithoutVisibleLabel(table: Locator): Promise<string[]> {
  return table.locator('tbody td[data-label]').evaluateAll((cells) =>
    (cells as HTMLElement[])
      .filter((cell) => {
        const before = getComputedStyle(cell, '::before')
        return before.display === 'none' || !before.content.includes(cell.dataset.label ?? '\u0000')
      })
      .map((cell) => `${cell.dataset.label}: "${(cell.textContent ?? '').trim()}"`),
  )
}

/** Presses Tab `presses` times and returns focus targets that are not native controls (e.g. a nameless scroller). */
export async function nonControlTabStops(page: Page, presses: number): Promise<string[]> {
  const odd = new Set<string>()
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'BODY'].includes(el.tagName)) return null
      return `${el.tagName}.${el.className} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`
    })
    if (stop) odd.add(stop)
  }
  return [...odd]
}

/** true when rows are rendered as stacked cards (narrow layout), false for a real table layout. */
export async function rowsAreCards(table: Locator): Promise<boolean> {
  return table.locator('tbody tr').first().evaluate((row) => getComputedStyle(row).display === 'grid')
}

/** Every element on the page that currently scrolls sideways (hidden inner horizontal scroll). */
export async function sidewaysScrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = []
    if (document.documentElement.scrollWidth > window.innerWidth) found.push(`page ${document.documentElement.scrollWidth} > ${window.innerWidth}`)
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const overflowX = getComputedStyle(el).overflowX
      if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        found.push(`${el.tagName}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`)
      }
    }
    return found
  })
}
