// Helpers for the files the UI saves (ticket PDF, journal CSV): read the real download, parse the real bytes.
import type { Download } from '@playwright/test'
import { readFileSync } from 'node:fs'

/** Bytes of a finished browser download. */
export async function downloadBytes(download: Download): Promise<Buffer> {
  expectNoFailure(await download.failure())
  return readFileSync(await download.path())
}

function expectNoFailure(failure: string | null): void {
  if (failure !== null) throw new Error(`download failed: ${failure}`)
}

export interface PdfContent {
  pages: number
  /** Page size in PDF points. */
  size: { width: number; height: number }
  title: string | undefined
  /** Every text run of the page, in drawing order. */
  runs: string[]
  /** The runs joined with newlines. */
  text: string
}

/**
 * Parses a PDF with pdf.js (the Mozilla reader that browsers ship; its legacy build runs on Node). The ticket PDF
 * has an embedded subset font, so only a real parser with ToUnicode support can read the Ukrainian text back.
 */
export async function readPdf(bytes: Uint8Array): Promise<PdfContent> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer it is given
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  })
  const doc = await task.promise
  try {
    const first = await doc.getPage(1)
    const view = first.getViewport({ scale: 1 })
    const runs: string[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent()
      for (const item of content.items) if ('str' in item && item.str.trim() !== '') runs.push(item.str)
    }
    const meta = await doc.getMetadata()
    const info = meta.info as { Title?: string }
    return {
      pages: doc.numPages,
      size: { width: view.width, height: view.height },
      title: info.Title,
      runs,
      text: runs.join('\n'),
    }
  } finally {
    await doc.destroy()
  }
}

export interface CsvFile {
  hasBom: boolean
  /** Text without the BOM. */
  text: string
  /** Every line break in the file is CRLF and the file ends with one. */
  crlfOnly: boolean
  /** Rows split by CRLF, cells by ';' (the test data contains no quoted cells). */
  rows: string[][]
}

export function readCsv(bytes: Uint8Array): CsvFile {
  const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const text = new TextDecoder('utf-8', { fatal: true }).decode(hasBom ? bytes.subarray(3) : bytes)
  const crlfOnly = text.endsWith('\r\n') && !/(^|[^\r])\n/.test(text) && !/\r(?!\n)/.test(text)
  const lines = text.split('\r\n')
  if (lines.at(-1) === '') lines.pop()
  return { hasBom, text, crlfOnly, rows: lines.map((line) => line.split(';')) }
}
