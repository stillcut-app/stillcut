import { makeVisit, visit } from './source.mjs'
import { T, script } from './timing.mjs'
import {
  surface,
  step,
  settle,
  arrive,
  mix,
  logMix,
  middle,
  rect,
  center,
  clip,
  fill,
  paint,
  ink,
  pointer,
  press,
  arc,
} from './stage.mjs'
import {
  W,
  H,
  scene,
  paper,
  blue,
  dark,
  lerp,
  flight,
  pad,
  scale,
  dest,
  registered,
  at,
  point,
  upright,
  moved,
  card,
  photography,
  paintCrop,
} from './camera.mjs'

const before = T.clips + 3
const after = T.trim + 2
const station = (g, i, y, f, weight = 530) => {
  const [a, b, text] = script[i]
  if (f < a || f >= b) return
  const enter = settle(f, a, 3.8)
  const release = step(f, b - 9, b, 1.8)
  // The range opens from the middle. The focus line comes into registration
  // on the same axis as the lens. The other reads share a vertical track.
  const focus = i === 2
  const width = i === 1 ? 950 * step(f, a, a + 14, 1.52) * (1 - release) : 1680
  const shift = i === 1 || focus ? 0 : 75 * (1 - enter) - 88 * release
  const size = focus ? 84 * (0.93 + 0.07 * enter) : 84
  if (width > 0)
    clip(g, middle(960, y, width, 98), 0, () => {
      ink(text, size, weight, -0.041).at(g, 960, y + shift, dark)
    })
}
function aim(g, x, y, pressure) {
  // The actual focus mode uses a crosshair, distinct from the pointer
  // already baked into the Offtrail recording.
  g.save()
  g.translate(x, y)
  g.scale(1 - 0.15 * pressure, 1 - 0.15 * pressure)
  g.beginPath()
  g.arc(0, 0, 17, 0, 2 * Math.PI)
  for (const [x, y] of [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ]) {
    g.moveTo(x * 8, y * 8)
    g.lineTo(x * 29, y * 29)
  }
  g.lineCap = 'round'
  g.lineWidth = 7
  g.strokeStyle = '#fff'
  g.stroke()
  g.lineWidth = 3.5
  g.strokeStyle = '#11161e'
  g.stroke()
  g.restore()
}
const cast = (g, a, b, t, offset = 0, size = 1.45, touch = 0) =>
  pointer(g, ...arc(a, b, t, offset), size, touch)
const slot = (p, i) => p.boxes[i]
function recorder(g, f, p, visitAt) {
  const launch = f < T.mode ? p.still : p.record,
    b = launch.boxes
  const n = step(f, 36, 67, 2.1),
    expand = step(f, 75, 111, 2.1)
  const edge = step(f, 37, 61)
  const large = 3.42 + 0.46 * settle(f, -7, 15)
  const first = rect(
    960 - (launch.w * large) / 2,
    209 + 38 * settle(f, -6, 16),
    launch.w * large,
    launch.h * large,
  )
  const full = registered(launch, 960, 611, 744 / launch.h)
  const lower = upright(launch, b.primary.y - 153, launch.h - b.primary.y + 153)
  const target = registered(lower, 960, 604, 2.89)
  const from = lerp(launch, lower, expand)
  const to = flight(flight(first, full, n), target, expand)
  const r = mix(mix(59, 25, n), 43, expand)
  paintCrop(g, launch, from, to, r)
  const mode = point(from, to, b.mode)
  const primary = dest(from, to, b.primary)
  const pressed = press(f, T.record)
  // Crisp tactile movement on the actual photographed control.
  if (pressed > 0.01 && f < T.record + 2) {
    fill(g, pad(primary, 5), '#fff', 32)
    launch.draw(g, scale(primary, 1 - 0.025 * pressed), b.primary)
  }
  if (f < T.record + 3) {
    const fromPos = arc([-70, 817], [mode[0] + 35, mode[1] + 13], step(f, -9, T.mode - 2, 1.9), -89)
    const targetPos = [primary.x + primary.w * 0.59, primary.y + primary.h * 0.56]
    const floating = arc(fromPos, [1431, 693], step(f, 35, 63, 1.8), -51)
    cast(
      g,
      floating,
      targetPos,
      step(f, 65, 122, 1.72),
      -56,
      mix(1.95, 1.55, edge),
      Math.max(press(f, T.mode), pressed),
    )
  }
  station(g, 0, 129, f)
  if (f >= T.record + 3) {
    const q = step(f, T.record + 3, 156, 2)
    const open = lerp(primary, pad(scene, 3), q)
    const image = visitAt(f - T.visit + visit.click)
    clip(g, open, 32 * (1 - q), () => paint(g, image, scene))
  }
}

