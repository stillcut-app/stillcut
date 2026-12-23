// “Transfer”, a miniature composed for this edit. The note events, oscillators,
// envelopes, room and tactile sounds below are original. No sample files,
// plug-ins, music libraries or network access are required.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { T } from './timing.mjs'
import { fps, work } from './stage.mjs'

const sr = 48000,
  spf = sr / fps,
  total = T.end * spf,
  sec = 1 / sr
const { round, exp, sin, cos, min, max, abs, PI, tanh } = Math
const tau = 2 * PI
export const sound = join(work, 'transfer.wav')
const bus = () => [new Float32Array(total), new Float32Array(total)]
const hz = n => 440 * 2 ** ((n - 69) / 12)
const off = (t, d) => min(1, max(0, (d - t) * 70))
const edge = (t, a = 0.003) => 1 - exp(-t / a)
const between = (n, a, b) => min(b, max(a, n))
const rate = f => round(spf * f)
function generator(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1
}
// A note lives only while audible. Never construct per-frame sample arrays.
function voice([l, r], f, d, pan, level, sample) {
  const start = rate(f),
    end = min(total, start + round(d * sr)),
    a = level * cos(((1 + pan) * PI) / 4),
    b = level * sin(((1 + pan) * PI) / 4)
  for (let i = max(0, start); i < end; i++) {
    const t = (i - start) * sec
    const v = sample(t) * off(t, d)
    l[i] += a * v
    r[i] += b * v
  }
}

// A short felt pickup, a little detuned wood, and a resonant reed. Detune
// and decay vary with each key, without changing across separate renders.
function note(target, f, n, length, level, pan, kind = 'felt') {
  const rnd = generator(round(f * 119 + n * 13)),
    hz0 = hz(n),
    phase = tau * hz0
  const d = length / 60
  const detune = 0.0028 * rnd() + 0.0016
  const p = 0.9 + 0.07 * rnd()
  if (kind === 'felt') {
    voice(target, f, d, pan, level, t => {
      const a = phase * t
      const pressure = 0.78 * exp(-19 * t) + 0.18 * exp(-7 * t)
      const core =
        sin(a + pressure * sin(a * 1.997)) +
        0.34 * sin(a * (1 + detune)) +
        0.17 * sin(a * 2.0024) * exp(-9 * t)
      const key = rnd() * 0.12 * exp(-320 * t)
      return (core * edge(t, 0.0022) * exp(-p * 3.4 * t) + key) * 0.7
    })
  } else if (kind === 'reed') {
    voice(target, f, d, pan, level, t => {
      const a = phase * t + 0.038 * sin(2 * PI * 4.85 * t) + 0.14 * exp(-63 * t)
      const envelope = edge(t, 0.012) * (0.72 + 0.28 * exp(-12 * t)) * exp(-1.85 * t)
      return (
        envelope *
        (sin(a) +
          0.32 * sin(a * (1 - detune)) +
          0.17 * sin(a * 2 + 0.23) +
          0.14 * sin(a * 3 - 0.15) * exp(-5 * t)) *
        0.76
      )
    })
  } else if (kind === 'pluck') {
    voice(target, f, d, pan, level, t => {
      const a = phase * t
      const envelope = edge(t, 0.0016) * exp(-6.6 * t)
      return (
        envelope *
        (sin(a) +
          0.48 * sin(2 * a) * exp(-8 * t) +
          0.16 * sin(3 * a) * exp(-14 * t) +
          0.12 * sin(4 * a) * exp(-11 * t))
      )
    })
  } else if (kind === 'bass') {
    voice(target, f, d, pan, level, t => {
      const a = phase * t + 0.2 * exp(-85 * t)
      const envelope =
        edge(t, 0.004) * (0.85 + 0.15 * exp(-20 * t)) * exp(-1.54 * t) * min(1, max(0, (d - t) * 24))
      return (
        tanh(
          (sin(a) + 0.31 * sin(2 * a) + 0.19 * sin(3 * a) * exp(-4 * t) + 0.13 * sin(4 * a) * exp(-9 * t)) *
            1.18,
        ) * envelope
      )
    })
  } else {
    voice(target, f, d, pan, level, t => {
      const a = phase * t
      const envelope = edge(t, 0.057) * min(1, max(0, (d - t) * 2.8)) * exp(-t * 0.5)
      return (
        envelope * (sin(a) + 0.48 * sin(a * 1.003) + 0.35 * sin(a * 0.997) + 0.14 * sin(2 * a + 0.35)) * 0.66
      )
    })
  }
}

