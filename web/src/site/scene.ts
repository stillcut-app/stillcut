import type { Annotation } from '../engine/model'
import type { Work } from '../projects'
export const sceneWidth = 1920,
  sceneHeight = 1344
export type Area = [number, number, number, number]
export type Mark = { shape: 'arrow' | 'box' | 'pen'; points: [number, number][] }
export const initialArea: Area = [376, 190, 1248, 828]
export function encodeSelection(box: Area, marks: Mark[]) {
  // A URL fragment carries only integer coordinates and tools. Neither an
  // image nor any text typed by a visitor passes through the server.
  return '#' + [box.join(','), ...marks.map(m => m.shape + ',' + m.points.flat().join(','))].join('~')
}
export function decodeSelection(value: string) {
  const invalid = new Error('This selection is incomplete. Make a new selection on the home page.')
  if (value.length > 60000 || !value.startsWith('#')) throw invalid
  const [dimensions, ...encoded] = value.slice(1).split('~')
  const box = dimensions.split(',').map(Number) as Area
  const [x, y, width, height] = box
  if (
    box.length !== 4 ||
    !box.every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 8 ||
    height < 8 ||
    x + width > sceneWidth ||
    y + height > sceneHeight ||
    encoded.length > 30
  )
    throw invalid
  const annotations: Annotation[] = encoded.map((token, i) => {
    const [shape, ...coords] = token.split(',')
    if (
      (shape !== 'arrow' && shape !== 'box' && shape !== 'pen') ||
      coords.length < 4 ||
      coords.length % 2 ||
      coords.length > 512
    )
      throw invalid
    const points = []
    for (let i = 0; i < coords.length; i += 2) {
      const x = Number(coords[i]),
        y = Number(coords[i + 1])
      if (
        !Number.isSafeInteger(x) ||
        !Number.isSafeInteger(y) ||
        x < 0 ||
        y < 0 ||
        x > sceneWidth ||
        y > sceneHeight
      )
        throw invalid
      points.push({ x: x / sceneWidth, y: y / sceneHeight })
    }
    const last = points.at(-1)!
    return {
      type: shape,
      id: 'mountain-' + i,
      ...points[0],
      x2: last.x,
      y2: last.y,
      color: '#fffef6',
      size: 9,
      points: shape === 'pen' ? points : undefined,
    }
  })
  return {
    crop: { x: x / sceneWidth, y: y / sceneHeight, width: width / sceneWidth, height: height / sceneHeight },
    annotations,
  }
}
export async function sceneWork(hash: string): Promise<Work> {
  const edits = decodeSelection(hash)
  const [{ createWork }, { createProject }, response] = await Promise.all([
    import('../projects'),
    import('../engine/model'),
    fetch('/summit.webp'),
  ])
  if (!response.ok) throw new Error('Try loading the artwork again.')
  const source = await response.blob()
  const work = await createWork(source, 'Summit crossing', false)
  const doc = createProject({ video: false, width: sceneWidth, height: sceneHeight, duration: 5 })
  work.doc = { ...doc, ...edits }
  return work
}
export async function renderSelection(hash: string) {
  const [work, { loadMedia, exportMedia }] = await Promise.all([sceneWork(hash), import('../engine')])
  const media = await loadMedia(work.source)
  try {
    return await exportMedia(media, work.doc!, { format: 'png' })
  } finally {
    media.dispose()
  }
}
