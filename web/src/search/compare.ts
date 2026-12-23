/** A small layout and colour comparison of an existing local thumbnail.
 * Never needs the source image, video decoder, filename, tags or a server. */
const size = 12
export function describe(rgba: Uint8ClampedArray, aspect: number) {
  if (rgba.length !== size * size * 4 || !(aspect > 0)) throw new Error('Invalid thumbnail dimensions.')
  const cells = new Float32Array(size * size * 3)
  const colors = new Float32Array(64)
  const edges = new Float32Array(size * size * 2)
  for (let i = 0; i < size * size; i++) {
    const r = rgba[i * 4] / 255,
      g = rgba[i * 4 + 1] / 255,
      b = rgba[i * 4 + 2] / 255
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    cells[3 * i] = y
    cells[3 * i + 1] = r - y
    cells[3 * i + 2] = b - y
    // Trilinear splatting avoids sharp changes at histogram boundaries.
    const rf = Math.min(2, Math.floor(r * 3)),
      gf = Math.min(2, Math.floor(g * 3)),
      bf = Math.min(2, Math.floor(b * 3))
    for (let q = 0; q < 8; q++) {
      const x = rf + (q & 1),
        y = gf + ((q >> 1) & 1),
        z = bf + (q >> 2)
      colors[x * 16 + y * 4 + z] +=
        ((1 - Math.abs(r * 3 - x)) * (1 - Math.abs(g * 3 - y)) * (1 - Math.abs(b * 3 - z))) / (size * size)
    }
    if (i % size) edges[2 * i] = y - cells[3 * (i - 1)]
    if (i >= size) edges[2 * i + 1] = y - cells[3 * (i - size)]
  }
  return { cells, colors, edges, aspect }
}
type Signature = ReturnType<typeof describe>
export function difference(a: Signature, b: Signature) {
  let layout = 0,
    frequencies = 0,
    edges = 0
  for (let i = 0; i < a.cells.length; i++)
    layout += Math.abs(a.cells[i] - b.cells[i]) * (i % 3 === 0 ? 1 : 0.4)
  for (let i = 0; i < a.colors.length; i++) frequencies += Math.abs(a.colors[i] - b.colors[i])
  for (let i = 0; i < a.edges.length; i++) edges += Math.abs(a.edges[i] - b.edges[i])
  return (
    (0.52 * layout + 0.16 * edges) / (size * size) +
    0.13 * frequencies +
    0.06 * Math.min(1, Math.abs(Math.log(a.aspect / b.aspect)))
  )
}

type Stored = { id: string; thumb: string }
const cache = new WeakMap<Stored, Signature>()
export async function similar<T extends Stored>(
  reference: T,
  items: T[],
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.imageSmoothingQuality = 'high'
  async function read(item: T) {
    signal.throwIfAborted()
    const known = cache.get(item)
    if (known) return known
    if (!/^data:image\/(?:jpeg|webp|png);base64,/.test(item.thumb) || item.thumb.length > 800000) return
    const image = new Image()
    image.src = item.thumb
    try {
      await image.decode()
      signal.throwIfAborted()
      context.fillStyle = 'white'
      context.fillRect(0, 0, size, size)
      context.drawImage(image, 0, 0, size, size)
      const result = describe(
        context.getImageData(0, 0, size, size).data,
        image.naturalWidth / image.naturalHeight,
      )
      cache.set(item, result)
      return result
    } catch {
      signal.throwIfAborted()
      return
    } finally {
      image.removeAttribute('src')
    }
  }
  const sample = await read(reference)
  if (!sample) throw new Error('Save this project again to update its preview.')
  const scored: { value: T; score: number }[] = []
  let last = performance.now()
  let seen = 0
  for (const item of items) {
    if (item.id === reference.id) continue
    const desc = await read(item)
    if (desc) scored.push({ value: item, score: difference(sample, desc) })
    seen++
    if (performance.now() - last > 35) {
      progress(seen)
      await new Promise(resolve => setTimeout(resolve, 1))
      last = performance.now()
    }
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, 12)
    .map(v => v.value)
}