// Dry low drum, six-ply rim, brushed hats. Soft offbeats do the timekeeping
// through the first pullback. Low-mid body remains audible on phone speakers.
function kick(out, f, level) {
  const rnd = generator(round(f * 3965) + 917)
  voice(out, f, 0.43, 0, level, t => {
    const a = 2 * PI * (48.7 * t + 0.94 * (1 - exp(-64 * t)) + 0.24 * (1 - exp(-800 * t)))
    return (
      edge(t, 0.00016) *
      (tanh(1.38 * sin(a) + 0.17 * sin(a * 2.01)) * exp(-10 * t) + 0.13 * rnd() * exp(-470 * t))
    )
  })
}
function snare(out, f, level, brush = false) {
  const rnd = generator(87853 + round(f * 1322))
  let z = 0,
    m = 0
  voice(out, f, 0.22, 0.07, level, t => {
    const a = tau * (181 * t + 0.21 * (1 - exp(-109 * t)))
    const wood = (0.44 * sin(a) + 0.19 * sin(1.51 * a + 0.4)) * exp(-29 * t)
    const w = rnd()
    z += 0.2 * (w - z)
    m += 0.81 * (w - m)
    const skin = (m - z) * (0.86 + 0.22 * cos(830 * t)) * exp(-t * (brush ? 38 : 18))
    return (wood + skin) * edge(t, 0.00032)
  })
  if (!brush)
    for (const d of [0, 0.48, 1.08]) {
      let z = 0,
        p = 0
      voice(out, f + d, 0.077, d - 0.5, level * 0.46, t => {
        const w = rnd()
        z += 0.09 * (w - z)
        p += 0.53 * (w - p)
        return (p - z) * exp(-37 * t) * edge(t, 0.001)
      })
    }
}
function hat(out, f, level, long = false, pan = 0) {
  const rnd = generator(16183 + round(f * 719))
  let z = 0,
    p = 0
  voice(out, f, long ? 0.205 : 0.093, pan, level, t => {
    const w = rnd()
    z += 0.49 * (w - z)
    p += 0.94 * (w - p)
    return (p - z) * edge(t, 0.0002) * exp(-t * (long ? 23 : 55))
  })
}
function glide(out, f, len, level, pan) {
  // A spring travelling along a rail, with a quiet pulse at each groove.
  const rnd = generator(172 + round(f * 151))
  let z = 0,
    scaled = 0
  voice(out, f, len / 60, pan, level, t => {
    const q = (t * 60) / len
    const contact = sin(PI * q) ** 1.4
    z += 0.34 * (rnd() - z)
    scaled += 0.1 * (z - scaled)
    return (z - scaled) * contact * (0.65 + 0.35 * sin(tau * (q * 3 + q * q * 9)))
  })
}
function latch(out, f, pan = 0, depth = 1, hard = 0.23) {
  // A single short switch with flex, rebound and a small case resonance.
  const rnd = generator(273811 + round(f * 71))
  for (const [delay, k, p] of [
    [0, 1, 1],
    [0.32, 0.45, 0.82],
    [3.25, 0.51, 1.16],
  ]) {
    let z = 0
    voice(out, f + delay, 0.058, pan, hard * k, t => {
      const w = rnd()
      z += 0.59 * (w - z)
      const a = t * tau * depth * p
      const key = (sin(a * 1645) + 0.46 * sin(a * 3106)) * exp(-370 * t)
      const shell = (0.48 * sin(a * 585) + 0.44 * sin(a * 837)) * exp(-155 * t)
      return edge(t, 0.00028) * (key + shell + 1.23 * z * exp(-330 * t))
    })
  }
}
function mechanisms() {
  const out = bus()
  latch(out, T.mode, 0.17, 1.04, 0.26)
  latch(out, T.record, 0.05, 0.86, 0.31)
  latch(out, T.visit, 0.12, 1.09, 0.21)
  latch(out, T.clips, 0.17, 0.89, 0.24)
  glide(out, T.cutLeft - 1, 18, 0.078, -0.23)
  glide(out, T.cutRight, 18, 0.058, 0.23)
  latch(out, T.cutLeft + 16, -0.28, 1.37, 0.19)
  latch(out, T.cutRight + 16, 0.22, 1.17, 0.23)
  latch(out, T.trim, 0.09, 0.93, 0.22)
  glide(out, T.release - 2, 14, 0.128, 0.03)
  latch(out, T.add, -0.15, 1.03, 0.27)
  latch(out, T.focus, 0.05, 1.22, 0.25)
  latch(out, T.clay, 0.14, 1.1, 0.19)
  latch(out, T.mist, 0.16, 0.9, 0.16)
  latch(out, T.menu, 0.24, 1.24, 0.19)
  latch(out, T.share, 0.23, 1.01, 0.22)
  latch(out, T.upload, 0.08, 0.91, 0.26)
  latch(out, T.open, 0.17, 0.92, 0.3)
  latch(out, T.secondVisit, 0.13, 0.85, 0.25)
  return out
}

