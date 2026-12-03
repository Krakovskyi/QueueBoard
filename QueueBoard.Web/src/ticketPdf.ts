// Customer ticket as a real PDF, built in the browser from the ticket confirmed by the 201 response.
// Part of the main bundle (about 8 KB); only the two font files are fetched, same origin, when a PDF is made.
// This module sends no API request and uses no external network and no PDF library (the button's one read-only
// GET /api/queue is in Board.tsx): a minimal PDF 1.7 writer with the embedded TrueType font (Type0 / CIDFontType2,
// Identity-H) and a ToUnicode map, so Cyrillic renders everywhere and the text can be selected and extracted.
// Fonts: Noto Sans subset (Latin + Ukrainian Cyrillic), SIL Open Font License 1.1 — see assets/fonts/OFL.txt.
import type { Ticket } from './api'
import boldFontUrl from './assets/fonts/NotoSans-Bold-subset.ttf?url'
import regularFontUrl from './assets/fonts/NotoSans-Regular-subset.ttf?url'
import { formatMinutes, formatWindow } from './format'
import { DEMO_TICKET_LABEL, DEMO_TICKET_NUMBER, serviceLabel, ticketStatusLabel } from './labels'

export interface TicketPdfInput {
  ticket: Ticket
  /** demoSessionId of the snapshot returned together with the ticket. */
  demoSessionId: string | null
}

export const ticketPdfFileName = (ticket: Ticket): string => `QueueBoard-${ticket.number}.pdf`

// ------------------------------------------------------------------ TrueType: the few tables a PDF needs

interface Font {
  name: string
  bytes: Uint8Array
  unitsPerEm: number
  bbox: [number, number, number, number]
  ascent: number
  descent: number
  capHeight: number
  advance: number[] // by glyph id
  cmap: Map<number, number> // code point -> glyph id
  used: Map<number, number> // glyph id -> code point (for W and ToUnicode)
}

function parseFont(name: string, buffer: ArrayBuffer): Font {
  const view = new DataView(buffer)
  const tables = new Map<string, number>()
  const count = view.getUint16(4)
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16
    const tag = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
    tables.set(tag, view.getUint32(at + 8))
  }
  const table = (tag: string): number => {
    const offset = tables.get(tag)
    if (offset === undefined) throw new Error(`font table ${tag} missing`)
    return offset
  }
  const head = table('head')
  const hhea = table('hhea')
  const unitsPerEm = view.getUint16(head + 18)
  const bbox: Font['bbox'] = [view.getInt16(head + 36), view.getInt16(head + 38), view.getInt16(head + 40), view.getInt16(head + 42)]
  const ascent = view.getInt16(hhea + 4)
  const descent = view.getInt16(hhea + 6)
  const metricsCount = view.getUint16(hhea + 34)
  const glyphCount = view.getUint16(table('maxp') + 4)
  const hmtx = table('hmtx')
  const advance: number[] = []
  for (let g = 0; g < glyphCount; g++) advance.push(view.getUint16(hmtx + Math.min(g, metricsCount - 1) * 4))
  const os2 = tables.get('OS/2')
  const capHeight = os2 !== undefined && view.getUint16(os2) >= 2 ? view.getInt16(os2 + 88) : ascent

  // cmap format 4 (Windows Unicode BMP)
  const cmapTable = table('cmap')
  const cmap = new Map<number, number>()
  const subtables = view.getUint16(cmapTable + 2)
  for (let i = 0; i < subtables; i++) {
    const rec = cmapTable + 4 + i * 8
    if (view.getUint16(rec) !== 3 || view.getUint16(rec + 2) !== 1) continue
    const sub = cmapTable + view.getUint32(rec + 4)
    if (view.getUint16(sub) !== 4) continue
    const segX2 = view.getUint16(sub + 6)
    const ends = sub + 14
    const starts = ends + segX2 + 2
    const deltas = starts + segX2
    const ranges = deltas + segX2
    for (let s = 0; s < segX2; s += 2) {
      const end = view.getUint16(ends + s)
      const start = view.getUint16(starts + s)
      const delta = view.getInt16(deltas + s)
      const rangeOffset = view.getUint16(ranges + s)
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let gid: number
        if (rangeOffset === 0) gid = (c + delta) & 0xffff
        else {
          gid = view.getUint16(ranges + s + rangeOffset + (c - start) * 2)
          if (gid !== 0) gid = (gid + delta) & 0xffff
        }
        if (gid !== 0) cmap.set(c, gid)
      }
    }
  }
  return { name, bytes: new Uint8Array(buffer), unitsPerEm, bbox, ascent, descent, capHeight, advance, cmap, used: new Map() }
}

