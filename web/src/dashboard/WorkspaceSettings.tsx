import { useEffect, useState } from 'react'
import { Check, Cloud, HardDrive, RefreshCw, ShieldCheck } from '../icons'
import { desktop, fmtBytes, type Library } from '../platform'
import type { Preferences } from '../projects'
import { IconButton, Options, Select, Toggle, useConfig } from '../ui'
import { useLibraryPreferences, type LibraryPreferences } from './preferences'

// Keep even private project thumbnails and names out of the sample view.
function LibraryPreview({ density, showCounts, showTags }: LibraryPreferences) {
  const compact = density === 'compact'
  return (
    <div aria-hidden="true" className={'settings-preview ' + density}>
      <div className="settings-preview-window">
        <div className="settings-preview-nav">
          <img alt="" src="/stillcut.svg" width="12" height="12" />
          {[1, 2, 3].map(n => (
            <div key={n}>{showCounts && <i />}</div>
          ))}
        </div>
        <div className="settings-preview-grid">
          {['tide', 'ember', 'glacier', 'iris', ...(compact ? ['ember', 'tide'] : [])].map((image, i) => (
            <div key={i}>
              <img src={'/' + image + '.svg'} alt="" />
              {showTags && <i />}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

type Theme = Preferences['theme']
export function LibraryDisplay({ theme, setTheme }: { theme: Theme; setTheme: (theme: Theme) => void }) {
  const [prefs, change] = useLibraryPreferences()
  const [temporary, warn] = useState(false)
  const update = (patch: Partial<LibraryPreferences>) => warn(!change(patch))
  const custom = prefs.density !== 'comfortable' || !prefs.showCounts || !prefs.showTags || theme !== 'light'
  return (
    <section className="settings-section" aria-label="Library display">
      <div className="settings-section-title">
        <h3>Library display</h3>
        {custom && (
          <button
            type="button"
            className="link"
            onClick={() => {
              update({ density: 'comfortable', showCounts: true, showTags: true })
              if (theme !== 'light') setTheme('light')
            }}
          >
            Reset display
          </button>
        )}
      </div>
      <div className="settings-display">
        <LibraryPreview {...prefs} />
        <div className="settings-display-fields">
          <div>
            <span>Appearance</span>
            <Select
              label="Appearance"
              options={[
                ['light', 'Light'],
                ['dark', 'Dark'],
                ['system', 'System'],
              ]}
              value={theme}
              onChange={v => setTheme(v as Theme)}
            />
          </div>
          <div>
            <span>Density</span>
            <Options<LibraryPreferences['density']>
              label="Library density"
              options={[
                { id: 'comfortable', content: 'Comfortable' },
                { id: 'compact', content: 'Compact' },
              ]}
              value={prefs.density}
              onChange={density => update({ density })}
            />
          </div>
          <div>
            <span>Show sidebar counts</span>
            <Toggle
              label="Show sidebar counts"
              checked={prefs.showCounts}
              onChange={showCounts => update({ showCounts })}
            />
          </div>
          <div>
            <span>Show project tags</span>
            <Toggle
              label="Show project tags"
              checked={prefs.showTags}
              onChange={showTags => update({ showTags })}
            />
          </div>
        </div>
      </div>
      {temporary && <p role="status">Display changes will only last for this session. Check site storage.</p>}
    </section>
  )
}

function Usage({ name, used, limit }: { name: string; used: number; limit?: number }) {
  const hasQuota = limit !== undefined && Number.isFinite(limit) && limit > 0
  const value = fmtBytes(used)
  const quota = hasQuota ? ' of ' + fmtBytes(limit) : ''
  return (
    <>
      <div className="settings-usage-amount">
        <strong>{value}</strong>
        {quota}
      </div>
      {hasQuota && (
        <div
          className="settings-meter"
          role="meter"
          aria-label={name}
          aria-valuetext={value + quota}
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(used, limit)}
          data-full={used >= 0.9 * limit}
        >
          <span style={{ width: Math.min(100, (100 * used) / limit) + '%' }} />
        </div>
      )}
      {hasQuota && used >= 0.9 * limit && (
        <small className="settings-space-warning">
          {used >= limit ? 'Storage full' : fmtBytes(limit - used) + ' remaining'}
        </small>
      )}
    </>
  )
}

type Protection = 'checking' | 'off' | 'requesting' | 'on' | 'denied' | 'unavailable'
function manager() {
  try {
    return navigator.storage
  } catch {
    return undefined
  }
}

function ProtectionSetting() {
  const [status, set] = useState<Protection>('checking')
  const store = manager()
  useEffect(() => {
    if (!store?.persist || !window.isSecureContext) return set('unavailable')
    let active = true
    async function check() {
      try {
        const enabled = await store?.persisted?.()
        if (active) set(enabled ? 'on' : 'off')
      } catch {
        if (active) set('unavailable')
      }
    }
    void check()
    return () => {
      active = false
    }
  }, [store])
  async function request() {
    if (status !== 'off' && status !== 'denied') return
    set('requesting')
    try {
      // The browser may prompt. Request only inside a deliberate user action.
      set((await store?.persist()) ? 'on' : 'denied')
    } catch {
      set('denied')
    }
  }
  if (status === 'checking' || status === 'unavailable') return null
  return (
    <div className="settings-protection">
      <div role="status">
        <b>
          <ShieldCheck size={16} aria-hidden="true" />
          {status === 'on' ? 'Persistent storage enabled' : 'Persistent storage'}
        </b>
        <p>
          {status === 'on'
            ? 'Your browser will keep projects when space runs low. Clearing site data still removes them.'
            : status === 'denied'
              ? 'Your browser declined the request. Export important projects to keep a backup.'
              : 'Ask your browser to keep local projects when space runs low.'}
        </p>
      </div>
      {status === 'on' ? (
        <Check size={17} aria-hidden="true" />
      ) : (
        <button type="button" className="btn small" disabled={status === 'requesting'} onClick={request}>
          {status === 'requesting' ? 'Requesting…' : status === 'denied' ? 'Try again' : 'Protect projects'}
        </button>
      )}
    </div>
  )
}

type StorageProps = {
  library?: Library
  connecting: boolean
  locked: boolean
  unavailable: boolean
  refresh: () => void
  server: () => void
}

export function WorkspaceStorage({
  library,
  connecting,
  locked,
  unavailable,
  refresh,
  server,
}: StorageProps) {
  const cfg = useConfig()
  const [revision, update] = useState(0)
  const [estimate, set] = useState<StorageEstimate | null>()
  useEffect(() => {
    let active = true
    async function measure() {
      try {
        const result = await manager()?.estimate?.()
        if (active) set(result ?? null)
      } catch {
        if (active) set(null)
      }
    }
    void measure()
    return () => {
      active = false
    }
  }, [revision])
  const localUsage = estimate?.usage
  const serverAvailable = library && !unavailable && !locked
  return (
    <section className="settings-section" aria-label="Storage">
      <div className="settings-section-title">
        <h3>Storage</h3>
        <IconButton
          label="Refresh storage"
          disabled={connecting}
          onClick={() => {
            update(n => n + 1)
            if (!locked && !unavailable) refresh()
          }}
        >
          <RefreshCw size={15} className={connecting ? 'spin' : ''} />
        </IconButton>
      </div>
      <div className="settings-storage">
        <div>
          <b>
            <HardDrive size={16} aria-hidden="true" />
            {desktop ? 'App data' : 'This browser'}
          </b>
          {localUsage !== undefined && Number.isFinite(localUsage) && localUsage >= 0 ? (
            <Usage name="Local storage" used={localUsage} limit={estimate?.quota} />
          ) : (
            <p>{estimate === undefined ? 'Checking…' : 'Storage estimate unavailable'}</p>
          )}
          <small>{desktop ? 'Excludes original media files' : 'Estimated usage for this site'}</small>
        </div>
        <div>
          <b>
            <Cloud size={16} aria-hidden="true" />
            Server library
          </b>
          {serverAvailable ? (
            <>
              <Usage name="Server storage" used={library.used} limit={cfg.libraryLimit} />
              <small>Cloud projects and shared links</small>
            </>
          ) : connecting || (!locked && !unavailable) ? (
            <p>Checking…</p>
          ) : (
            <>
              <p>{locked ? 'Library locked' : 'Server unavailable'}</p>
              <button type="button" className="link" onClick={server}>
                Open server settings
              </button>
            </>
          )}
        </div>
      </div>
      {!desktop && <ProtectionSetting />}
    </section>
  )
}
