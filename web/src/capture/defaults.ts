import type { CaptureResult } from './types'

export type CaptureDefaults = {
  look?: string
  watermark?: string
  prefix?: string
  automaticTags?: boolean
  tags?: string
}
function cleaned(raw: unknown, n: number) {
  return typeof raw === 'string'
    ? Array.from(raw.replace(/[\x00-\x1f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim())
        .slice(0, n)
        .join('')
    : ''
}
export function normalizeDefaults(input?: CaptureDefaults): Required<CaptureDefaults> {
  return {
    look: ['mist', 'paper', 'clay', 'summit', 'slate'].includes(input?.look ?? '') ? input!.look! : 'plain',
    watermark: cleaned(input?.watermark, 56),
    prefix: cleaned(input?.prefix, 32),
    tags: cleaned(input?.tags, 140),
    automaticTags: input?.automaticTags === true,
  }
}
export function describeCapture(
  result: Pick<CaptureResult, 'kind' | 'sourceKind' | 'title'>,
  config?: CaptureDefaults,
) {
  const extras = normalizeDefaults(config)
  const kind = result.kind === 'image' ? 'screenshot' : 'recording'
  const source = result.sourceKind
  const tags = extras.automaticTags ? [kind, ...(source ? [source] : [])] : []
  const title = cleaned([extras.prefix, result.title].filter(Boolean).join(' · '), 100)
  for (const item of extras.tags.split(',')) {
    const value = cleaned(item.trim().replace(/^#/, ''), 40)
    if (value && !tags.some(v => v.toLowerCase() === value.toLowerCase())) tags.push(value)
  }
  return {
    title,
    tags: tags.slice(0, 14),
    style: extras.look !== 'plain' || extras.watermark ? extras : undefined,
  }
}