const scale = (font: Font, units: number): number => Math.round((units * 1000) / font.unitsPerEm)

function glyphs(font: Font, text: string): number[] {
  return Array.from(text, (ch) => {
    const code = ch.codePointAt(0) ?? 0
    const gid = font.cmap.get(code) ?? 0
    if (gid !== 0) font.used.set(gid, code)
    return gid
  })
}

const textWidth = (font: Font, text: string, size: number): number =>
  Array.from(text).reduce((sum, ch) => sum + (font.advance[font.cmap.get(ch.codePointAt(0) ?? 0) ?? 0] ?? 0), 0) *
  (size / font.unitsPerEm)

// ------------------------------------------------------------------ page content

type Rgb = [number, number, number]
const BRAND: Rgb = [26, 16, 96] // #1a1060, the board background
const INK: Rgb = [22, 44, 54]
const MUTED: Rgb = [83, 104, 114]
const SOFT: Rgb = [233, 230, 250]
const LINE: Rgb = [200, 214, 218]
const WHITE: Rgb = [255, 255, 255]
const num = (n: number): string => (Math.round(n * 100) / 100).toString()
const colour = ([r, g, b]: Rgb, op: 'rg' | 'RG'): string => `${num(r / 255)} ${num(g / 255)} ${num(b / 255)} ${op}`

class Canvas {
  readonly ops: string[] = []
  private readonly fonts: Record<'F1' | 'F2', Font>
  constructor(fonts: Record<'F1' | 'F2', Font>) {
    this.fonts = fonts
  }
  text(value: string, x: number, y: number, size: number, font: 'F1' | 'F2', rgb: Rgb) {
    const hex = glyphs(this.fonts[font], value).map((g) => g.toString(16).padStart(4, '0')).join('')
    this.ops.push(`BT ${colour(rgb, 'rg')} /${font} ${num(size)} Tf 1 0 0 1 ${num(x)} ${num(y)} Tm <${hex}> Tj ET`)
  }
  width(value: string, size: number, font: 'F1' | 'F2'): number {
    return textWidth(this.fonts[font], value, size)
  }
  rect(x: number, y: number, w: number, h: number, rgb: Rgb) {
    this.ops.push(`${colour(rgb, 'rg')} ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`)
  }
  dashed(x1: number, y: number, x2: number, rgb: Rgb) {
    this.ops.push(`${colour(rgb, 'RG')} 1 w [4 3] 0 d ${num(x1)} ${num(y)} m ${num(x2)} ${num(y)} l S [] 0 d`)
  }
  /** Wrapped paragraph; returns the y below it. */
  paragraph(value: string, x: number, y: number, width: number, size: number, rgb: Rgb): number {
    let line = ''
    let cursor = y
    for (const word of value.split(' ')) {
      const next = line ? `${line} ${word}` : word
      if (line && this.width(next, size, 'F1') > width) {
        this.text(line, x, cursor, size, 'F1', rgb)
        cursor -= size * 1.4
        line = word
      } else line = next
    }
    if (line) this.text(line, x, cursor, size, 'F1', rgb)
    return cursor - size * 1.4
  }
}

