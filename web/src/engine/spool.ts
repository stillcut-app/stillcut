import type { StreamTargetChunk } from 'mediabunny'

/** Encoders may seek back to rewrite a header. Keep output in immutable
 * Blob pages, replacing just the pages affected by each write. This avoids
 * growing a second, contiguous copy of a recording on the JS heap. */
export const PAGE = 2 ** 21

export class Spool {
  private pages: Blob[] = []
  write = ({ data, position }: StreamTargetChunk) => {
    let i = 0
    while (i < data.length) {
      const index = Math.floor(position / PAGE)
      const offset = position % PAGE
      const n = Math.min(data.length - i, PAGE - offset)
      const current = this.pages[index]
      const parts: BlobPart[] = []
      if (offset > 0) {
        if (current) parts.push(current.slice(0, offset))
        const gap = offset - (current?.size ?? 0)
        if (gap > 0) parts.push(new Uint8Array(gap))
      }
      parts.push(data.subarray(i, i + n))
      if (current && current.size > offset + n) parts.push(current.slice(offset + n))
      this.pages[index] = new Blob(parts)
      position += n
      i += n
    }
  }

  finish(type: string) {
    const parts: Blob[] = []
    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i]
      if (page) parts.push(page)
      if (i < this.pages.length - 1 && (!page || page.size < PAGE)) {
        parts.push(new Blob([new Uint8Array(PAGE - (page?.size ?? 0))]))
      }
    }
    const result = new Blob(parts, { type })
    this.pages = []
    return result
  }
}