function workspacePose(p, f) {
  const b = p.boxes,
    k = 1.085 + 0.035 * arrive(f, 273, 20)
  const full = at(p, b.canvas, 960, 540, 1920 / b.canvas.w)
  const wide = registered(p, 960, 540, k)
  // The crop lands just to the left of the editorial controls. The right
  // edge of the photographed app travels with the camera.
  const detail = rect(1710 - p.w * 3.48, 258, p.w * 3.48, p.h * 3.48)
  return flight(flight(full, wide, step(f, T.reveal, 298, 1.87)), detail, step(f, 300, 341, 1.82))
}

function workspace(g, f, p, visitAt) {
  const editor = p.editor
  const frame = workspacePose(editor, f)
  paintCrop(g, editor, editor, frame, 24)
  const to = dest(editor, frame, editor.boxes.canvas)
  const image = visitAt(Math.min(270, f - T.visit + visit.click))
  clip(g, to, Math.min(11, (7 * frame.w) / editor.w), () => paint(g, image, to))
  if (f > 280) {
    const [x, y] = point(editor, frame, editor.boxes.clips)
    cast(g, [1794, 1160], [x + 10, y + 11], step(f, 280, T.clips - 3, 1.78), -202, 1.56, press(f, T.clips))
  }
}

function rangeView(photo, f) {
  const b = photo.boxes
  const top = b.rail.y - 20
  const from = upright(photo, top, b.start.y + b.start.h + 12 - top)
  const travel = settle(f, before - 3, 7.2)
  const k = Math.min(1590 / from.w, 2.27 + 0.33 * travel + 0.055 * settle(f, 402, 26))
  const to = registered(from, 960, 519 + 41 * (1 - travel), k)
  return { from, to, rail: dest(from, to, b.rail), k }
}

function cutRange(g, f, p) {
  const left = step(f, T.cutLeft, T.cutLeft + 16, 1.7)
  const right = step(f, T.cutRight, T.cutRight + 16, 1.7)
  const chosen = left === 1 ? (right === 1 ? p.cut : p.from) : p.clip
  const { from, to, rail, k } = rangeView(chosen, f)
  const target = (name, grip) => dest(from, to, p[name].boxes[grip])
  const a = lerp(target('clip', 'left'), target('cut', 'left'), left)
  const b = lerp(target('clip', 'right'), target('cut', 'right'), right)
  paintCrop(g, chosen, from, to, 33)
  // Move the original pixels from each handle along the measured rail.
  // Duration fields come from each actual range endpoint.
  if ((left > 0 && left < 1) || (right > 0 && right < 1)) {
    const row = rect(rail.x - 16 * k, rail.y, rail.w + 32 * k, rail.h)
    const travel = left < 1 ? a : b
    const erase =
      left < 1
        ? rect(row.x - 1, row.y - 1, a.x + a.w - row.x + 1, row.h + 2)
        : rect(b.x, row.y - 1, row.x + row.w - b.x + 1, row.h + 2)
    clip(g, erase, 0, () => p.cut.draw(g, to, from))
    chosen.draw(g, travel, chosen.boxes[left < 1 ? 'left' : 'right'])
  }
  const action = chosen.boxes.trim
  const btn = registered(action, 960, 857, 2.86)
  paintCrop(g, chosen, action, scale(btn, 1 - 0.065 * press(f, T.trim)), 19)
  const al = center(a),
    br = center(b)
  const [x, y] = point(p.editor, workspacePose(p.editor, before), p.editor.boxes.clips)
  const first = arc([x + 10, y + 11], al, step(f, before - 1, T.cutLeft - 2, 1.82), -34)
  const second = arc(first, br, step(f, T.cutLeft + 17, T.cutRight - 2, 1.8), -92)
  const hold = (f >= T.cutLeft && f <= T.cutLeft + 16) || (f >= T.cutRight && f <= T.cutRight + 16)
  cast(
    g,
    second,
    [1004, 878],
    step(f, T.cutRight + 17, T.trim - 2, 1.9),
    6,
    1.53,
    hold ? 1 : press(f, T.trim),
  )
  station(g, 1, 153, f)
}