function drawTicket(c: Canvas, ticket: Ticket, demoSessionId: string | null, W: number, H: number) {
  const left = 22
  const right = W - 22
  c.rect(0, H - 70, W, 70, BRAND)
  c.text('QueueBoard', left, H - 36, 17, 'F2', WHITE)
  c.text('Електронна черга · навчальне демо', left, H - 53, 8.5, 'F1', WHITE)
  c.text('ТАЛОН', right - c.width('ТАЛОН', 9, 'F2'), H - 36, 9, 'F2', WHITE)

  let y = H - 98
  c.text('Номер талона', left, y, 8.5, 'F1', MUTED)
  y -= 44
  c.text(ticket.number, left, y, 44, 'F2', INK)
  if (ticket.number === DEMO_TICKET_NUMBER) {
    y -= 16
    c.text(DEMO_TICKET_LABEL, left, y, 9, 'F1', MUTED)
  }
  y -= 26
  const service = serviceLabel(ticket.serviceType)
  c.rect(left, y - 6, c.width(service, 9.5, 'F2') + 16, 20, SOFT)
  c.text(service, left + 8, y, 9.5, 'F2', BRAND)

  const facts: Array<[string, string]> = [
    ['Вікно', formatWindow(ticket.windowId)],
    ['Очікування', formatMinutes(ticket.estimatedWaitMinutes)],
    ['Орієнтовний початок', ticket.estimatedStartAt],
    ['Статус', ticketStatusLabel(ticket.status)],
  ]
  const columns = [left, left + (right - left) / 2 + 6]
  y -= 30
  facts.forEach(([label, value], i) => {
    const x = columns[i % 2]
    const rowY = y - Math.floor(i / 2) * 50
    c.text(label, x, rowY, 8.5, 'F1', MUTED)
    c.text(value, x, rowY - 22, i < 2 ? 20 : 16, 'F2', INK)
  })
  y -= 94

  c.dashed(left, y, right, LINE)
  y -= 18
  y = c.paragraph(
    'Очікування і початок — прогноз до початку обслуговування, а не гарантований час прийому. ' +
      'Час симуляції: відлік від 09:00, реальний час не використовується.',
    left, y, right - left, 8.5, MUTED,
  )
  c.paragraph(
    'Навчальне демо з синтетичними даними, не банківський документ. Дані спільного демо можуть скидатися.' +
      (demoSessionId ? ` Сесія демо: ${demoSessionId}.` : ''),
    left, y - 4, right - left, 7.5, MUTED,
  )
}

// ------------------------------------------------------------------ PDF file

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s) // callers pass ASCII only

function utf16Hex(s: string): string {
  let hex = 'FEFF'
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase()
  return `<${hex}>`
}

function toUnicodeCMap(font: Font): string {
  const entries = [...font.used.entries()].sort((a, b) => a[0] - b[0])
  const blocks: string[] = []
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100)
    blocks.push(`${chunk.length} beginbfchar\n` +
      chunk.map(([g, u]) => `<${g.toString(16).padStart(4, '0')}> <${u.toString(16).padStart(4, '0')}>`).join('\n') +
      '\nendbfchar')
  }
  return ['/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def', '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def', '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange', ...blocks,
    'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end'].join('\n')
}

