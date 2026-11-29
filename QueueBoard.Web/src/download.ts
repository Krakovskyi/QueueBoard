// Read-only exports built in the browser from data the server already confirmed. No requests, no state changes.
import type { QueueSnapshot } from './api'
import { formatWindow } from './format'
import { DEMO_TICKET_LABEL, DEMO_TICKET_NUMBER, serviceShortLabel, ticketStatusLabel } from './labels'

/** Saves a Blob through a temporary link with the `download` attribute (an explicit user click only). */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

const CSV_SEPARATOR = ';' // the list separator of Excel in the Ukrainian locale

/** One CSV cell: neutralises spreadsheet formulas, quotes when needed (RFC 4180 style). */
export function csvCell(value: string | number): string {
  let text = String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[";\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text
}

/** Journal of the confirmed snapshot as UTF-8 CSV with BOM (readable in Excel), CRLF line ends. */
export function journalCsv(snapshot: QueueSnapshot): string {
  const header = ['Талон', 'Мітка', 'Послуга', 'Вікно', 'Очікування, хв', 'Орієнтовний початок', 'Статус']
  const rows = snapshot.tickets.map((t) => [
    t.number,
    t.number === DEMO_TICKET_NUMBER ? DEMO_TICKET_LABEL : '',
    serviceShortLabel(t.serviceType),
    formatWindow(t.windowId),
    t.estimatedWaitMinutes,
    t.estimatedStartAt,
    ticketStatusLabel(t.status),
  ])
  const lines = [header, ...rows].map((cells) => cells.map(csvCell).join(CSV_SEPARATOR))
  return `﻿${lines.join('\r\n')}\r\n`
}

export const journalCsvFileName = (snapshot: QueueSnapshot): string =>
  snapshot.demoSessionId ? `QueueBoard-journal-${snapshot.demoSessionId}.csv` : 'QueueBoard-journal.csv'