function laneView(p, f) {
  const a = slot(p, 'track')
  const crop = upright(p, slot(p, 'ticks').y - 3, p.h - slot(p, 'ticks').y + 3)
  const closed = registered(crop, 960, 583, 1610 / crop.w)
  const buttonSize = 4.09 + 0.13 * settle(f, 584, 19)
  const focus = rect(239, 533 - crop.h * buttonSize * 0.5, crop.w * buttonSize, crop.h * buttonSize)
  const labelled = rect(38, 579 - crop.h * 2.45 * 0.5, crop.w * 2.45, crop.h * 2.45)
  const enter = step(f, 560, 606, 1.94),
    adjust = step(f, T.add - 1, 649, 1.8)
  const to = flight(flight(closed, focus, enter), labelled, adjust)
  // Keep the lane's left edge registered, independent of lens magnification.
  to.x = mix(mix(closed.x, focus.x, enter), labelled.x, adjust)
  to.y = mix(mix(center(closed)[1], center(focus)[1], enter), center(labelled)[1], adjust) - to.h / 2
  return { crop, to, track: dest(crop, to, a) }
}

function trimStudy(g, f, p, tiles, visitAt) {
  const { rail, from, to } = rangeView(p.cut, f)
  const handles = (slot(p.cut, 'left').w * to.w) / from.w
  const peel = step(f, after, after + 20, 1.72)
  const out = step(f, T.release - 3, T.release + 27, 1.92)
  const inLane = step(f, 540, 565, 1.78)
  const paired = step(f, 501, 519, 1.8) * (1 - step(f, 541, 556, 1.8))
  const motion = step(f, 481, 528, 1.6)
  const lane = laneView(p.lane, f)
  const final = lane.track
  const tileW = mix(mix(rail.w / 8, 389, out), final.w / 4, inLane)
  const y = mix(mix(center(rail)[1], 588, motion), center(final)[1], inLane)
  const thumbH = mix(mix(rail.h, (tileW * 9) / 16, peel), final.h, inLane)
  const tileH = mix(thumbH, 481, paired)
  const thick = mix(handles, 47, out) * (1 - inLane)
  const band = middle(960, y, tileW * 4 + 2 * thick, tileH + (14 + 10 * paired) * (1 - inLane))
  if (peel < 1) {
    const mask = lerp(to, pad(rail, handles), peel)
    clip(g, mask, 26, () => paintCrop(g, p.cut, from, to, 33))
    const action = slot(p.cut, 'trim')
    const btn = registered(action, 960, 857 + 306 * peel, 2.86)
    paintCrop(g, p.cut, action, scale(btn, 1 - 0.065 * press(f, T.trim)), 19)
  }
  const strip = middle(960, y, tileW * 4, tileH)
  if (inLane > 0) {
    const mask = lerp(strip, lane.to, inLane)
    clip(g, mask, 21, () => paintCrop(g, p.lane, lane.crop, lane.to, 21))
  }
  if (inLane < 1) {
    const radius = Math.min(23, thick * 0.48)
    if (paired > 0.06) card(g, band, radius, () => {}, { bg: blue, stroke: false })
    else fill(g, band, blue, radius)
    for (let i = 0; i < 8; i++) {
      const kept = i >= 2 && i < 6
      const dir = i < 4 ? -1 : 1
      const start = T.release + (i === 0 || i === 7 ? 4 : 0)
      const eject = kept ? 0 : step(f, start, start + 31, 1.67)
      const x = 960 + tileW * (i - 3.5) + dir * (kept ? 0 : thick + 9 + eject * 431)
      const drop = kept ? 0 : eject ** 1.5 * (i === 0 || i === 7 ? 367 : 508)
      const shifted = step(f, after + Math.abs(i - 3.5) * 1.6, after + 17 + Math.abs(i - 3.5) * 1.6, 1.64)
      const w = tileW - (kept ? 0 : 7)
      const r = middle(x, y + drop, w, thumbH)
      const open = middle(...center(r), r.w + 0.5, r.h * shifted)
      const frame = middle(...center(r), w + 1, ((w + 1) * 9) / 16)
      if (open.h < 1 || r.x > W || r.x + r.w < 0) continue
      g.save()
      if (!kept) {
        g.translate(...center(r))
        g.rotate(dir * 0.18 * eject)
        g.translate(-x, -y - drop)
      }
      clip(g, open, kept ? 0 : 14, () => paint(g, tiles[i], frame))
      g.restore()
    }
    // Inside the four selected cells, reveal the two matching sides of the
    // same click. The material moves at the real visit's cadence throughout.
    if (paired > 0) {
      for (const sign of [-1, 1]) {
        const x = 960 + tileW * sign
        const opening = middle(x, y, 2 * tileW - 2, paired * tileH)
        const live = visitAt(sign < 0 ? visit.click - 48 + f - 501 : 258 + f - 501)
        const width = sign < 0 ? tileW * 3.13 : tileW * 2.27
        const shot = middle(
          x + (sign > 0 ? -tileW * 0.08 : 0),
          sign < 0 ? y - 13 : y,
          width,
          (width * 9) / 16,
        )
        clip(g, opening, 8 * paired, () => paint(g, live, shot))
      }
    }
    if (thick > 2) {
      for (const sign of [-1, 1]) {
        const x = 960 + (tileW * 2 + thick / 2) * sign
        fill(g, middle(x, y, thick * 0.17, band.h * 0.39), '#fff', 4)
      }
    }
  }
  station(g, 1, 153, f)
}

