import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ArrowRightLeft,
  Check,
  Film,
  Image,
  ImagePlus,
  Import,
  Plus,
  SquareDashed,
  Video,
  type WebIcon,
} from '../icons'
import { Dialog, IconButton, Options } from '../ui'
import { mac, mobile } from '../platform'
import { starters, type Starter, type StarterRequest } from './starters'

export type Start = (request: StarterRequest) => void
type Workbench = {
  upload: () => void
  capture: (kind: 'image' | 'video' | 'camera') => void
  canDisplay: boolean
  sample: () => void
}
type Tool = { label: string; help: string; icon: WebIcon; run: () => void }

export function QuickLaunch({ upload, capture, canDisplay, sample }: Workbench) {
  const actions: Tool[] = [
    {
      label: canDisplay ? 'Screenshot' : 'Photo',
      help: canDisplay ? 'Display, window or area' : 'Open from this device',
      icon: SquareDashed,
      run: canDisplay ? () => capture('image') : upload,
    },
    {
      label: canDisplay ? 'Record' : 'Camera',
      help: canDisplay ? 'Screen and audio' : 'Record a video',
      icon: Video,
      run: () => capture(canDisplay ? 'video' : 'camera'),
    },
    { label: 'Import', help: 'Images and videos', icon: Import, run: upload },
  ]
  return (
    <>
      <div className="quick-launch">
        {actions.map(({ label, help, icon: Icon, run }, index) => (
          <button key={label} onClick={run} className={'start-action start-' + index}>
            <div className="start-icon" aria-hidden="true">
              <div className="art-frame" />
              <i />
              <Icon size={25} weight="bold" />
            </div>
            <span>
              <b>{label}</b>
              <small>{help}</small>
            </span>
            <ArrowUpRight size={17} />
          </button>
        ))}
      </div>
      <div className="lib-empty drop-well">
        <div className="drop-glyph" aria-hidden="true">
          <div />
          <div />
          <ImagePlus size={25} />
        </div>
        <h2>{mobile ? 'Open a screenshot or video' : 'Drop a file to start editing'}</h2>
        <p>
          {mobile ? (
            'Import an image or screen recording from your device.'
          ) : (
            <>
              Paste with <kbd>{mac ? '⌘' : 'Ctrl'}</kbd> <kbd>V</kbd> or{' '}
              <button className="link" onClick={upload}>
                browse files
              </button>
            </>
          )}
        </p>
        <button className="sample-link" onClick={sample}>
          Try the sample project <ArrowUpRight size={14} />
        </button>
      </div>
    </>
  )
}

export function Templates({
  home = false,
  start,
  browse,
}: {
  home?: boolean
  start: Start
  browse: () => void
}) {
  const [filter, change] = useState<'all' | 'static' | 'motion'>('all')
  const rows = home
    ? starters.slice(0, 3)
    : starters.filter(t => filter === 'all' || t.motion === (filter === 'motion'))
  const template = useRef<Starter>('valley')
  const input = useRef<HTMLInputElement>(null)
  return (
    <section className="dash-templates" aria-label="Starter projects">
      {home ? (
        <div className="dash-section">
          <h2>Start with a template</h2>
          <button onClick={browse}>
            View all <ArrowRight size={14} />
          </button>
        </div>
      ) : (
        <Options
          label="Filter templates"
          value={filter}
          onChange={change}
          options={[
            { id: 'all', content: 'All templates' },
            { id: 'static', content: 'Static' },
            { id: 'motion', content: 'Motion' },
          ]}
        />
      )}
      <div className="starter-grid">
        {rows.map(item => (
          <article key={item.id}>
            <div className="starter-pick">
              <span className={'starter-image starter-' + item.id}>
                <img src={'/starters/' + item.id + '.webp'} loading="lazy" decoding="async" alt="" />
                <span className="starter-type">
                  {item.motion ? <Film size={12} /> : <Image size={12} />}
                  {item.motion ? '5s' : 'Static'}
                </span>
              </span>
              <button
                aria-label={'Use ' + item.name}
                aria-describedby={'starter-detail-' + item.id}
                onClick={() => start({ id: item.id })}
              >
                <b>{item.name}</b>
              </button>
              <small id={'starter-detail-' + item.id}>{item.detail}</small>
            </div>
            <IconButton
              label={'Use my image in ' + item.name}
              onClick={() => {
                template.current = item.id
                input.current?.click()
              }}
            >
              <ImagePlus size={16} />
            </IconButton>
          </article>
        ))}
      </div>
      <input
        ref={input}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp,image/bmp,image/avif,image/heic"
        aria-label="Template image"
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) start({ id: template.current, source: file })
        }}
      />
    </section>
  )
}

const sizes = [
  [1920, 1080, '16:9'],
  [1080, 1080, '1:1'],
  [1080, 1920, '9:16'],
  [1600, 1200, '4:3'],
] as const
const swatches = [
  ['White', '#ffffff'],
  ['Charcoal', '#181a25'],
  ['Sky', '#ccedff'],
  ['Lilac', '#e0d9ff'],
  ['Peach', '#ffe4d5'],
  ['Mint', '#ccf3e7'],
]
export function NewCanvas({ start, close }: { start: Start; close: () => void }) {
  const [width, w] = useState('1920')
  const [height, h] = useState('1080')
  const [color, tint] = useState('#ffffff')
  return (
    <Dialog title="Blank canvas" onClose={close} className="new-canvas">
      <form
        onSubmit={e => {
          e.preventDefault()
          start({ id: 'blank', options: { width: Number(width), height: Number(height), color } })
          close()
        }}
      >
        <div className="aspect-options">
          {sizes.map(([x, y, label]) => (
            <button
              type="button"
              key={label}
              aria-pressed={Number(width) === x && Number(height) === y}
              onClick={() => {
                w(String(x))
                h(String(y))
              }}
            >
              <i style={{ aspectRatio: String(x / y), [x < y ? 'height' : 'width']: '23px' }} />
              {label}
            </button>
          ))}
        </div>
        <div className="canvas-dims">
          <label className="field">
            Width in px
            <input
              type="number"
              min={16}
              max={4096}
              required
              className="textbox"
              value={width}
              onChange={e => w(e.target.value)}
            />
          </label>
          <IconButton
            type="button"
            label="Swap dimensions"
            onClick={() => {
              w(height)
              h(width)
            }}
          >
            <ArrowRightLeft size={16} />
          </IconButton>
          <label className="field">
            Height in px
            <input
              type="number"
              min={16}
              max={4096}
              required
              className="textbox"
              value={height}
              onChange={e => h(e.target.value)}
            />
          </label>
        </div>
        <fieldset className="organize-color">
          <legend>Canvas color</legend>
          {swatches.map(([name, hex]) => (
            <button
              type="button"
              key={hex}
              style={{ backgroundColor: hex, color: hex === '#181a25' ? 'white' : '#152237' }}
              aria-label={name}
              aria-pressed={color === hex}
              onClick={() => tint(hex)}
            >
              {color === hex && <Check size={14} />}
            </button>
          ))}
          <label
            className="canvas-color"
            style={swatches.some(pair => pair[1] === color) ? undefined : { background: color }}
          >
            <Plus size={14} />
            <input
              aria-label="Custom canvas color"
              type="color"
              value={color}
              onChange={e => tint(e.target.value)}
            />
          </label>
        </fieldset>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Create canvas
          </button>
        </div>
      </form>
    </Dialog>
  )
}
