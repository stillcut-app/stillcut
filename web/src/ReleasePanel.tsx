import { useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ChevronLeft, ShieldCheck } from 'lucide-react'
import { version } from './site/catalog'
import { ReleaseNotes } from './ReleaseNotes'
import { desktop, message } from './platform'
import type { UpdateState } from './updater'
import type { Preferences } from './projects'
import { Toggle, ErrorText } from './ui'

type Props = {
  back: () => void
  working: (v: boolean) => void
  prefs: Preferences
  change: (p: Partial<Preferences>) => void
  update: UpdateState
}
export default function ReleasePanel({ back, working, prefs, change, update }: Props) {
  const [confirm, review] = useState(false)
  const [progress, set] = useState<number>()
  const [error, fail] = useState('')
  const busy = progress !== undefined
  async function install() {
    if (busy || !update.version) return
    const channel = new Channel<number>()
    channel.onmessage = set
    working(true)
    set(0)
    fail('')
    try {
      await invoke('update_install', { version: update.version, progress: channel })
    } catch (e) {
      fail(message(e))
      set(undefined)
      working(false)
      review(false)
      void update.check()
    }
  }
  return (
    <div className="release-panel">
      <button className="link" disabled={busy} onClick={back}>
        <ChevronLeft size={15} /> Settings
      </button>
      {desktop && (
        <>
          <div className="rn-current">
            <img src="/stillcut.svg" alt="" width="40" height="40" />
            <div>
              <b>Stillcut {version}</b>
              <small aria-live="polite">
                {busy
                  ? progress === 99
                    ? 'Verifying and installing…'
                    : progress === 100
                      ? 'Restarting…'
                      : 'Downloading · ' + progress + '%'
                  : update.checking
                    ? 'Checking GitHub…'
                    : update.version
                      ? 'Version ' + update.version + ' available'
                      : update.checked
                        ? 'You’re up to date'
                        : 'Desktop app'}
              </small>
            </div>
            {!busy &&
              !confirm &&
              (update.version ? (
                <button className="btn primary small" onClick={() => review(true)}>
                  Review update
                </button>
              ) : (
                <button className="btn small" disabled={update.checking} onClick={() => void update.check()}>
                  Check now
                </button>
              ))}
          </div>
          {busy && <progress value={progress} max={100} aria-label="Download progress" />}
          {confirm && !busy && (
            <div className="rn-confirm">
              <b>
                <ShieldCheck size={17} /> Install {update.version} and restart?
              </b>
              <p>
                Save your changes first. Stillcut will verify the downloaded installer. Your system may ask
                you to approve installation.
              </p>
              <div>
                <button className="btn small" onClick={() => review(false)}>
                  Cancel
                </button>
                <button className="btn primary small" onClick={() => void install()}>
                  Install and restart
                </button>
              </div>
            </div>
          )}
          <ErrorText error={error || update.problem || ''} />
          <div className="setting-row">
            <div>
              <b>Check for updates automatically</b>
              <small>Check GitHub Releases on launch and twice a day. You choose when to install.</small>
            </div>
            <Toggle
              label="Check for updates automatically"
              checked={!!prefs.updates}
              disabled={busy}
              onChange={updates => change({ updates })}
            />
          </div>
        </>
      )}
      <ReleaseNotes />
    </div>
  )
}