function track(g, f, p) {
  // The actual focus-time timeline keeps the playhead at the start of the
  // selection. That leaves the 1.75× label unobscured.
  const shot = f < T.add ? p.lane : p.focus
  const { crop, to } = laneView(p.lane, f)
  const source =
    f < T.add ? crop : moved(crop, p.focus.boxes.timeline.x, Math.floor(p.focus.boxes.timeline.y))
  const b = slot(p.lane, 'add')
  const q = point(crop, to, b)
  paintCrop(g, shot, source, to, 34)
  // The amber interval is the same one applied in the exported movie.
  if (f >= T.add) {
    const interval = dest(crop, to, slot(p.zoom, 'zoom'))
    const open = settle(f, T.add, 3.8)
    if (open < 0.998) {
      fill(g, pad(interval, 3), '#fff', 17)
      const area = rect(interval.x, interval.y, interval.w * open, interval.h)
      if (area.w > 1) clip(g, area, 16, () => shot.draw(g, to, source))
    }
  }
  if (f < T.add + 25) {
    const from = arc([920, 1180], [q[0] + 34, q[1] + 17], step(f, 576, T.add - 3, 1.85), -124)
    cast(g, from, [-80, 746], step(f, T.add + 4, T.add + 25), -58, 1.77, press(f, T.add))
  }
  station(g, 2, 155, f)
}

function lens(g, f, visitAt) {
  const q = step(f, T.focus, T.focus + 22, 1.7)
  const image = scene
  const scaleK = 1 + 0.75 * q
  const n = settle(f, 680, 16.3)
  const k = (1260 + 52 * n) / image.w
  const to = registered(image, 960, 619, k)
  const pivot = [960, 619 + to.h * (visit.button[1] / 1080 - 0.5)]
  const motion = moved(scale(to, scaleK), 0, -q * 1.75 * (pivot[1] - 619))
  // Use the source at the editor's two actual times. The editor switches
  // from 0.40 to 1.10 seconds when focus is accepted. Keep the synthetic
  // pointer travelling naturally between them as the crop tightens.
  const sample = visit.cut[0] + 24 + 42 * step(f, T.focus, T.focus + 28, 1.38)
  card(g, to, 22, () => paint(g, visitAt(sample), motion))
  if (f < T.focus + 3) {
    const hover = arc([1690, 913], pivot, step(f, 679, 742, 1.78), 81)
    aim(g, ...hover, press(f, T.focus))
  }
  station(g, 2, 155, f)
}