class PdfWriter {
  private readonly objects: Uint8Array[][] = []
  reserve(): number {
    this.objects.push([])
    return this.objects.length
  }
  set(id: number, ...parts: Array<string | Uint8Array>) {
    this.objects[id - 1] = parts.map((p) => (typeof p === 'string' ? ascii(p) : p))
  }
  add(...parts: Array<string | Uint8Array>): number {
    const id = this.reserve()
    this.set(id, ...parts)
    return id
  }
  stream(dict: string, data: Uint8Array): number {
    return this.add(`<< ${dict} /Length ${data.length} >>\nstream\n`, data, '\nendstream')
  }
  build(rootId: number, infoId: number): Uint8Array {
    const chunks: Uint8Array[] = [ascii('%PDF-1.7\n'), new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])]
    let offset = chunks[0].length + chunks[1].length
    const offsets: number[] = []
    this.objects.forEach((parts, i) => {
      offsets.push(offset)
      for (const part of [ascii(`${i + 1} 0 obj\n`), ...parts, ascii('\nendobj\n')]) {
        chunks.push(part)
        offset += part.length
      }
    })
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    const xref = [`xref\n0 ${this.objects.length + 1}\n`, '0000000000 65535 f \n',
      ...offsets.map((o) => `${o.toString().padStart(10, '0')} 00000 n \n`),
      `trailer\n<< /Size ${this.objects.length + 1} /Root ${rootId} 0 R /Info ${infoId} 0 R /ID [<${id}> <${id}>] >>\n`,
      `startxref\n${offset}\n%%EOF\n`].join('')
    chunks.push(ascii(xref))
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of chunks) {
      out.set(c, at)
      at += c.length
    }
    return out
  }
}

function embedFont(pdf: PdfWriter, font: Font): number {
  const file = pdf.stream(`/Length1 ${font.bytes.length}`, font.bytes)
  const [x1, y1, x2, y2] = font.bbox.map((v) => scale(font, v))
  const descriptor = pdf.add(`<< /Type /FontDescriptor /FontName /${font.name} /Flags 32 /FontBBox [${x1} ${y1} ${x2} ${y2}] ` +
    `/ItalicAngle 0 /Ascent ${scale(font, font.ascent)} /Descent ${scale(font, font.descent)} ` +
    `/CapHeight ${scale(font, font.capHeight)} /StemV 80 /FontFile2 ${file} 0 R >>`)
  const widths = [...font.used.keys()].sort((a, b) => a - b).map((g) => `${g} [${scale(font, font.advance[g] ?? 0)}]`).join(' ')
  const cid = pdf.add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${font.name} ` +
    `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R ` +
    `/DW 600 /W [${widths}] /CIDToGIDMap /Identity >>`)
  const toUnicode = pdf.stream('', ascii(toUnicodeCMap(font)))
  return pdf.add(`<< /Type /Font /Subtype /Type0 /BaseFont /${font.name} /Encoding /Identity-H ` +
    `/DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`)
}

async function loadFont(name: string, url: string, signal?: AbortSignal): Promise<Font> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`font ${response.status}`)
  return parseFont(name, await response.arrayBuffer())
}

// Font names carry a six-letter subset tag (ISO 32000-1, 9.6.4): the embedded fonts are subsets.
// `signal` cancels the font downloads (timeout, or the card left the screen); the promise then rejects.
export async function buildTicketPdf({ ticket, demoSessionId }: TicketPdfInput, signal?: AbortSignal): Promise<Uint8Array> {
  const [regular, bold] = await Promise.all([
    loadFont('QBTKTR+NotoSans-Regular', regularFontUrl, signal),
    loadFont('QBTKTB+NotoSans-Bold', boldFontUrl, signal),
  ])
  const W = 297.64 // A6, points
  const H = 419.53
  const canvas = new Canvas({ F1: regular, F2: bold })
  drawTicket(canvas, ticket, demoSessionId, W, H)

  const pdf = new PdfWriter()
  const catalog = pdf.reserve()
  const pages = pdf.reserve()
  const page = pdf.reserve()
  const content = pdf.stream('', ascii(canvas.ops.join('\n')))
  const f1 = embedFont(pdf, regular)
  const f2 = embedFont(pdf, bold)
  pdf.set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R /Lang (uk-UA) >>`)
  pdf.set(pages, `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`)
  pdf.set(page, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${W} ${H}] ` +
    `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`)
  const now = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const info = pdf.add(`<< /Title ${utf16Hex(`QueueBoard — талон ${ticket.number}`)} ` +
    `/Subject ${utf16Hex('Талон електронної черги (навчальне демо)')} /Creator (QueueBoard) /Producer (QueueBoard) ` +
    `/CreationDate (D:${now}Z) >>`)
  return pdf.build(catalog, info)
}
