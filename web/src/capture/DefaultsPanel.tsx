import { useEffect, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { Toggle } from '../ui'
import { originals, thumbnail } from '../studio/savedLooks'
import { describeCapture, normalizeDefaults, type CaptureDefaults } from './defaults'
import './defaults.css'

function LookPreview({ index }: { index: number }) {
  const [img, show] = useState('')
  useEffect(() => {
    let active = true
    void thumbnail(originals[index].appearance)
      .then(src => {
        if (active) show(src)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [index])
  return img ? <img src={img} alt="" /> : null
}
export default function DefaultsPanel({
  initial,
  close,
  save,
}: {
  initial?: CaptureDefaults
  close: () => void
  save: (settings: CaptureDefaults) => void
}) {
  const [value, set] = useState(() => normalizeDefaults(initial))
  const { title, tags } = describeCapture(
    { kind: 'image', title: 'Screenshot · 10:30 AM', sourceKind: 'area' },
    value,
  )
  return (
    <form
      className="sc-after"
      onSubmit={e => {
        e.preventDefault()
        save(normalizeDefaults(value))
      }}
    >
      <div className="sc-after-body">
        <p className="sub">
          Start new captures with a look. You can still change it in the editor. Imported files stay as they
          are.
        </p>
        <div role="group" aria-label="Starting look" className="after-looks">
          {originals.map((look, i) => (
            <button
              type="button"
              key={look.id}
              aria-pressed={value.look === look.id}
              onClick={() => set({ ...value, look: look.id })}
            >
              <span>
                <LookPreview index={i} />
                {look.id === value.look && <Check size={18} />}
              </span>
              {look.name}
            </button>
          ))}
        </div>
        <label className="field">
          Watermark
          <input
            className="textbox"
            value={value.watermark}
            placeholder="Name or website"
            maxLength={56}
            onChange={e => set({ ...value, watermark: e.target.value })}
          />
        </label>
        <label className="field">
          Name prefix
          <input
            className="textbox"
            value={value.prefix}
            maxLength={32}
            placeholder="Optional project name"
            onChange={e => set({ ...value, prefix: e.target.value })}
          />
        </label>
        <div className="link-row">
          Tag by capture type and source
          <Toggle
            label="Tag by capture type and source"
            checked={value.automaticTags}
            onChange={automaticTags => set({ ...value, automaticTags })}
          />
        </div>
        <label className="field">
          Project tags
          <input
            className="textbox"
            value={value.tags}
            placeholder="Design, feedback"
            maxLength={140}
            onChange={e => set({ ...value, tags: e.target.value })}
          />
        </label>
        <div className="after-example">
          <small>Example area capture</small>
          <b>{title}</b>
          {!!tags.length && (
            <p>
              {tags.map(tag => (
                <span key={tag}>#{tag}</span>
              ))}
            </p>
          )}
        </div>
        <p className="sub">
          Quick copy, save and auto-upload include the look and watermark. Shared titles include your prefix.
          Tags stay in your library. Styled videos take longer to export.
        </p>
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn quiet" onClick={() => set(normalizeDefaults())}>
          <RotateCcw size={14} />
          Reset
        </button>
        <span className="spacer" />
        <button className="btn quiet" type="button" onClick={close}>
          Cancel
        </button>
        <button className="btn primary" type="submit">
          Save defaults
        </button>
      </div>
    </form>
  )
}