function choices(g, f, p, visitAt) {
  const switchName = f < T.clay ? '' : f < T.plain ? 'clay' : f < T.mist ? '' : 'mist'
  const panel = p['looks-' + switchName] || p.looks
  const image = switchName ? p[switchName] : null
  const part = image || scene
  const q = settle(f, 793, 8)
  const leave = step(f, 910, 934, 1.8)
  const stage = p.styled
  const overall = registered(stage, 960, 588, 1.045)
  const actualImage = dest(stage, overall, stage.boxes.canvas)
  const actualGallery = dest(stage, overall, stage.boxes.gallery)
  const to = flight(registered(part, 790 - 93 * q, 539, 1152 / part.w), actualImage, leave)
  const choice = flight(registered(panel, 1654 - 100 * q, 539, 417 / panel.w), actualGallery, leave)
  if (leave > 0) {
    const open = lerp(middle(960, 540, 1521, 605), overall, leave)
    if (leave < 0.999)
      clip(g, open, 25, () => {
        paintCrop(g, stage, stage, overall, 25)
        fill(g, pad(actualImage, 1), '#f8f9fa')
        fill(g, pad(actualGallery, 1), '#fff')
      })
    else paintCrop(g, stage, stage, overall, 25)
  }
  const click = Math.max(press(f, T.clay), press(f, T.plain), press(f, T.mist))
  const stageRect = scale(to, 1 - 0.012 * click)
  if (image) paintCrop(g, image, part, stageRect, mix(22, 5, leave))
  else card(g, stageRect, 22, () => paint(g, visitAt(visit.cut[0]), stageRect))
  card(g, pad(choice, 18 * (1 - leave)), 23 * (1 - leave), () => panel.draw(g, choice), {
    shadow: leave < 0.94,
    stroke: false,
  })
  const focus = name => point(panel, choice, panel.boxes[name])
  let mouse = arc([1608, 1005], focus('clay'), step(f, 795, T.clay - 2), -38)
  const plain = panel.boxes.plain || moved(panel.boxes.mist, 0, panel.boxes.mist.y - panel.boxes.slate.y)
  mouse = arc(mouse, point(panel, choice, plain), step(f, T.clay + 4, T.plain - 2, 1.64), -38)
  mouse = arc(mouse, focus('mist'), step(f, T.plain + 6, T.mist - 2, 1.7), 25)
  cast(g, mouse, [1452, 273], leave, -18, 1.32, click)
}

function exportView(p, f) {
  const editor = p.styled
  const wide = registered(editor, 960, 588, 1.045)
  const to = rect(1657 - editor.w * 3.33, 301, editor.w * 3.33, editor.h * 3.33)
  return flight(wide, to, step(f, 934, 969, 1.85))
}
function previewWindow(p, f) {
  const align = settle(f, T.share - 2, 7)
  const w = mix(775, 919, align)
  return registered(p.viewer.boxes.media, 960, mix(455, 508, align), w / p.viewer.boxes.media.w)
}
function sharing(g, f, p, frame) {
  const shot = f < T.menu ? p.styled : p.export
  const to = exportView(p, f)
  const shown = point(shot, to, shot.boxes.options)
  const target = point(shot, to, p.export.boxes.link)
  if (f < T.share + 2) {
    paintCrop(g, shot, shot, to, 26)
    const where = arc([1452, 273], [shown[0] + 3, shown[1] + 4], step(f, 937, T.menu - 3, 1.87), 42)
    cast(
      g,
      where,
      [target[0] + 75, target[1] + 15],
      step(f, T.menu + 3, T.share - 2, 1.73),
      -50,
      1.67,
      Math.max(press(f, T.menu), press(f, T.share)),
    )
  } else {
    const b = p.upload
    const q = settle(f, T.share + 1, 7)
    const preview = previewWindow(p, f)
    card(g, preview, 23, () => paint(g, frame, preview))
    const to = registered(b, 960, 891 + 48 * (1 - q), 3.17 + 0.23 * q)
    const body = scale(to, 1 - 0.045 * press(f, T.upload))
    paintCrop(g, b, b, body, 31)
    cast(
      g,
      [target[0] + 75, target[1] + 15],
      [1113, 919],
      step(f, T.share + 2, T.upload - 3, 1.74),
      -130,
      1.68,
      press(f, T.upload),
    )
  }
  station(g, 3, 155, f)
}