const chords = [
  // root, voices. Chords pivot around Ab and C as the same visit returns.
  [29, [53, 56, 60, 63, 67]], // Fm9
  [25, [53, 56, 60, 63, 65]], // Dbmaj9
  [32, [51, 56, 60, 63, 70]], // Abadd9
  [27, [55, 58, 60, 65, 68]], // Eb6/9 sus
  [29, [53, 56, 60, 63, 67]],
  [25, [53, 56, 60, 63, 65]],
  [24, [51, 56, 60, 63, 70]],
  [27, [55, 58, 60, 65, 67]],
  [34, [53, 56, 60, 61, 65]], // Bbm9
  [25, [53, 56, 60, 63, 65]],
  [29, [53, 56, 60, 63, 67]],
  [27, [55, 58, 61, 65, 68]],
  [32, [51, 56, 60, 65, 70]], // Ab6/9
]
const refrain = [
  [0, 72, 26, 1],
  [22, 68, 16, 0.68],
  [38, 67, 13, 0.64],
  [53, 65, 36, 0.88],
  [90, 68, 19, 0.78],
  [106, 72, 16, 0.76],
  [121, 75, 31, 1],
  [158, 72, 16, 0.65],
  [177, 68, 37, 0.9],
]
function compose(chamber) {
  const bass = bus(),
    drums = bus(),
    keys = bus(),
    melody = bus(),
    pad = bus()
  const swing = chamber ? 1.39 : 0.93
  const drumlist = []
  for (const [bar, [low, voicing]] of chords.entries()) {
    const start = bar * 120
    const breathe = bar === 3 || bar === 9
    const chorus = bar === 10 || bar === 11
    const intensity = breathe ? 0.58 : bar < 2 ? 0.83 : 1
    const ii = chamber ? 0.62 : 1
    function chord(at, d, loud, kind = 'felt', order = voicing) {
      order.forEach((v, i) =>
        note(keys, start + at + i * 0.38, v, d, loud * (i === 0 ? 1 : 0.86), -0.38 + 0.19 * i, kind),
      )
    }
    function root(at, d, amp, extra = 0) {
      note(bass, start + at, low + extra, d, amp, 0, 'bass')
    }
    const strong = bar === 0 || bar === 2 || bar === 4 || bar === 6 || bar === 8 || bar === 10 || bar === 12
    if (bar === 12) {
      root(0, 66, 0.31)
      root(46, 45, 0.11, 12)
      chord(0, 158, 0.119, 'felt')
      chord(12, 138, 0.086, 'pad')
      kick(drums, start, 0.54)
      continue
    }
    if (chamber) {
      // Audition B, quieter pitched ostinato and reed over asymmetrical pulse.
      voicing.forEach((v, i) => note(pad, start + i * 2, v, 133, 0.073, i % 2 ? 0.46 : -0.46, 'pad'))
      for (let i = 0; i < 8; i++) {
        if ((breathe && i > 3) || (bar === 9 && i > 1)) continue
        note(
          keys,
          start + i * 15 + (i % 2 ? swing : 0),
          voicing[[0, 2, 4, 3, 1, 3, 2, 4][i]],
          24,
          (i === 0 ? 0.178 : 0.119) * intensity,
          ((i % 3) - 1) * 0.33,
          'pluck',
        )
      }
      root(0, 41, 0.25)
      if (!breathe) root(67, 40, 0.22, bar % 2 ? 7 : 12)
    } else {
      if (strong || bar === 7)
        voicing.forEach((v, i) => note(pad, start + i * 1.35, v, 125, 0.065, i % 2 ? 0.54 : -0.54, 'pad'))
      chord(strong ? 0 : 1, 48, 0.121 * (bar === 9 ? 0.75 : 1))
      if (!breathe) {
        chord(37.8 + swing, 22, 0.074, 'pluck', voicing.slice(1))
        chord(68.1, 34, 0.083, 'felt')
        if ([1, 4, 7, 10].includes(bar)) chord(104, 14, 0.076, 'pluck', voicing.slice(0, 3))
      } else if (bar === 3) {
        chord(89, 22, 0.075, 'pluck', voicing.slice(1, 4))
      }
      if (bar !== 0) {
        root(0, breathe ? 42 : 25, breathe ? 0.248 : 0.29)
        if (!breathe) {
          root(37.6 + swing, 16, 0.213, bar % 2 ? 7 : 12)
          root(52.4 + swing, 29, 0.286)
          root(82.5 + swing, 14, 0.229, 7)
          if (bar !== 8) root(104, 14, 0.22, 12)
        }
      } else {
        root(60, 40, 0.21)
        root(105, 12, 0.19, 7)
      }
    }
    const kicks = chamber
      ? strong
        ? [0, 67]
        : [0]
      : bar === 0
        ? [0, 60]
        : breathe
          ? [0]
          : bar === 8
            ? [0, 45, 75]
            : [0, bar % 3 === 0 ? 37.5 : 45, 60, bar % 2 ? 98 : 105]
    for (const beat of kicks) {
      kick(drums, start + beat, (beat === 0 ? 0.72 : 0.58) * ii * intensity)
      drumlist.push([rate(start + beat), ii * intensity])
    }
    if (!breathe) {
      for (const beat of [30.44, 90.23]) {
        if ((bar === 0 && beat < 50) || (chamber && beat < 50)) continue
        snare(drums, start + beat, 0.345 * ii * (chorus ? 1.09 : 1), chamber || bar === 0)
      }
      if ([2, 4, 6, 10, 11].includes(bar)) snare(drums, start + 75.7, 0.117, true)
      for (let j = 0; j < 8; j++) {
        if ((chamber && j % 2 === 0) || (bar === 0 && j < 3)) continue
        const accented = j % 2 === 1
        const f = start + j * 15 + (accented ? 0.67 : 0) - 0.5
        hat(
          drums,
          f,
          (accented ? 0.147 : 0.087) * ii,
          accented && [3, 7].includes(j),
          j % 3 === 1 ? -0.22 : 0.26,
        )
        if (accented && j !== 7 && bar >= 2 && !chamber) hat(drums, f + 7.5 + swing, 0.059, false, -0.13)
      }
    } else {
      for (const beat of bar === 9 ? [0, 15] : [0, 30, 61, 104.5])
        hat(drums, start + beat, 0.079, true, -0.16)
    }
  }
  const lines = [
    ...refrain,
    [239, 70, 37, 0.84],
    [277, 72, 18, 0.79],
    [301, 75, 38, 0.96],
    [347, 70, 13, 0.64],
    [463, 60, 14, 0.79],
    [480, 65, 17, 0.83],
    [496, 68, 15, 0.78],
    [512, 72, 17, 0.72],
    [528, 75, 29, 0.89],
    [568, 72, 22, 0.75],
    [607, 68, 32, 0.89],
    [651, 65, 28, 0.76],
    [720, 68, 27, 0.83],
    [741, 72, 21, 0.78],
    [758, 75, 25, 0.73],
    [782, 77, 34, 0.85],
    [824, 75, 22, 0.85],
    [862, 70, 26, 0.76],
    [900, 67, 34, 0.86],
    [958, 65, 26, 0.88],
    [982, 68, 25, 0.74],
    [1004, 72, 29, 0.76],
    [1040, 70, 20, 0.61],
    ...refrain.map(([start, pitch, d, level]) => [start + 1170, pitch, d, level]),
    [1390, 70, 23, 0.82],
    [1415, 67, 24, 0.75],
    [1440, 68, 111, 0.96],
  ]
  for (const [i, [start, n, d, amp]] of lines.entries()) {
    if (chamber) {
      note(melody, start, n - 12, d * 1.42, 0.197 * amp, ((i % 3) - 1) * 0.18, 'reed')
      note(melody, start + 0.45, n, d * 1.18, 0.079 * amp, -0.2, 'felt')
    } else {
      note(melody, start, n, d + 0.7, 0.205 * amp, ((i % 3) - 1) * 0.11, 'felt')
      note(melody, start + 0.09, n - 12, d + 1, 0.134 * amp, 0.14, 'reed')
      if (start >= 1170) note(melody, start + 0.42, n + 7, d, 0.063 * amp, -0.27, 'pluck')
    }
  }
  for (const [attack, amt] of drumlist) {
    for (let i = attack; i < min(total, attack + sr * 0.225); i++) {
      const factor = 0.36 * amt * exp(-(i - attack) / 2998)
      for (let c = 0; c < 2; c++) {
        bass[c][i] *= 1 - factor
        keys[c][i] *= 1 - factor * 0.56
        pad[c][i] *= 1 - factor * 0.63
      }
    }
  }
  for (const c of [0, 1]) {
    for (let i = 1; i < total; i++) {
      const t = melody[c]
      // Alternating side reflections below the direct notes.
      for (const [lag, gain] of [
        [c ? 3011 : 2033, 0.1],
        [c ? 6642 : 5052, 0.083],
        [c ? 11322 : 18192, 0.129],
      ]) {
        if (i > lag) t[i] += (t[i - lag] + t[i - lag - 1]) * (gain * 0.5)
      }
      if (i > 5173) keys[c][i] += keys[c][i - 5172] * 0.115
      if (i > 2332) pad[c][i] += pad[c][i - 2331] * 0.157
    }
  }
  const out = bus()
  for (let i = 0; i < total; i++) {
    // The last held chord and room decay uninterrupted under the logo.
    const fade = between((total - i) / sr / 0.51, 0, 1)
    for (let c = 0; c < 2; c++)
      out[c][i] = fade * (drums[c][i] + bass[c][i] + keys[c][i] + pad[c][i] + melody[c][i])
  }
  return out
}

