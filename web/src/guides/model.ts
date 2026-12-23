import { clipDuration, duration, type Project } from '../engine/model.ts'
import { cueIssue, seconds, stamp, type Cue } from '../studio/clip-ops.ts'

export type Chapter = { time: number; title: string }
export type Guide = { revision?: string; chapters: Chapter[]; cues: Cue[] }
export type GuideSeed = Guide & { duration: number; source: 'captions' | 'speech' }

// Join adjacent audible source intervals before mapping lines. Cutting through
// a sentence, muting part of it, or skipping a word must not publish the text
// from that gap. Splitting a continuous take to change speed is harmless.
function audibleSpeech(doc: Project, lines: Cue[]) {
  const result: Cue[] = []
  const sorted = lines.slice().sort((a, b) => a.start - b.start)
  let offset = 0
  for (let i = 0; i < doc.clips.length;) {
    const first = doc.clips[i]
    if (first.muted || first.volume <= 0) {
      offset += clipDuration(first)
      i++
      continue
    }
    const run: { start: number; end: number; speed: number; offset: number }[] = []
    let end = first.start
    while (i < doc.clips.length) {
      const clip = doc.clips[i]
      if (clip.muted || clip.volume <= 0 || Math.abs(clip.start - end) > 1e-8) break
      run.push({ start: clip.start, end: clip.end, speed: clip.speed, offset })
      end = clip.end
      offset += clipDuration(clip)
      i++
    }
    const map = (n: number) => {
      let low = 0,
        high = run.length - 1
      while (low < high) {
        const mid = (low + high) >>> 1
        if (run[mid].end < n) low = mid + 1
        else high = mid
      }
      const span = run[low]
      return span.offset + (n - span.start) / span.speed
    }
    for (const line of sorted) {
      if (line.start >= end) break
      if (line.start >= first.start && line.end <= end && line.end > line.start) {
        result.push({ start: map(line.start), end: map(line.end), text: line.text })
        if (result.length >= 3000) return result
      }
    }
  }
  return result
}

export function guideSeed(doc: Project, transcript?: Cue[], original?: Chapter[]): GuideSeed {
  const chapters: Chapter[] = []
  let offset = 0
  const sorted = original?.slice().sort((a, b) => a.time - b.time) ?? []
  for (const clip of doc.clips) {
    for (const { time, title } of sorted)
      if (time >= clip.start && time < clip.end && chapters.length < 100) {
        const mapped = offset + (time - clip.start) / clip.speed
        if (chapters.at(-1)?.time !== mapped) chapters.push({ time: mapped, title })
      }
    offset += clipDuration(clip)
  }
  const visible = doc.captions.length > 0
  const cues = visible
    ? doc.captions.map(({ start, end, text }) => ({ start, end, text })).sort((a, b) => a.start - b.start)
    : audibleSpeech(doc, transcript || [])
  return { duration: duration(doc), cues, chapters, source: visible ? 'captions' : 'speech' }
}
export function chapterText(chapters: Chapter[]) {
  return chapters.map(c => stamp(c.time).replace(/\.000$/, '') + ' ' + c.title).join('\n')
}

export function prepareGuide(text: string, cues: Cue[], total: number, revision?: string): Guide {
  const chapters: Chapter[] = []
  for (const row of text.trim().split('\n')) {
    if (!row.trim()) continue
    const parts = row.trim().match(/^(\S+)\s+(.+)$/)
    const time = seconds(parts?.[1] || '')
    const title = parts?.[2].trim()
    if (!title || title.length > 100 || !(time >= 0 && time < total))
      throw new Error(
        'Chapter ' +
          (chapters.length + 1) +
          ' needs a time inside the video and a short title, like 0:00 Intro.',
      )
    if (chapters.length >= 100) throw new Error('Use up to 100 chapters.')
    if ((chapters.at(-1)?.time ?? -1) >= time)
      throw new Error('List chapters in order with different start times.')
    chapters.push({ time, title })
  }
  const issue = cueIssue(cues, total)
  if (issue) throw new Error(issue.message)
  const output = {
    chapters,
    cues: cues.map(({ start, end, text }, index) => ({
      start: Math.max(cues[index - 1]?.end ?? 0, start),
      end,
      text: text.trim(),
    })),
    revision,
  }
  if (new TextEncoder().encode(JSON.stringify(output)).length > 512 * 1024 - 128)
    throw new Error('Use a shorter transcript, up to 512 KB including chapter titles and timings.')
  return output
}