function linked(g, f, p, frame) {
  const image = p.link
  const q = step(f, T.upload + 2, T.upload + 27, 1.66)
  const open = step(f, T.open + 4, T.playback, 1.93)
  const large = registered(image, 960, mix(885, 550, q), 1480 / image.w)
  const r = scale(large, 0.72 + 0.28 * q)
  if (q < 1) {
    // The two edges of the movie fold into the new URL. The live preview
    // stays at its original aspect all the way into the receiving slot.
    const to = flight(previewWindow(p, f), middle(960, 550, 431, 258), q)
    const opening = middle(...center(to), to.w, to.h * (1 - q * q))
    if (opening.h > 1) card(g, opening, 22, () => paint(g, frame, to))
  }
  // The upload already copied the URL. Open the photographed preview action
  // beside the field, using its measured neighbors as the registration marks.
  const edge = image.boxes.field.x + image.boxes.field.w
  const gap = rect(edge, 0, image.boxes.copy.x - edge, image.h)
  const start = dest(image, r, gap)
  const [x, y] = center(start)
  if (open < 1) {
    paintCrop(g, image, image, r, 43)
    if (f < T.open + 5)
      cast(
        g,
        [1113, 919],
        [x + 10, y + 13],
        step(f, T.upload + 7, T.open - 2, 1.6),
        -53,
        1.7,
        press(f, T.open),
      )
  }
  station(g, 3, 155, f)
  return open > 0 ? lerp(middle(x, y, 0, 0), pad(scene, 4), open) : null
}
function receiver(p, f) {
  const media = p.viewer.boxes.media
  const big = at(p.viewer, media, 960, 540, W / media.w)
  const small = registered(p.viewer, 960, 540, 1.076 + 0.037 * arrive(f, 1444, 21))
  return flight(big, small, step(f, T.viewer, 1451, 1.76))
}
function playerFrame(g, p, view, frame, controls) {
  // Keep the clean delivered image visible under the viewer controls. CDP's
  // captured video layer can include a transient spinner during a last seek.
  const screen = dest(p.viewer, view, p.viewer.boxes.media)
  const top = upright(screen, screen.y, screen.h * (1 - 0.23 * controls))
  clip(g, screen, 16, () => clip(g, top, 0, () => paint(g, frame, screen)))
}
function playback(g, f, p, frame) {
  // The chosen look adds real macOS-style window chrome. Keep the published
  // 1804 × 1080 aspect intact and let the extra wallpaper return on pullback.
  const big = registered(p.viewer.boxes.media, 960, 540, W / p.viewer.boxes.media.w)
  if (f < T.playback) {
    const open = linked(g, f, p, frame)
    if (open) clip(g, open, 28 * (1 - step(f, 1142, T.playback)), () => paint(g, frame, big))
  } else if (f < T.viewer) {
    paint(g, frame, big)
  } else {
    const view = receiver(p, f)
    paintCrop(g, p.viewer, p.viewer, view, 24)
    const controls = step(f, T.viewer + 6, T.viewer + 26, 1.74)
    playerFrame(g, p, view, frame, controls)
  }
}
function signature(g, f, p, mark, margin, frame) {
  const word = ink('Stillcut', 124, 630, -0.054)
  const lock = rect(0, 0, 133 + 26 + word.w, 133)
  const end = middle(960 - lock.w / 2 + 66.5 * (1 - margin), 540, 133, 133)
  const view = receiver(p, T.signature)
  const symbol = dest(p.viewer, view, p.viewer.boxes.symbol)
  const emerge = step(f, T.signature, T.rest, 1.63)
  const spread = step(f, T.signature + 16, T.rest, 1.74)
  const anchor = arc(center(symbol), center(end), emerge, -68)
  const side = logMix(symbol.w, 133, emerge)
  const logo = middle(...anchor, side, side)
  if (emerge < 1) {
    const crop = step(f, T.signature, T.signature + 30, 1.6)
    const cut = lerp(view, symbol, crop)
    const shift = [anchor[0] - center(symbol)[0], anchor[1] - center(symbol)[1]]
    const area = moved(cut, ...shift)
    if (area.w > symbol.w + 1) {
      clip(g, area, 22, () => {
        p.viewer.draw(g, moved(view, ...shift))
        playerFrame(g, p, moved(view, ...shift), frame, 1)
        fill(g, pad(moved(symbol, ...shift), 1), '#fff')
      })
    }
  }
  paint(g, mark, logo)
  if (spread > 0) {
    const left = logo.x + logo.w + 26
    const cy = logo.y + logo.h * 0.5
    clip(g, rect(left - 1, cy - 90, word.w * spread + 4, 180), 0, () =>
      word.at(g, left + word.w / 2 - 61 * (1 - spread), cy, dark),
    )
  }
}