function interleave(music, fx, gain = 1) {
  const data = new Float32Array(total * 2)
  for (let i = 0; i < total; i++) {
    const duck =
      i < rate(T.open - 7) || i > rate(T.open + 5) ? 1 : 0.78 + (0.22 * abs(i - rate(T.open))) / (7 * spf)
    for (let c = 0; c < 2; c++) {
      const x = gain * ((music?.[c][i] || 0) * duck + (fx?.[c][i] || 0)),
        v = abs(x)
      // A soft knee only on the short, separate percussion peaks.
      data[i * 2 + c] = v < 0.605 ? x : Math.sign(x) * (0.605 + 0.199 * tanh((v - 0.605) / 0.199))
    }
  }
  return Buffer.from(data.buffer)
}
function wav(path, data, scale = 1) {
  const buf = Buffer.alloc(44 + data.length / 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(buf.length - 8, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(2, 22)
  buf.writeUInt32LE(sr, 24)
  buf.writeUInt32LE(sr * 4, 28)
  buf.writeUInt16LE(4, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(buf.length - 44, 40)
  const floats = new Float32Array(data.buffer, data.byteOffset, data.length / 4),
    rnd = generator(12714)
  for (let i = 0; i < floats.length; i++) {
    const x = round(floats[i] * 32767 * scale + 0.5 * (rnd() - rnd()))
    buf.writeInt16LE(between(x, -32768, 32767), 44 + 2 * i)
  }
  writeFileSync(path, buf)
}
function measure(data) {
  // FFmpeg writes ebur128 statistics to stderr; a small JSON report is enough.
  const { stderr, status } = execMeasure(data)
  if (status !== 0) throw Error('FFmpeg could not inspect the score.')
  const found = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/)
  if (!found) throw Error('Loudness statistics missing.')
  const report = JSON.parse(found[0])
  return { i: Number(report.input_i), peak: Number(report.input_tp), range: Number(report.input_lra) }
}
function execMeasure(data) {
  return spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-nostats',
      '-f',
      'f32le',
      '-ar',
      String(sr),
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-af',
      'loudnorm=I=-14.6:LRA=8:TP=-1.65:print_format=json',
      '-f',
      'null',
      '-',
    ],
    { input: data, encoding: 'utf8' },
  )
}
export function score({ chamber = false, audition = false } = {}) {
  mkdirSync(work, { recursive: true })
  const music = compose(chamber),
    fx = mechanisms()
  let gain = 1,
    mix = interleave(music, fx)
  let info = measure(mix)
  for (let i = 0; i < 2 && abs(info.i + 14.6) > 0.18; i++) {
    gain *= 10 ** ((-14.6 - info.i) / 20)
    mix = interleave(music, fx, gain)
    info = measure(mix)
  }
  console.log(chamber ? 'Reed' : 'Carriage', info, 'gain', gain.toFixed(3))
  const path = chamber ? join(work, 'reed.wav') : sound
  wav(path, mix)
  if (audition) {
    if (!chamber) {
      wav(join(work, 'music.wav'), interleave(music, null, gain))
      wav(join(work, 'contacts.wav'), interleave(null, fx, gain))
    }
    for (const [name, from, d] of [
      ['pickup', 0, 6],
      ['cut', 5.5, 4.5],
      ['return', 18, 9],
      ['whole', 0, 27],
    ]) {
      const file = join(work, (chamber ? 'reed' : 'carriage') + '-' + name + '.wav')
      execFileSync('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-ss',
        String(from),
        '-t',
        String(d),
        '-i',
        path,
        '-ac',
        '1',
        '-af',
        'highpass=f=135,lowpass=f=6700',
        '-ar',
        '16000',
        file,
      ])
    }
  }
  return path
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  score({ audition: true })
  if (!process.argv.includes('--one')) score({ chamber: true, audition: true })
}
