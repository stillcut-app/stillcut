// Inputs are checked here and again by the service worker. Never use a URL
// supplied by a webpage as either a capture target or a handoff destination.
export const breakpoints = {
  current: null,
  phone: [390, 844],
  tablet: [820, 1180],
  desktop: [1440, 900],
}

export function viewport(name, width, height) {
  if (name === 'custom') {
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 320 ||
      width > 2560 ||
      height < 240 ||
      height > 2160
    ) {
      throw new Error('Use a width from 320 to 2560 and a height from 240 to 2160.')
    }
    return [width, height]
  }
  if (!Object.hasOwn(breakpoints, name)) throw new Error('Select a viewport size.')
  return breakpoints[name]
}

export function destination(value) {
  let base
  try {
    base = new URL(value)
  } catch {
    throw new Error('Enter a Stillcut server address, including https://.')
  }
  const valid =
    base.protocol === 'https:' ||
    (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))
  if (
    !valid ||
    !base.hostname ||
    base.hostname.includes('*') ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  ) {
    throw new Error('Use only the HTTPS origin, or an HTTP localhost address for a local server.')
  }
  return { origin: base.origin, permission: base.protocol + '//' + base.hostname + '/*' }
}

export function ensureArea(width, height) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384 ||
    width * height > 32_000_000
  ) {
    throw new Error('This page is too large for a single capture. Try Viewport or a smaller width.')
  }
}

export const pngFits = data =>
  typeof data === 'string' &&
  data.startsWith('iVBORw0KGgo') &&
  data.length <= 32 * 1024 * 1024 &&
  data.length % 4 === 0