function platesFor(f) {
  if (f < T.reveal) return ['record', 'still']
  if (f < before) return ['editor']
  if (f < after) return ['clip', 'from', 'cut']
  if (f < T.lane) return ['cut', 'lane']
  if (f < 680) return ['lane', 'focus']
  if (f < 797) return []
  if (f < 934) return ['looks', 'looks-clay', 'looks-mist', 'clay', 'mist', 'styled']
  if (f < T.upload + 2) return ['styled', 'export', 'upload']
  if (f < T.playback) return ['link']
  if (f < T.viewer) return []
  return ['viewer']
}

// Apply a short shutter to large camera moves only. Do not mix across edits
// or resample the recipient's clip; every published frame plays once.
const exposure = [
  [39, 63],
  [77, 109],
  [131, 153],
  [261, 295],
  [303, 338],
  [403, 426],
  [471, 485],
  [500, 521],
  [540, 563],
  [571, 601],
  [626, 642],
  [746, 764],
  [916, 932],
  [938, 966],
  [1074, 1095],
  [1146, 1166],
  [1413, 1448],
  [1499, 1547],
]
export async function makeFilm({ width = W, shutter = false } = {}) {
  const k = width / W
  const [canvas, result] = surface(width, (width * 9) / 16)
  const [sample, g] = surface(width, (width * 9) / 16)
  const { p, mark, margin, get, shot } = await photography()
  let visitAt = null
  const tiles = []
  function ensureTiles() {
    if (tiles.length) return
    for (const f of [22, 85, 152, 207, 265, 321, 384, 445]) {
      const [tile, c] = surface(640, 360)
      c.drawImage(visitAt(f), 0, 0, 640, 360)
      tiles.push(tile)
    }
  }
  function base(f, frame) {
    g.setTransform(k, 0, 0, k, 0, 0)
    fill(g, scene, paper)
    if (f < 156) recorder(g, f, p, visitAt)
    else if (f < T.reveal) paint(g, visitAt(f - T.visit + visit.click), scene)
    else if (f < before) workspace(g, f, p, visitAt)
    else if (f < after) cutRange(g, f, p)
    else if (f < T.lane) trimStudy(g, f, p, tiles, visitAt)
    else if (f < 680) track(g, f, p)
    else if (f < 797) lens(g, f, visitAt)
    else if (f < 934) choices(g, f, p, visitAt)
    else if (f < T.upload + 2) sharing(g, f, p, frame)
    else if (f < T.signature) playback(g, f, p, frame)
    else signature(g, f, p, mark, margin, frame)
  }
  async function draw(f) {
    await get(platesFor(f))
    if (
      ((f >= T.record + 3 && f < before) || (f >= after && f < T.lane) || (f >= 680 && f < 934)) &&
      !visitAt
    )
      visitAt = await makeVisit()
    if (f >= after && f < T.lane) ensureTiles()
    if (f >= 934 && visitAt) visitAt = null
    const frame =
      f >= T.share + 2 && f <= T.upload + 27
        ? await shot(143 + f - T.share - 2)
        : f >= T.open + 4 && f <= T.signature + 30
          ? await shot(Math.max(0, Math.min(239, f - T.playback)))
          : null
    if (shutter && exposure.some(([a, b]) => f >= a && f <= b)) {
      result.clearRect(0, 0, canvas.width, canvas.height)
      result.globalCompositeOperation = 'lighter'
      for (const [delta, light] of [
        [-0.27, 0.25],
        [0, 0.5],
        [0.27, 0.25],
      ]) {
        base(f + delta, frame)
        result.globalAlpha = light
        result.drawImage(sample, 0, 0)
      }
      result.globalAlpha = 1
      result.globalCompositeOperation = 'source-over'
    } else {
      base(f, frame)
      result.drawImage(sample, 0, 0)
    }
    return canvas
  }
  return { canvas, draw }
}
