import { clamp, geometry, outputSize } from '../engine/geometry.ts'
import type { Annotation, Project, Rect, Size } from '../engine/model'

export type Word = Rect & { text: string; line: number }
export type Suggestion = {
  kind: 'Email' | 'Phone' | 'Payment number'
  bounds: Rect
}
export type Coverage = 'normal' | 'wide'
type Span = Word & { start: number; end: number }
const email =
  /(?<![\p{L}\p{N}_.%+-])[\p{L}\p{N}._%+-]{1,64}\s*@\s*(?:[\p{L}\p{N}-]{1,63}\s*\.\s*){1,6}\p{L}{2,63}(?![\p{L}\p{N}_-])/gu
const number = /(?<![\p{L}\p{N}_@])(?:\+\s*)?\(?\d[\d\s().-]{5,42}\d(?![\p{L}\p{N}_@])/gu

function category(raw: string): Suggestion['kind'] | undefined {
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 19) return
  // Avoid common dates, versions and IPv4. No attempt is made to validate
  // accounts or identify the issuer of a number.
  if (/^(?:\d{4}[-. ]\d{1,2}[-. ]\d{1,2}|\d{1,2}[-. ]\d{1,2}[-. ]\d{2,4}|(?:\d{1,3}\.){3}\d{1,3})$/.test(raw))
    return
  if (digits.length >= 13 && /^[\d -]+$/.test(raw)) {
    const groups = raw.split(/[ -]+/)
    if (
      groups.length === 1 ||
      (groups.length >= 3 && groups.slice(0, -1).every(g => g.length >= 3 && g.length <= 6))
    )
      return 'Payment number'
  }
  if (digits.length <= 15 && (/[+(). -]/.test(raw) || digits.length === 10 || digits.length === 11))
    return 'Phone'
}

function union(words: Span[]): Rect {
  const x = Math.min(...words.map(w => w.x))
  const y = Math.min(...words.map(w => w.y))
  return {
    x,
    y,
    width: Math.max(...words.map(w => w.x + w.width)) - x,
    height: Math.max(...words.map(w => w.y + w.height)) - y,
  }
}

// Keep the OCR text transient. A review entry carries only a category and the
// union of complete recognized word boxes. It never contains the matched value.
export function privateSuggestions(words: Word[], size: Size) {
  const entries: Suggestion[] = []
  let limited = false
  let current: Span[] = []
  let text = ''
  function flush() {
    if (!current.length) return
    const addresses = [...text.matchAll(email)]
    function add(kind: Suggestion['kind'], match: RegExpExecArray) {
      const end = match.index + match[0].length
      const selected = current.filter(w => w.end > match.index && w.start < end)
      if (!selected.length) return
      const bounds = union(selected)
      if (
        entries.some(
          p =>
            p.bounds.x === bounds.x &&
            p.bounds.y === bounds.y &&
            p.bounds.width === bounds.width &&
            p.bounds.height === bounds.height,
        )
      )
        return
      if (entries.length >= 100) {
        limited = true
        return
      }
      entries.push({ kind, bounds })
    }
    for (const match of addresses) add('Email', match)
    for (const match of text.matchAll(number)) {
      if (addresses.some(a => a.index < match.index + match[0].length && a.index + a[0].length > match.index))
        continue
      const kind = category(match[0])
      if (kind) add(kind, match)
    }
    current = []
    text = ''
  }
  for (const w of words) {
    if (
      ![w.x, w.y, w.width, w.height, w.line].every(Number.isFinite) ||
      w.width <= 0 ||
      w.height <= 0 ||
      w.x < 0 ||
      w.y < 0 ||
      w.x + w.width > 1.00001 ||
      w.y + w.height > 1.00001 ||
      !w.text.trim()
    ) {
      limited = true
      flush()
      continue
    }
    const word = w.text
      .normalize('NFKC')
      .replace(/[\u2010-\u2015]/g, '-')
      .trim()
    const last = current.at(-1)
    if (last) {
      const gap = Math.max(last.x - w.x - w.width, w.x - last.x - last.width) * size.width
      if (w.line !== last.line || gap > Math.max(14, Math.max(last.height, w.height) * size.height * 2.5))
        flush()
    }
    if (current.length) text += ' '
    const start = text.length
    text += word
    current.push({ ...w, start, end: text.length })
  }
  flush()
  entries.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x)
  return { entries, limited }
}

// A composited rectangle may be rotated or under perspective. A source
// rectangle covering all four inverse-projected corners is conservative.
// Reject frame titles and wallpaper: annotations cannot cover those surfaces.
export function masksFor(
  media: Size,
  doc: Project,
  time: number,
  entries: Suggestion[],
  coverage: Coverage,
): (Annotation | null)[] {
  const size = outputSize(media, doc)
  const map = geometry(media, doc, size, time)
  const crop = doc.crop
  const right = crop.x + crop.width,
    bottom = crop.y + crop.height
  return entries.map(({ bounds }, index) => {
    const x = bounds.x * size.width,
      y = bounds.y * size.height
    const w = bounds.width * size.width,
      h = bounds.height * size.height
    const corners = (pad: number) =>
      [
        { x: x - pad, y: y - pad },
        { x: x + w + pad, y: y - pad },
        { x: x - pad, y: y + h + pad },
        { x: x + w + pad, y: y + h + pad },
      ].map(map.canvasToSource)
    if (
      corners(0).some(
        p => !(p.x >= crop.x - 1e-6 && p.x <= right + 1e-6 && p.y >= crop.y - 1e-6 && p.y <= bottom + 1e-6),
      )
    )
      return null
    const points = corners(clamp(h * 0.27, 4, 36) * (coverage === 'wide' ? 2 : 1))
    if (points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null
    const xs = points.map(p => p.x),
      ys = points.map(p => p.y)
    return {
      id: 'private-preview-' + index,
      type: 'redact',
      color: '#121318',
      size: 1,
      x: clamp(Math.min(...xs), crop.x, right),
      y: clamp(Math.min(...ys), crop.y, bottom),
      x2: clamp(Math.max(...xs), crop.x, right),
      y2: clamp(Math.max(...ys), crop.y, bottom),
    }
  })
}

// Verify the actual rendered composition before committing. A caption, frame,
// border or rounded corner could be drawn on top of a source annotation.
export function opaque(ctx: CanvasRenderingContext2D, bounds: Rect) {
  const { width, height } = ctx.canvas
  const x = Math.floor(bounds.x * width)
  const top = Math.floor(bounds.y * height)
  const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height) * height))
  const w = Math.min(width, Math.ceil((bounds.x + bounds.width) * width)) - x
  if (w <= 0 || bottom <= top) return false
  const step = Math.max(1, Math.floor(262144 / w))
  for (let y = top; y < bottom; y += step) {
    const data = ctx.getImageData(x, y, w, Math.min(step, bottom - y)).data
    for (let i = 0; i < data.length; i += 4) {
      if (
        data[i + 3] !== 255 ||
        Math.abs(data[i] - 18) > 2 ||
        Math.abs(data[i + 1] - 19) > 2 ||
        Math.abs(data[i + 2] - 24) > 2
      )
        return false
    }
  }
  return true
}
