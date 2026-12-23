import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Blend,
  Check,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Circle,
  Copy,
  Focus,
  Grid2X2,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Mountain,
  Images,
  PaintBucket,
  Upload,
  Maximize2,
  Move3d,
  MousePointer2,
  MousePointerClick,
  Paintbrush,
  Pencil,
  Pointer,
  Ratio,
  RectangleHorizontal,
  RefreshCcw,
  Shield,
  SlidersHorizontal,
  Square,
  SwatchBook,
  Trash2,
  Type,
  X,
  ZoomIn,
  CircleDot,
} from 'lucide-react'
import {
  duration,
  clipDuration,
  type Annotation,
  type Background,
  type Caption,
  type Clip,
  type Project,
  type PointerLayer,
  type Tool,
  type Zoom,
  type Media,
} from '../engine/model'
import {
  type Edit,
  type Section,
  type Selection,
  clamp,
  tidy,
  minSpan,
  spanLimits,
  trimLimits,
  updateIn,
  changeClip,
  changeZoom,
  changeStillLength,
  reorderClip,
} from './edit'
import { IconButton, Options, Select, Spinner, Toggle, useToast } from '../ui'
import { fmtTime, id, message } from '../platform'
import './looks.css'
import { newPointer, pointers, pointerAt, sourceSecond } from '../engine/pointer'
import './pointer.css'
import { featured, stockId, stockImage, useInstalled, needsDownload, fileSize, type Stock } from './stock'
import { Thumbnail } from './WallpaperTile'
import { BrowserPicker } from './BrowserPicker'

const Looks = lazy(() => import('./Looks'))
const Wallpapers = lazy(() => import('./Wallpapers'))

