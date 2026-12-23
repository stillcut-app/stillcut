import { useState, useEffect } from 'react'
import { Check, Sun, Moon } from 'lucide-react'
import { browserBrands, type BrowserBrand, type Project } from '../engine/model'
import { browserIcon, browsers } from '../engine/browser-assets'
import { Options } from '../ui'
import type { Edit } from './edit'
import './browser-picker.css'

function BrandIcon({ brand }: { brand: BrowserBrand }) {
  const [src, change] = useState('')
  useEffect(() => {
    let active = true
    void browserIcon(brand).then(icon => {
      if (active && icon) change(icon.src)
    })
    return () => {
      active = false
    }
  }, [brand])
  return src ? (
    <img src={src} alt="" width="24" height="24" draggable={false} />
  ) : (
    <span className={'browser-initial brand-' + brand} aria-hidden="true">
      {browsers[brand].label[0]}
    </span>
  )
}

export function BrowserPicker({ doc, edit }: { doc: Project; edit: Edit }) {
  const selected = doc.browserBrand
  return (
    <div className="browser-picker">
      <fieldset>
        <legend>Browser style</legend>
        <div className="browser-choices">
          {browserBrands.map(brand => (
            <label key={brand} title={browsers[brand].name} className={selected === brand ? 'chosen' : ''}>
              <input
                type="radio"
                name="browser-style"
                value={brand}
                aria-label={browsers[brand].name}
                checked={selected === brand}
                onChange={() => edit({ browserBrand: brand })}
              />
              <span className="browser-symbol">
                <BrandIcon brand={brand} />
              </span>
              <span>{browsers[brand].label}</span>
              {selected === brand && <Check className="browser-check" size={11} strokeWidth={3} />}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="browser-footer">
        <button
          type="button"
          className="plain-frame"
          aria-pressed={!selected}
          title="Minimal address bar"
          onClick={() => edit({ browserBrand: undefined, browserDark: undefined })}
        >
          Minimal
        </button>
        <Options
          label="Browser theme"
          disabled={!selected}
          value={doc.browserDark ? 'dark' : 'light'}
          onChange={v => edit({ browserDark: v === 'dark' })}
          options={[
            {
              id: 'light',
              content: (
                <>
                  <Sun size={13} /> Light
                </>
              ),
            },
            {
              id: 'dark',
              content: (
                <>
                  <Moon size={13} /> Dark
                </>
              ),
            },
          ]}
        />
      </div>
    </div>
  )
}
