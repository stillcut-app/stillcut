// Browser-only entry point for clip-provider.mjs. Every callback is synthetic.
import React from 'react'
import { createRoot } from 'react-dom/client'
import '../web/src/base.css'
import { propose } from '../web/src/cloud/client.ts'
import { createProject } from '../web/src/engine/model.ts'
import Clips from '../web/src/studio/Clips.tsx'

const state = window.clipScenario
const root = createRoot(document.querySelector('#root'))
const doc = createProject({ width: 640, height: 360, duration: 10, video: true })
doc.clips = [
  { ...doc.clips[0], start: 6, end: 10, speed: 2 },
  { ...doc.clips[0], id: 'early', start: 1, end: 4 },
]
doc.annotations = [
  { id: 'private', type: 'redact', color: '#111111', size: 2, x: 0.1, y: 0.2, x2: 0.3, y2: 0.6 },
]

async function transcribe(signal) {
  state.transcriptions++
  if (state.transcriptions === 1) {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return [{ start: 1, end: 4, text: 'Cancelled' }]
  }
  return [
    { start: 1, end: 2, text: 'Second scene' },
    { start: 4.5, end: 5.5, text: 'Discarded scene' },
    { start: 6.5, end: 7.5, text: 'First scene' },
  ]
}
window.renderClipScenario = connected => {
  root.render(
    React.createElement(Clips, {
      key: String(connected),
      doc,
      title: 'Private project title',
      time: 0,
      mode: 'motion',
      close() {},
      seek() {},
      apply: next => state.applied.push(next),
      saveClip: async next => state.saved.push(next),
      provider: connected ? 'ChatGPT' : undefined,
      transcriptionProvider: 'Whisper on your server',
      plan: connected ? (cues, instruction, signal) => propose(cues, instruction, signal, true) : undefined,
      transcribe: connected ? transcribe : undefined,
      connect: target => state.connections.push(target),
    }),
  )
}
window.renderClipScenario(true)