type Draw = Tool | 'select'
export type Ink = { tool: Draw; color: string; size: number; text: string }
const colors = ['#ff3e37', '#ff9d09', '#ffd21a', '#04c276', '#1685ff', '#9759f5', '#18181b', '#ffffff']
const shades = ['#11131e', '#ffffff', '#efefef', '#ceebff', '#c6b6ff', '#ffd1d6', '#ffc894', '#b0e1dc']
const gradients = [
  ['#60c4ff', '#3150f0'],
  ['#e3ceff', '#8363e7'],
  ['#ffe2a9', '#fa5a40'],
  ['#41c7b1', '#0a5970'],
  ['#6c68ee', '#1d1b40'],
  ['#fbe399', '#ed65ba'],
  ['#cdecc2', '#4e9cf4'],
  ['#f7f8fb', '#d5d9de'],
]
export const walls = [
  ['/glacier.svg', 'Glacier'],
  ['/iris.svg', 'Iris'],
  ['/valley.webp', 'Dolomites'],
  ['/ember.svg', 'Ember'],
  ['/tide.svg', 'Tide'],
  ['/summit.webp', 'Summit'],
]
export const tools: [Draw, string, typeof Pencil][] = [
  ['select', 'Select (V)', MousePointer2],
  ['pen', 'Pen (P)', Pencil],
  ['arrow', 'Arrow (A)', ArrowUpRight],
  ['box', 'Rectangle (R)', Square],
  ['ellipse', 'Ellipse (O)', Circle],
  ['highlighter', 'Highlighter (H)', Highlighter],
  ['text', 'Text', Type],
  ['pin', 'Number marker (N)', CircleDot],
  ['pixelate', 'Pixelate', Grid2X2],
  ['redact', 'Hide permanently on export', Shield],
]
export const toolSize = (t: Draw) => (t === 'text' ? 40 : t === 'pin' ? 24 : t === 'pixelate' ? 12 : 5)
export const sections: [Section, string, typeof Pencil][] = [
  ['background', 'Background', ImageIcon],
  ['style', 'Frame and shadow', Blend],
  ['transform', 'Transform', Move3d],
  ['layout', 'Layout and watermark', Ratio],
  ['draw', 'Annotate', Paintbrush],
  ['pointer', 'Cursor', MousePointerClick],
  ['selection', 'Selection', SlidersHorizontal],
]
function Group({
  title,
  children,
  folded = false,
  action,
}: {
  title: string
  children: ReactNode
  folded?: boolean
  action?: ReactNode
}) {
  const [closed, set] = useState(folded)
  const toggle = (
    <button className="ins-fold" onClick={() => set(!closed)} aria-expanded={!closed}>
      {title}
      {closed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
    </button>
  )
  return (
    <section className="ins-group">
      {action ? (
        <div className="looks-entry">
          {toggle}
          {action}
        </div>
      ) : (
        toggle
      )}
      {!closed && <div className="ins-stack">{children}</div>}
    </section>
  )
}
function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  change,
  preserveStart = false,
  unit = '',
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  unit?: string
  change: (v: number) => void
  preserveStart?: boolean
}) {
  const [typed, set] = useState<string>()
  // Clip edits remap timed effects. Use the same input document and bounds
  // until the gesture ends, including while a keyboard arrow is held down.
  const [gesture, hold] = useState<{ min: number; max: number; change: typeof change }>()
  const range = gesture ?? { min, max, change }
  function begin() {
    if (preserveStart && !gesture) hold({ min, max, change })
  }
  function finish() {
    if (preserveStart) hold(undefined)
  }
  const filled = clamp((value - range.min) / (range.max - range.min || 1), 0, 1)
  return (
    <div className="ins-slider" style={{ '--value': filled * 100 + '%' } as React.CSSProperties}>
      <span>{label}</span>
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={Number(value.toFixed(2)) + unit}
        onPointerDown={e => {
          if (!preserveStart || e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          begin()
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onKeyDown={e => {
          if (e.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) begin()
        }}
        onKeyUp={finish}
        onBlur={finish}
        onChange={e => range.change(Number(e.target.value))}
      />
      <label>
        <input
          type="number"
          step={step}
          min={min}
          max={max}
          aria-label={label + ' value'}
          value={typed ?? Number(value.toFixed(2))}
          onChange={e => set(e.target.value)}
          onFocus={e => e.target.select()}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              if (e.key === 'Enter') e.currentTarget.blur()
              else set(undefined)
            }
          }}
          onBlur={() => {
            if (typed !== undefined && typed.trim() && isFinite(+typed)) change(clamp(+typed, min, max))
            set(undefined)
          }}
        />
        {unit}
      </label>
    </div>
  )
}
function Color({ label, value, change }: { label: string; value: string; change: (s: string) => void }) {
  return (
    <label className="ins-color">
      <input
        type="color"
        aria-label={label}
        value={value.substring(0, 7)}
        onChange={e => change(e.target.value)}
      />
      <span>{label}</span>
      <code>{value.toUpperCase()}</code>
    </label>
  )
}
function Palette({
  value,
  change,
  pattern = colors,
}: {
  value: string
  change: (c: string) => void
  pattern?: string[]
}) {
  return (
    <div className="ins-colors">
      {pattern.map(c => (
        <button
          type="button"
          className={value === c ? 'active' : ''}
          key={c}
          title={c}
          aria-label={'Color ' + c}
          style={{ backgroundColor: c }}
          onClick={() => change(c)}
        />
      ))}
    </div>
  )
}
function Box({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ins-row">
      <span>{label}</span>
      {children}
    </div>
  )
}
function chooserImage(file: File): Promise<string> {
  return new Promise((ok, no) => {
    if (file.size > 32 * 1024 * 1024) return no(new Error('Choose an image up to 32 MB.'))
    const img = new Image(),
      url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const scale = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight))
      const c = document.createElement('canvas')
      try {
        for (const [factor, quality] of [
          [1, 0.91],
          [1, 0.79],
          [0.8, 0.74],
          [0.63, 0.65],
          [0.42, 0.58],
        ]) {
          c.width = Math.max(1, Math.round(img.naturalWidth * scale * factor))
          c.height = Math.max(1, Math.round(img.naturalHeight * scale * factor))
          c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
          const jpeg = c.toDataURL('image/jpeg', quality)
          if (jpeg.startsWith('data:image/jpeg;base64,') && jpeg.length <= 1400000) {
            ok(jpeg)
            return
          }
        }
        no(new Error('Choose a smaller background.'))
      } catch {
        no(new Error('This image could not be decoded.'))
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      no(new Error('Choose a readable PNG, JPG or WebP file.'))
    }
    img.src = url
  })
}
function Styling({ doc: p, edit }: { doc: Project; edit: Edit }) {
  const bg = p.background
  const available = useInstalled()
  const quick = featured(available || [])
  const selected = stockId(bg.image)
  const [loading, busy] = useState('')
  const request = useRef(0)
  const isWall =
    bg.type === 'image' &&
    (selected || walls.some(([src]) => src === bg.image) || bg.image?.startsWith('/wallpapers/'))
  const [gallery, browse] = useState<boolean | Stock>(false)
  const target = isWall ? 'wall' : bg.type
  const [active, setActive] = useState(target === 'none' ? 'wall' : target)
  const [looks, openLooks] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const toast = useToast()
  // A slow HEIC conversion must never overwrite a later choice or another project.
  useEffect(() => {
    busy('')
    return () => {
      request.current++
    }
  }, [bg, active, looks, gallery])
  const bgChange = (change: Partial<Background>, group?: string) => {
    const addPadding = !p.padding && bg.type === 'none' && change.type && change.type !== 'none'
    edit(
      {
        background: { ...bg, ...change },
        ...(addPadding ? { padding: 9, radius: p.radius || 18, shadow: p.shadow || 22 } : {}),
      },
      group,
    )
  }
  useEffect(() => {
    if (target !== 'none') setActive(target)
  }, [target])
  async function pickStock(item: Stock) {
    if (needsDownload(item)) return browse(item)
    const mine = ++request.current
    busy(item.id)
    try {
      const image = await stockImage(item)
      if (request.current === mine) bgChange({ type: 'image', image })
    } catch (e) {
      if (request.current === mine) toast(message(e), true)
    } finally {
      if (request.current === mine) busy('')
    }
  }
  function choose(action: string) {
    setActive(action as typeof active)
    if (action === 'color' || action === 'gradient') bgChange({ type: action })
    if (action === 'image') {
      if (!selected && bg.image?.startsWith('data:')) bgChange({ type: 'image' })
      else uploadRef.current?.click()
    }
  }
  if (looks)
    return (
      <Suspense
        fallback={
          <div className="looks-loading">
            <Spinner size={16} />
          </div>
        }
      >
        <Looks
          doc={p}
          edit={edit}
          walls={walls}
          close={() => {
            openLooks(false)
            requestAnimationFrame(() => {
              const pane = trigger.current?.closest('.ins-scroll')
              if (pane) pane.scrollTop = 0
              trigger.current?.focus({ preventScroll: true })
            })
          }}
        />
      </Suspense>
    )
  return (
    <>
      <Group
        title="Background"
        action={
          <button
            type="button"
            ref={trigger}
            className="looks-trigger"
            title="Apply or save a look"
            aria-label="Looks"
            onClick={() => openLooks(true)}
          >
            <SwatchBook size={14} />
            <span>Looks</span>
          </button>
        }
      >
        <Slider
          label="Padding"
          max={42}
          unit="%"
          value={p.padding}
          change={padding => edit({ padding }, 'padding')}
        />
        <div className="fill-choices">
          {(
            [
              ['color', 'Color', PaintBucket],
              ['gradient', 'Gradient', Blend],
              ['wall', 'Wallpaper', Mountain],
              ['image', 'Image', Upload],
            ] as const
          ).map(([s, name, Icon]) => (
            <div key={s} className={active === s ? 'active' : ''}>
              <button
                type="button"
                className="fill-label"
                aria-label={name}
                title={name}
                aria-pressed={active === s}
                onClick={() => choose(s)}
              >
                <Icon size={16} />
                <span>{name}</span>
              </button>
              {active === s && (
                <div className="fill-details">
                  {s === 'color' && (
                    <>
                      <Palette
                        value={bg.color}
                        pattern={shades}
                        change={color => bgChange({ type: 'color', color })}
                      />
                      <Color
                        label="Custom color"
                        value={bg.color}
                        change={color => bgChange({ type: 'color', color }, 'bg-color')}
                      />
                    </>
                  )}
                  {s === 'gradient' && (
                    <>
                      <div className="ins-swatches">
                        {gradients.map(([color, end]) => (
                          <button
                            key={end}
                            aria-label={'Gradient ' + color}
                            aria-pressed={bg.type === 'gradient' && bg.color === color && bg.end === end}
                            style={{ background: `linear-gradient(135deg, ${color}, ${end})` }}
                            onClick={() => bgChange({ type: 'gradient', color, end })}
                          >
                            {bg.color === color && bg.end === end && <Check size={17} />}
                          </button>
                        ))}
                      </div>
                      <Color
                        label="Start"
                        value={bg.color}
                        change={color => bgChange({ type: 'gradient', color }, 'gradientA')}
                      />
                      <Color
                        label="End"
                        value={bg.end}
                        change={end => bgChange({ type: 'gradient', end }, 'gradientB')}
                      />
                      <Slider
                        label="Angle"
                        unit="°"
                        value={bg.angle}
                        max={360}
                        change={angle => bgChange({ angle }, 'angle')}
                      />
                    </>
                  )}
                  {s === 'wall' && (
                    <>
                      <div className="ins-swatches walls">
                        {quick.map(item => (
                          <button
                            key={item.id}
                            title={
                              item.system +
                              ' · ' +
                              item.title +
                              (needsDownload(item) ? ' · ' + fileSize(item) : '')
                            }
                            aria-label={item.title + ' wallpaper'}
                            aria-pressed={bg.type === 'image' && selected === item.id}
                            aria-busy={loading === item.id}
                            onClick={() => void pickStock(item)}
                          >
                            <Thumbnail item={item} priority paused={!!loading} />
                            {needsDownload(item) && (
                              <CloudDownload aria-hidden="true" size={14} className="wp-cloud" />
                            )}
                            {loading === item.id ? (
                              <Spinner size={16} />
                            ) : (
                              bg.type === 'image' && selected === item.id && <Check size={17} />
                            )}
                          </button>
                        ))}
                        {walls.slice(0, 6 - quick.length).map(([src, label]) => (
                          <button
                            key={src}
                            title={label}
                            aria-label={label + ' wallpaper'}
                            aria-pressed={bg.type === 'image' && src === bg.image}
                            onClick={() => bgChange({ type: 'image', image: src })}
                          >
                            <img src={src} alt="" />
                            {bg.type === 'image' && src === bg.image && <Check size={17} />}
                          </button>
                        ))}
                      </div>
                      <button className="btn small wp-more" onClick={() => browse(true)}>
                        <Images size={15} />
                        Browse wallpapers
                      </button>
                    </>
                  )}
                  {s === 'image' && (
                    <button className="btn small" onClick={() => uploadRef.current?.click()}>
                      <ImagePlus size={16} />
                      Choose image
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
          <input
            ref={uploadRef}
            hidden
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={async e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file)
                try {
                  bgChange({ type: 'image', image: await chooserImage(file) })
                } catch (err) {
                  toast(message(err), true)
                }
            }}
          />
        </div>
        {bg.type === 'image' && (
          <Slider label="Blur" unit="%" value={bg.blur} change={blur => bgChange({ blur }, 'blur')} />
        )}
        {bg.type !== 'none' && (
          <Slider label="Noise" unit="%" value={bg.noise} change={noise => bgChange({ noise }, 'noise')} />
        )}
        {bg.type !== 'none' && (
          <button className="ins-reset" onClick={() => bgChange({ type: 'none', blur: 0, noise: 0 })}>
            <X size={14} />
            Remove background
          </button>
        )}
      </Group>
      {gallery && (
        <Suspense fallback={<Spinner size={16} />}>
          <Wallpapers
            initialDownload={typeof gallery === 'object' ? gallery : undefined}
            providedIndex={available}
            originals={quick.length ? walls : undefined}
            close={() => browse(false)}
            current={bg.type === 'image' ? bg.image : undefined}
            importImage={chooserImage}
            apply={image => bgChange({ type: 'image', image })}
          />
        </Suspense>
      )}
      <Border doc={p} edit={edit} />
    </>
  )
}
function Border({ doc: p, edit }: { doc: Project; edit: Edit }) {
  return (
    <Group title="Border">
      <div className="radius-samples">
        {[0, 16, 32, 65].map((n, i) => (
          <button
            type="button"
            key={n}
            aria-label={'Corner radius ' + n}
            aria-pressed={p.radius === n}
            onClick={() => edit({ radius: n })}
          >
            <span style={{ borderRadius: 3 + i * 5 + 'px 0 0' }} />
          </button>
        ))}
      </div>
      <Slider label="Radius" value={p.radius} max={140} change={radius => edit({ radius }, 'radius')} />
      <Slider label="Width" value={p.border} max={32} change={border => edit({ border }, 'border')} />
      {p.border > 0 && (
        <Color
          label="Border color"
          value={p.borderColor}
          change={borderColor => edit({ borderColor }, 'borderColor')}
        />
      )}
    </Group>
  )
}
function Frame({ doc: p, edit }: { doc: Project; edit: Edit }) {
  return (
    <>
      <Group title="Window frame">
        <Options
          value={p.frame}
          label="Frame"
          options={[
            { id: 'none', content: 'None' },
            { id: 'mac', content: 'Mac' },
            { id: 'browser', content: 'Browser' },
          ]}
          onChange={frame =>
            edit(frame === 'browser' && !p.browserBrand ? { frame, browserBrand: 'safari' } : { frame })
          }
        />
        {p.frame === 'browser' && <BrowserPicker doc={p} edit={edit} />}
        {p.frame !== 'none' && (
          <input
            className="textbox"
            value={p.frameTitle}
            aria-label="Frame title"
            placeholder={p.frame === 'browser' ? 'Website address' : 'Window title'}
            maxLength={70}
            onChange={e => edit({ frameTitle: e.target.value }, 'frameTitle')}
          />
        )}
      </Group>
      <Group title="Shadow">
        <Slider label="Strength" value={p.shadow} change={shadow => edit({ shadow }, 'shadow')} />
      </Group>
      <Border doc={p} edit={edit} />
    </>
  )
}
function Layout({ doc: p, edit }: { doc: Project; edit: Edit }) {
  return (
    <>
      <Group title="Canvas size">
        <div className="ratio-samples">
          {(
            [
              [0, 'Auto'],
              [16 / 9, '16:9'],
              [4 / 3, '4:3'],
              [1, '1:1'],
              [4 / 5, '4:5'],
              [9 / 16, '9:16'],
            ] as [number, string][]
          ).map(([v, label]) => (
            <button key={v} title={label} aria-pressed={p.ratio === v} onClick={() => edit({ ratio: v })}>
              {v ? (
                <b style={{ width: Math.min(26, 18 * v), height: Math.min(20, 25 / v) }} />
              ) : (
                <Maximize2 size={17} />
              )}
              <span>{label}</span>
            </button>
          ))}
        </div>
        <Slider
          label="Padding"
          max={42}
          unit="%"
          value={p.padding}
          change={padding => edit({ padding }, 'padding')}
        />
      </Group>
      <Group title="Watermark">
        <input
          className="textbox"
          placeholder="Add a name or URL"
          aria-label="Watermark"
          maxLength={56}
          value={p.watermark}
          onChange={e => edit({ watermark: e.target.value }, 'watermark')}
        />
      </Group>
    </>
  )
}
function Transform({ doc: p, edit }: { doc: Project; edit: Edit }) {
  return (
    <>
      <Group title="Transform">
        <Slider
          label="Scale"
          min={0.15}
          max={4}
          step={0.01}
          unit="×"
          value={p.scale}
          change={scale => edit({ scale }, 'scale')}
        />
        <Slider
          label="Horizontal"
          min={-60}
          max={60}
          unit="%"
          value={p.x * 100}
          change={x => edit({ x: x / 100 }, 'x')}
        />
        <Slider
          label="Vertical"
          min={-60}
          max={60}
          unit="%"
          value={p.y * 100}
          change={y => edit({ y: y / 100 }, 'y')}
        />
        <Slider
          label="Rotate"
          min={-180}
          max={180}
          unit="°"
          value={p.rotate}
          change={rotate => edit({ rotate }, 'rotate')}
        />
      </Group>
      <Group title="Perspective">
        <Slider
          label="Tilt X"
          min={-60}
          max={60}
          unit="°"
          value={p.tiltX}
          change={tiltX => edit({ tiltX }, 'tiltX')}
        />
        <Slider
          label="Tilt Y"
          min={-60}
          max={60}
          unit="°"
          value={p.tiltY}
          change={tiltY => edit({ tiltY }, 'tiltY')}
        />
        <div className="tilt-samples">
          {[
            [-10, 17, -3],
            [0, 0, 0],
            [10, -17, 3],
          ].map(([tiltX, tiltY, rotate], i) => (
            <button
              key={i}
              aria-label={['Face left', 'Straight on', 'Face right'][i]}
              onClick={() => edit({ tiltX, tiltY, rotate, scale: i === 1 ? 1 : 0.87 })}
            >
              <RectangleHorizontal
                size={34}
                style={{ transform: `perspective(65px) rotateY(${tiltY * 2}deg) rotateZ(${rotate}deg)` }}
              />
            </button>
          ))}
        </div>
        <button
          className="ins-reset"
          onClick={() => edit({ scale: 1, x: 0, y: 0, rotate: 0, tiltX: 0, tiltY: 0 })}
        >
          <RefreshCcw size={14} />
          Reset transform
        </button>
      </Group>
    </>
  )
}
interface Props {
  motion?: boolean
  currentTime: () => number
  pause: () => void
  inactive?: boolean
  doc: Project
  media: Media
  edit: Edit
  section: Section
  setSection: (s: Section) => void
  selected: Selection
  select: (s: Selection) => void
  remove: () => void
  ink: Ink
  setInk: (p: Ink) => void
  tool: (t: Draw) => void
  focusZoom: () => void
  focus: boolean
  close: () => void
  onZoom: () => void
  onCaption: () => void
  auto: () => void
  canAuto: boolean
  onSplit: () => void
}
export function Tools({ value, choose }: { value: Draw; choose: (t: Draw) => void }) {
  return (
    <div className="draw-tools" role="toolbar" aria-label="Drawing tools">
      {tools.map(([t, label, Icon]) => (
        <IconButton label={label} key={t} aria-pressed={t === value} onClick={() => choose(t)}>
          <Icon size={18} />
        </IconButton>
      ))}
    </div>
  )
}
function DrawPanel({ doc: p, edit, selected, ink, setInk, tool, remove }: Props) {
  const selectedId = selected?.kind === 'annotations' ? selected.id : ''
  const a = p.annotations.find(item => item.id === selectedId)
  const type = a?.type ?? ink.tool
  function apply(value: Partial<Ink>) {
    setInk({ ...ink, ...value })
    if (a)
      edit({ annotations: updateIn<Annotation>(p.annotations, a.id, value) }, a.id + Object.keys(value)[0])
  }
  return (
    <Group title="Annotate">
      <Tools choose={tool} value={ink.tool} />
      {type === 'select' && (
        <p className="sub">Pick a tool and draw on the canvas. Use the pointer to move a mark.</p>
      )}
      {type === 'text' && (
        <textarea
          placeholder="Type a note"
          rows={2}
          className="textbox"
          aria-label="Annotation text"
          maxLength={240}
          value={a?.text ?? ink.text}
          onChange={e => apply({ text: e.target.value })}
        />
      )}
      {!['select', 'redact', 'pixelate'].includes(type) && (
        <>
          <Palette value={a?.color ?? ink.color} change={color => apply({ color })} />
          <Color label="Ink" value={a?.color ?? ink.color} change={color => apply({ color })} />
        </>
      )}
      {!['select', 'redact'].includes(type) && (
        <Slider
          label={type === 'pixelate' ? 'Block size' : 'Size'}
          min={1}
          max={['text', 'pin'].includes(type) ? 140 : 50}
          value={a?.size ?? ink.size}
          change={size => apply({ size })}
        />
      )}
      {type === 'redact' && (
        <p className="sub">
          An opaque box hides these pixels in the exported file. Your local original keeps them.
        </p>
      )}
      {type === 'pixelate' && (
        <p className="sub">For sensitive details, use the shield tool to cover them fully.</p>
      )}
      {a && (
        <>
          {['box', 'ellipse'].includes(type) && (
            <Box label="Fill shape">
              <Toggle
                label="Fill shape"
                checked={!!a.fill}
                onChange={fill => edit({ annotations: updateIn(p.annotations, a.id, { fill }) })}
              />
            </Box>
          )}
          <button
            className="btn small"
            onClick={() => {
              const offset = {
                ...a,
                id: id(),
                x: a.x + 0.03,
                y: a.y + 0.03,
                x2: a.x2 != null ? a.x2 + 0.03 : undefined,
                y2: a.y2 != null ? a.y2 + 0.03 : undefined,
                points: a.points?.map(v => ({ x: v.x + 0.03, y: v.y + 0.03 })),
              }
              edit({ annotations: [...p.annotations, offset] })
            }}
          >
            <Copy size={14} />
            Duplicate
          </button>
          <button className="ins-reset danger" onClick={remove}>
            <Trash2 size={14} />
            Remove mark
          </button>
        </>
      )}
      {p.annotations.length > 0 && (
        <button className="ins-reset" onClick={() => edit({ annotations: [] })}>
          Clear annotations
        </button>
      )}
    </Group>
  )
}
function SelectionPanel({
  doc: p,
  media,
  edit,
  select,
  selected,
  remove,
  focusZoom,
  focus,
  onZoom,
  onCaption,
  auto,
  canAuto,
  onSplit,
}: Props) {
  const n = duration(p)
  const toast = useToast()
  const clip = selected?.kind === 'clips' ? p.clips.find(x => x.id === selected.id) : undefined
  const z = selected?.kind === 'zooms' ? p.zooms.find(x => x.id === selected.id) : undefined
  const cap = selected?.kind === 'captions' ? p.captions.find(x => x.id === selected.id) : undefined
  const generated = p.zooms.filter(v => v.auto)
  const audio = p.clips[0]
  const allMuted = p.clips.every(c => c.muted)
  const sameGain = p.clips.every(c => c.volume === audio?.volume)
  function change(value: Partial<Caption & Zoom>) {
    if (z) edit({ zooms: changeZoom(p.zooms, z.id, value) }, z.id + Object.keys(value)[0])
    if (cap) edit({ captions: updateIn<Caption>(p.captions, cap.id, value) }, cap.id + Object.keys(value)[0])
  }
  const span = z || cap
  const limits = span && spanLimits(z ? p.zooms : p.captions, span, n)
  function adjust(value: Partial<Clip>) {
    if (clip) edit(changeClip(p, clip.id, value), clip.id + Object.keys(value)[0])
  }
  function reorder(dir: -1 | 1) {
    if (!clip) return
    const next = reorderClip(p, clip.id, dir)
    if (next.clips) edit(next)
    else toast('Move the zoom or caption across the cut first to avoid an overlap.', 'info')
  }
  return (
    <>
      {clip && (
        <Group key={clip.id} title={'Clip ' + (p.clips.indexOf(clip) + 1)}>
          <Box label="Duration">
            <span>{fmtTime(clipDuration(clip), true)}</span>
          </Box>
          {media.video ? (
            <>
              <Slider
                label="Start"
                preserveStart
                max={trimLimits(clip, media.duration).maxStart}
                step={0.01}
                value={clip.start}
                unit="s"
                change={start => adjust({ start })}
              />
              <Slider
                label="End"
                preserveStart
                min={trimLimits(clip, media.duration).minEnd}
                max={media.duration}
                value={clip.end}
                step={0.01}
                unit="s"
                change={end => adjust({ end })}
              />
              <Slider
                label="Speed"
                preserveStart
                min={0.25}
                max={4}
                step={0.05}
                value={clip.speed}
                unit="×"
                change={speed => adjust({ speed })}
              />
              <Box label="Mute">
                <Toggle label="Mute clip" checked={clip.muted} onChange={muted => adjust({ muted })} />
              </Box>
              {!clip.muted && (
                <Slider
                  label="Volume"
                  max={200}
                  value={clip.volume * 100}
                  unit="%"
                  change={v => adjust({ volume: v / 100 })}
                />
              )}
            </>
          ) : (
            <Slider
              label="Length"
              preserveStart
              min={minSpan}
              max={60}
              step={0.01}
              value={clipDuration(clip)}
              unit="s"
              change={v => edit(changeStillLength(p, clip.id, v), clip.id + 'length')}
            />
          )}
          <div className="ins-row">
            <button className="btn small" onClick={onSplit}>
              Split at playhead
            </button>
            <div className="inline">
              <IconButton
                label="Move earlier"
                disabled={p.clips.indexOf(clip) === 0}
                onClick={() => reorder(-1)}
              >
                <ArrowUp size={15} />
              </IconButton>
              <IconButton label="Move later" disabled={p.clips.at(-1) === clip} onClick={() => reorder(1)}>
                <ArrowDown size={15} />
              </IconButton>
            </div>
          </div>
          {p.clips.length > 1 && (
            <button className="ins-reset danger" onClick={remove}>
              <Trash2 size={14} />
              Delete clip
            </button>
          )}
        </Group>
      )}
      {z && (
        <Group title={z.auto ? 'Automatic zoom' : 'Zoom'}>
          <Slider
            label="Magnification"
            min={1}
            max={5}
            step={0.05}
            value={z.scale}
            unit="×"
            change={scale => change({ scale })}
          />
          <Slider
            label="Ease"
            min={0}
            max={2}
            step={0.05}
            value={z.ease}
            unit="s"
            change={ease => change({ ease })}
          />
          <button className={'btn small ' + (focus ? 'primary' : '')} onClick={focusZoom}>
            <Focus size={16} />
            {focus ? 'Click to set the focus' : 'Set focus on canvas'}
          </button>
          <Slider
            label="Tilt X"
            min={-55}
            max={55}
            value={z.tiltX || 0}
            unit="°"
            change={tiltX => change({ tiltX })}
          />
          <Slider
            label="Tilt Y"
            min={-55}
            max={55}
            value={z.tiltY || 0}
            unit="°"
            change={tiltY => change({ tiltY })}
          />
          <Slider
            label="Rotate"
            min={-30}
            max={30}
            value={z.rotate || 0}
            unit="°"
            change={rotate => change({ rotate })}
          />
        </Group>
      )}
      {cap && (
        <Group title="Text overlay">
          <textarea
            className="textbox"
            key={cap.id}
            rows={2}
            maxLength={160}
            aria-label="Text overlay"
            value={cap.text}
            onChange={e => change({ text: e.target.value })}
          />
          <Slider label="Font size" min={14} max={160} value={cap.size} change={size => change({ size })} />
          <Color label="Text" value={cap.color} change={color => change({ color })} />
          <Box label="Backdrop">
            <Toggle
              label="Text backdrop"
              checked={cap.background !== 'transparent'}
              onChange={on => change({ background: on ? '#12141b' : 'transparent' })}
            />
          </Box>
          {cap.background !== 'transparent' && (
            <Color
              label="Backdrop color"
              value={cap.background}
              change={background => change({ background })}
            />
          )}
          <Box label="Animation">
            <Select
              label="Animation"
              value={cap.effect || 'none'}
              options={[
                ['none', 'None'],
                ['fade', 'Fade'],
                ['rise', 'Rise'],
                ['pop', 'Pop'],
              ]}
              onChange={v => change({ effect: v as Caption['effect'] })}
            />
          </Box>
          <Slider
            label="Position X"
            max={100}
            value={cap.x * 100}
            unit="%"
            change={x => change({ x: x / 100 })}
          />
          <Slider
            label="Position Y"
            max={100}
            value={cap.y * 100}
            unit="%"
            change={y => change({ y: y / 100 })}
          />
        </Group>
      )}
      {span && limits && (
        <Group title="Timing">
          <Slider
            label="Start"
            min={limits.left}
            max={Math.max(limits.left, span.end - minSpan)}
            step={0.01}
            value={span.start}
            unit="s"
            change={start => change({ start })}
          />
          <Slider
            label="End"
            min={span.start + minSpan}
            max={limits.right}
            step={0.01}
            value={span.end}
            unit="s"
            change={end => change({ end })}
          />
          <button className="ins-reset danger" onClick={remove}>
            <Trash2 size={14} />
            Delete {z ? 'zoom' : 'text'}
          </button>
        </Group>
      )}
      {media.video && !clip && audio && (
        <Group title="Audio">
          <Box label="Mute all">
            <Toggle
              label="Mute all clips"
              checked={allMuted}
              onChange={muted => edit({ clips: p.clips.map(c => ({ ...c, muted })) })}
            />
          </Box>
          {!allMuted && (
            <Slider
              label="Output volume"
              max={200}
              value={audio.volume * 100}
              unit="%"
              change={v => edit({ clips: p.clips.map(c => ({ ...c, volume: v / 100 })) }, 'all-gain')}
            />
          )}
          {!sameGain && (
            <small className="sub">Levels vary by clip. Adjusting output volume replaces them.</small>
          )}
        </Group>
      )}
      <Group title="Motion">
        <Slider
          label="Motion blur"
          value={p.motionBlur ?? 0}
          unit="%"
          change={motionBlur => edit({ motionBlur }, 'camera-blur')}
        />
        {!!generated.length && (
          <div className="ins-linked-zooms">
            <span>{generated.length === 1 ? '1 click zoom' : generated.length + ' click zooms'}</span>
            <Slider
              label="Zoom amount"
              min={1.1}
              max={5}
              step={0.05}
              value={generated[0].scale}
              unit="×"
              change={scale =>
                edit({ zooms: p.zooms.map(v => (v.auto ? { ...v, scale } : v)) }, 'click-scale')
              }
            />
            <Slider
              label="Ease time"
              min={0.05}
              max={0.8}
              step={0.05}
              value={generated[0].ease}
              unit="s"
              change={ease =>
                edit(
                  {
                    zooms: p.zooms.map(v =>
                      v.auto ? { ...v, ease: Math.min(ease, (v.end - v.start) / 2) } : v,
                    ),
                  },
                  'click-ease',
                )
              }
            />
          </div>
        )}
        <button className="btn" onClick={onZoom}>
          <ZoomIn size={16} />
          Add zoom
        </button>
        {canAuto && (
          <button className="btn" onClick={auto}>
            <Pointer size={16} />
            Zoom to clicks
          </button>
        )}
        <button className="btn" onClick={onCaption}>
          <Type size={16} />
          Add text
        </button>
        {p.zooms.map((x, i) => (
          <button
            key={x.id}
            aria-pressed={z?.id === x.id}
            className="effect-link"
            onClick={() => select({ kind: 'zooms', id: x.id })}
          >
            <span>Zoom {i + 1}</span> {tidy(x.start)}s – {tidy(x.end)}s
          </button>
        ))}
      </Group>
    </>
  )
}
function PointerPanel({ doc, edit, currentTime, pause }: Props) {
  const c = doc.pointer ?? newPointer()
  const on = !!doc.pointer?.enabled
  const path = c.path
  const hasPath = !!path?.length
  const visible = on && !c.hidden
  const moving = hasPath && c.follow
  const toast = useToast()
  const change = (patch: Partial<PointerLayer>, group?: string) =>
    edit({ pointer: { ...c, ...patch } }, group ? 'cursor-' + group : undefined)
  const now = () => sourceSecond(doc, currentTime())
  function addPoint(click: boolean) {
    pause()
    const time = tidy(now())
    const pos = pointerAt(c, time) ?? { x: c.x, y: c.y }
    const values = click ? (c.clicks ?? []) : (path ?? [])
    if (values.length >= (click ? 4096 : 16000)) return toast('This pointer track is full.', true)
    const sample = { x: tidy(pos.x), y: tidy(pos.y), time }
    if (click)
      change({
        pulse: true,
        clicks: [...(c.clicks ?? []).filter(p => Math.abs(p.time - time) > 0.01), sample].sort(
          (a, b) => a.time - b.time,
        ),
      })
    else
      change({
        path: [...(path ?? []).filter(p => Math.abs(p.time - time) > 0.01), sample].sort(
          (a, b) => a.time - b.time,
        ),
      })
    toast((click ? 'Click' : 'Position') + ' saved at ' + currentTime().toFixed(2) + 's')
  }
  return (
    <>
      <Group title="Cursor">
        <Box label="Cursor effects">
          <Toggle label="Cursor effects" checked={on} onChange={enabled => change({ enabled })} />
        </Box>
        {!on ? (
          <p className="sub">
            Add a pointer to a screenshot or draw attention to a step in a recording. A cursor already in the
            original stays visible.
          </p>
        ) : (
          <>
            <div className="cursor-grid">
              {Object.entries(pointers).map(([id, style]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={style.name + ' cursor'}
                  aria-pressed={visible && c.style === id}
                  onClick={() => change({ style: id as PointerLayer['style'], hidden: false })}
                >
                  <svg viewBox="-16 -6 52 46" aria-hidden="true" color={c.color}>
                    <path
                      d={style.d}
                      transform={id === 'cross' || id === 'spot' ? 'translate(9,15)' : undefined}
                      stroke={style.stroke}
                      strokeWidth="2.7"
                      fill={style.fill}
                      strokeLinejoin="round"
                    />
                  </svg>
                  {style.name}
                </button>
              ))}
            </div>
            <Box label="Show pointer">
              <Toggle label="Show pointer" checked={visible} onChange={show => change({ hidden: !show })} />
            </Box>
            <Slider
              label="Size"
              unit="%"
              min={35}
              max={320}
              value={c.size}
              change={size => change({ size }, 'size')}
            />
            {visible && (
              <Box label="Highlight">
                <Toggle label="Highlight cursor" checked={c.halo} onChange={halo => change({ halo })} />
              </Box>
            )}
            {(c.halo || c.style === 'spot' || c.pulse) && (
              <Palette value={c.color} change={color => change({ color })} />
            )}
          </>
        )}
      </Group>
      {on && visible && (
        <Group title="Position">
          {hasPath && (
            <Box label="Follow path">
              <Toggle
                label="Follow path"
                checked={moving}
                onChange={follow => change({ follow, ...(!follow ? pointerAt(c, now()) : undefined) })}
              />
            </Box>
          )}
          {moving ? (
            <Slider
              label="Smoothing"
              unit="%"
              value={c.smooth}
              change={smooth => change({ smooth }, 'smooth')}
            />
          ) : (
            <>
              <p className="sub">Click or drag on the canvas to position the tip.</p>
              <Slider
                label="Horizontal"
                value={tidy(100 * c.x)}
                step={0.1}
                unit="%"
                change={x => change({ x: x / 100 }, 'x')}
              />
              <Slider
                label="Vertical"
                value={tidy(100 * c.y)}
                step={0.1}
                unit="%"
                change={y => change({ y: y / 100 }, 'y')}
              />
              <button className="btn small" onClick={() => addPoint(false)}>
                Save position at playhead
              </button>
              <p className="sub">
                {hasPath
                  ? path.length + ' positions saved. Turn on Follow path to preview.'
                  : 'Save positions at different times to animate the cursor.'}
              </p>
            </>
          )}
          {hasPath && (
            <button className="link" onClick={() => change({ path: undefined, follow: false })}>
              Clear path
            </button>
          )}
        </Group>
      )}
      {on && (
        <Group title="Clicks">
          {c.clicks?.length ? (
            <Box label="Click rings">
              <Toggle label="Click rings" checked={c.pulse} onChange={pulse => change({ pulse })} />
            </Box>
          ) : null}
          <button className="btn small" onClick={() => addPoint(true)}>
            Add click at playhead
          </button>
          {!!c.clicks?.length && (
            <button className="link" onClick={() => change({ clicks: undefined, pulse: false })}>
              Clear clicks ({c.clicks.length})
            </button>
          )}
        </Group>
      )}
    </>
  )
}
const shortTitle: Record<Section, string> = {
  pointer: 'Cursor',
  transform: 'Transform',
  background: 'Background',
  style: 'Frame',
  draw: 'Annotate',
  layout: 'Layout',
  selection: 'Selection',
}
export function Inspector(props: Props) {
  const { section, setSection, close } = props
  return (
    <aside className="inspector" inert={props.inactive}>
      <div className="ins-rail" role="group" aria-label="Inspector tools">
        {sections
          .filter(
            ([s]) =>
              s !== 'selection' ||
              !!props.motion ||
              (!!props.selected && props.selected.kind !== 'annotations') ||
              section === 'selection',
          )
          .map(([s, label, Icon]) => (
            <IconButton
              key={s}
              label={s === 'selection' && props.motion ? 'Motion and audio' : label}
              aria-pressed={section === s}
              onClick={() => setSection(s)}
            >
              <Icon size={18} />
              <span aria-hidden="true">{s === 'selection' && props.motion ? 'Effects' : shortTitle[s]}</span>
            </IconButton>
          ))}
        <IconButton label="Close inspector" className="ins-done" onClick={close}>
          <X size={18} />
        </IconButton>
      </div>
      <div className="ins-panel">
        <div className="ins-mobile-title">
          <b>Inspector</b>
          <IconButton label="Close inspector" onClick={close}>
            <X size={16} />
          </IconButton>
        </div>
        <div className="ins-scroll" key={section}>
          {section === 'background' && <Styling {...props} />}
          {section === 'style' && <Frame {...props} />}
          {section === 'transform' && <Transform {...props} />}
          {section === 'layout' && <Layout {...props} />}
          {section === 'draw' && <DrawPanel {...props} />}
          {section === 'pointer' && <PointerPanel {...props} />}
          {section === 'selection' && <SelectionPanel {...props} />}
        </div>
      </div>
    </aside>
  )
}
