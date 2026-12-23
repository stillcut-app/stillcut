import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  Link2,
  MonitorSmartphone,
  PanelsTopLeft,
  Plug,
  RefreshCcw,
  Server,
  Trash2,
  Unlink,
} from './icons'
import {
  api,
  connect,
  desktop,
  fmtBytes,
  href,
  linkDevice,
  localServer,
  message,
  niceDate,
  type Config,
  type Device,
  type Library,
} from './platform'
import {
  Confirm,
  CopyField,
  Dialog,
  ErrorText,
  Expiry,
  IconButton,
  Options,
  PageLink,
  Spinner,
  Toggle,
  useConfig,
  useShortcuts,
  useToast,
} from './ui'
import type { Preferences } from './projects'
import { version } from './site/catalog'
import type { UpdateState } from './updater'
import { LibraryDisplay, WorkspaceStorage } from './dashboard/WorkspaceSettings'
import './dashboard/settings.css'
const ReleasePanel = lazy(() => import('./ReleasePanel'))
const DefaultsPanel = lazy(() => import('./capture/DefaultsPanel'))
const ShortcutEditor = lazy(() => import('./ShortcutEditor'))
const Integrations = lazy(() => import('./cloud/Integrations'))
interface Props {
  update: UpdateState
  integrations?: boolean
  close: () => void
  reviewSetup?: () => void
  prefs: Preferences
  change: (p: Partial<Preferences>) => void
  toggleAuto: (enabled: boolean) => void
  library?: Library
  locked: boolean
  refresh: () => Promise<Config | null>
  refreshLibrary: (accessKey?: string) => Promise<Library | null>
  error: string
  setLibrary: (v: Library | undefined) => void
  connecting: boolean
}
function Row({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <b>{title}</b>
        {desc && <small>{desc}</small>}
      </div>
      {children}
    </div>
  )
}
type Tab = 'general' | 'server' | 'devices' | 'integrations'
type Detail = 'updates' | 'keys' | 'capture'
export function Settings({
  update,
  close,
  integrations,
  reviewSetup,
  prefs,
  change,
  toggleAuto,
  library,
  locked,
  refresh,
  refreshLibrary,
  error,
  setLibrary,
  connecting,
}: Props) {
  const cfg = useConfig(),
    toast = useToast()
  const shortcuts = useShortcuts()
  const [detail, open] = useState<Detail>()
  const rows = useRef<HTMLDivElement>(null)
  const back = useRef<{ trigger: Detail; top: number } | null>(null)
  function showDetail(trigger: Detail) {
    back.current = { trigger, top: rows.current?.scrollTop ?? 0 }
    open(trigger)
  }
  const returnToSettings = () => open(undefined)
  useLayoutEffect(() => {
    // These panels replace the dialog contents. Restore the user's place
    // and keyboard focus when coming back, including after pressing Escape.
    if (detail) return
    const pane = rows.current
    if (!pane) return
    if (back.current) {
      pane.scrollTop = back.current.top
      pane.parentElement
        ?.querySelector<HTMLButtonElement>('[data-setting="' + back.current.trigger + '"]')
        ?.focus()
      back.current = null
    }
  }, [detail])
  const [tab, go] = useState<Tab>(
    integrations ? 'integrations' : (error || locked) && desktop ? 'server' : 'general',
  )
  const [origin, server] = useState(href())
  const [key, access] = useState(''),
    [code, enter] = useState(''),
    [fail, setError] = useState('')
  const [pairing, pair] = useState<{ code: string; expires: number }>()
  const [busy, working] = useState(false),
    [remove, setRemove] = useState<Device | 'all'>()
  const [connected, confirmServer] = useState(false)
  const pairRef = useRef(false)
  useEffect(() => {
    if (!pairing) return
    const handle = window.setTimeout(
      () => {
        pairRef.current = false
        pair(undefined)
      },
      Math.max(1, pairing.expires * 1000 - Date.now()),
    )
    return () => clearTimeout(handle)
  }, [pairing])
  useEffect(
    () => () => {
      if (pairRef.current) void api('/api/pair/cancel', 'POST').catch(() => undefined)
    },
    [],
  )
  useEffect(() => {
    if (connected) setError('')
  }, [connected])
  const isLocked = busy || connecting
  async function act(run: () => Promise<void>) {
    if (busy) return
    working(true)
    setError('')
    try {
      await run()
    } catch (e) {
      setError(message(e))
    } finally {
      working(false)
    }
  }
  async function finishPairing() {
    if (!pairRef.current) return
    await api('/api/pair/cancel', 'POST')
    pairRef.current = false
    pair(undefined)
  }
  async function switchServer() {
    if (isLocked) return
    setError('')
    working(true)
    try {
      const previous = href()
      if (desktop) {
        if (origin.trim().replace(/\/+$/, '') !== previous) await finishPairing()
        await connect(origin)
        server(href())
        if (previous !== href()) {
          setLibrary(undefined)
          access('')
          enter('')
          toggleAuto(false)
        }
      }
      const c = await refresh()
      if (!c) throw new Error('Can’t reach the server. Check the URL and your connection.')
      confirmServer(true)
      await refreshLibrary(previous === href() ? key : '')
    } catch (e) {
      setError(message(e))
      confirmServer(false)
    } finally {
      working(false)
    }
  }
  async function unlink() {
    if (!remove) return
    if (remove === 'all') {
      toggleAuto(false)
      await api('/api/library', 'DELETE')
      pairRef.current = false
      setLibrary(undefined)
      toast('Shared library deleted')
      close()
    } else {
      if (remove.current) toggleAuto(false)
      const answer = await api<{ disconnected: boolean }>('/api/devices/' + remove.id, 'DELETE')
      pairRef.current = false
      pair(undefined)
      if (answer.disconnected) {
        setLibrary(undefined)
        if (!remove.current) toggleAuto(false)
        close()
      } else await refreshLibrary()
      toast('Device disconnected')
    }
  }
  if (detail === 'keys')
    return (
      <Dialog
        title="Keyboard shortcuts"
        onClose={returnToSettings}
        locked={busy}
        className="settings-modal shortcut-modal"
      >
        <Suspense fallback={<Spinner />}>
          <ShortcutEditor close={returnToSettings} busy={busy} working={working} />
        </Suspense>
      </Dialog>
    )
  if (detail === 'capture')
    return (
      <Dialog title="Capture defaults" onClose={returnToSettings} className="settings-modal">
        <Suspense fallback={<Spinner />}>
          <DefaultsPanel
            initial={prefs.captureDefaults}
            close={returnToSettings}
            save={captureDefaults => {
              change({ captureDefaults })
              returnToSettings()
            }}
          />
        </Suspense>
      </Dialog>
    )
  if (detail === 'updates')
    return (
      <Dialog title="Updates" onClose={close} locked={busy} className="settings-modal">
        <Suspense fallback={<Spinner />}>
          <ReleasePanel
            back={returnToSettings}
            working={working}
            prefs={prefs}
            change={change}
            update={update}
          />
        </Suspense>
      </Dialog>
    )
  return (
    <Dialog title="Settings" onClose={close} locked={busy} className="settings-modal settings-panel">
      <Options<Tab>
        label="Settings"
        className="settings-nav"
        options={[
          {
            id: 'general',
            content: (
              <>
                <PanelsTopLeft size={16} aria-hidden="true" />
                General
              </>
            ),
          },
          {
            id: 'server',
            content: (
              <>
                <Server size={16} aria-hidden="true" />
                Server
              </>
            ),
          },
          {
            id: 'devices',
            content: (
              <>
                <MonitorSmartphone size={16} aria-hidden="true" />
                Devices
              </>
            ),
          },
          {
            id: 'integrations',
            content: (
              <>
                <Plug size={16} aria-hidden="true" />
                Integrations
              </>
            ),
          },
        ]}
        value={tab}
        onChange={v => {
          go(v)
          setError('')
        }}
      />
      <div ref={rows} className="settings-rows" key={tab}>
        {tab === 'integrations' && (
          <Suspense fallback={<Spinner />}>
            <Integrations library={library} server={() => go('server')} />
          </Suspense>
        )}
        {tab === 'general' && (
          <>
            <LibraryDisplay theme={prefs.theme} setTheme={theme => change({ theme })} />
            <WorkspaceStorage
              library={library}
              connecting={isLocked}
              locked={locked}
              unavailable={!!error}
              refresh={() => void refreshLibrary()}
              server={() => go('server')}
            />
            <section className="settings-section" aria-label="Capture">
              <h3>Capture</h3>
              {reviewSetup && (
                <Row title="Capture permissions" desc="Check screen, microphone and camera access.">
                  <button className="btn small" onClick={reviewSetup} disabled={busy}>
                    Review setup
                  </button>
                </Row>
              )}
              <Row title="After capture" desc="Look, watermark, name and tags.">
                <button
                  type="button"
                  data-setting="capture"
                  className="btn"
                  onClick={() => showDetail('capture')}
                >
                  Customize
                </button>
              </Row>
              {desktop ? (
                <Row
                  title="Keyboard shortcuts"
                  desc={
                    shortcuts && !Object.values(shortcuts).some(key => key.binding)
                      ? 'All shortcuts are off.'
                      : shortcuts && Object.values(shortcuts).some(key => key.binding && !key.global)
                        ? 'Some shortcuts need Stillcut in front.'
                        : 'Screenshots, recording and replay.'
                  }
                >
                  <button
                    type="button"
                    className="btn small"
                    data-setting="keys"
                    aria-label="Edit keyboard shortcuts"
                    onClick={() => showDetail('keys')}
                    disabled={busy}
                  >
                    Edit
                  </button>
                </Row>
              ) : (
                <Row title="Desktop shortcuts" desc="Capture from other apps using a global shortcut.">
                  <PageLink path="/download" className="btn small">
                    Downloads
                  </PageLink>
                </Row>
              )}
            </section>
            <section className="settings-section" aria-label="Sharing">
              <h3>Sharing</h3>
              <Row title="Auto-upload" desc="Upload captures before editing and copy a link.">
                <Toggle label="Auto-upload" checked={prefs.auto} onChange={toggleAuto} disabled={busy} />
              </Row>
              <Row
                title="Keep a local project"
                desc="Save every auto-upload locally. Edited recordings are always saved."
              >
                <Toggle
                  label="Keep a local project"
                  checked={prefs.saveLocal}
                  onChange={saveLocal => change({ saveLocal })}
                />
              </Row>
              <Row title="Default link expiry">
                <Expiry label="Default link expiry" value={prefs.ttl} onChange={ttl => change({ ttl })} />
              </Row>
              <Row title="Copy direct file link" desc="Use a PNG or MP4 URL for chat playback.">
                <Toggle
                  label="Copy direct link"
                  checked={prefs.direct}
                  onChange={direct => change({ direct })}
                />
              </Row>
            </section>
          </>
        )}
        {tab === 'server' && (
          <>
            <div className="settings-detail">
              <h3>Connection</h3>
              {desktop ? (
                <form
                  onSubmit={e => {
                    e.preventDefault()
                    void switchServer()
                  }}
                >
                  <label className="field">
                    Stillcut server
                    <input
                      type="url"
                      required
                      minLength={8}
                      className="textbox"
                      value={origin}
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      onChange={e => {
                        server(e.target.value)
                        confirmServer(false)
                      }}
                    />
                  </label>
                  <p>Only connect to a server you trust. Changing servers turns off auto-upload.</p>
                  <button type="submit" className="btn" disabled={isLocked}>
                    {isLocked && <Spinner size={15} />}
                    {connected ? 'Connected' : 'Connect'}
                  </button>
                </form>
              ) : (
                <Row title="Connected address" desc={href()}>
                  <IconButton label="Check server" disabled={isLocked} onClick={() => switchServer()}>
                    <RefreshCcw size={16} className={isLocked ? 'spin' : ''} />
                  </IconButton>
                </Row>
              )}
              {localServer() && (
                <div className="note-box warn">
                  This address works locally. Connect to an HTTPS server before sharing in Discord.
                </div>
              )}
              {locked && (
                <form
                  onSubmit={e => {
                    e.preventDefault()
                    void act(async () => {
                      if (await refreshLibrary(key)) {
                        access('')
                        toast('Library unlocked')
                      }
                    })
                  }}
                >
                  <label className="field">
                    Upload key
                    <input
                      type="password"
                      className="textbox"
                      required
                      autoComplete="off"
                      value={key}
                      onChange={e => access(e.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn primary" disabled={isLocked}>
                    Unlock library
                  </button>
                </form>
              )}
              <ErrorText error={error} />
              {library && (
                <div className="server-state">
                  <Check size={16} />
                  Your library has {library.items.length} shared{' '}
                  {library.items.length === 1 ? 'capture' : 'captures'}.
                </div>
              )}
            </div>
            {!error && cfg.limit > 0 && cfg.seconds > 0 && cfg.libraryLimit > 0 && (
              <section className="settings-section settings-limits" aria-label="Server limits">
                <h3>Server limits</h3>
                <dl>
                  <div>
                    <dt>Per upload</dt>
                    <dd>{fmtBytes(cfg.limit)}</dd>
                  </div>
                  <div>
                    <dt>Video length</dt>
                    <dd>{cfg.seconds % 60 ? cfg.seconds + ' sec' : cfg.seconds / 60 + ' min'}</dd>
                  </div>
                  <div>
                    <dt>Library total</dt>
                    <dd>{fmtBytes(cfg.libraryLimit)}</dd>
                  </div>
                </dl>
              </section>
            )}
            {library && (
              <Row title="Delete shared library" desc="Remove cloud projects, shared links and API keys.">
                <IconButton
                  label="Delete shared library"
                  className="danger"
                  disabled={isLocked}
                  onClick={() => setRemove('all')}
                >
                  <Trash2 size={17} />
                </IconButton>
              </Row>
            )}
          </>
        )}
        {tab === 'devices' && (
          <>
            <div className="settings-detail">
              <h3>Pair a device</h3>
              <p>
                Pair devices to edit cloud projects and manage shared links. Keep a second device linked
                before clearing browser data.
              </p>
              {library && !pairing && (
                <button
                  className="btn"
                  disabled={isLocked}
                  onClick={() =>
                    act(async () => {
                      const result = await api<{ code: string; expires: number }>('/api/pair', 'POST')
                      pairRef.current = true
                      pair(result)
                    })
                  }
                >
                  <Link2 size={16} />
                  Create pairing code
                </button>
              )}
              {pairing && (
                <div className="dialog-content">
                  <CopyField url={pairing.code} label="Copy code" link={false} />
                  <p>
                    This one-use code gives full access to cloud projects, API keys and shared links. Enter it
                    on your other device before {new Date(pairing.expires * 1000).toLocaleTimeString()}.
                    Closing settings cancels it.
                  </p>
                  <button
                    className="link"
                    disabled={isLocked}
                    onClick={() =>
                      act(async () => {
                        await finishPairing()
                        await refreshLibrary()
                      })
                    }
                  >
                    Finish pairing
                  </button>
                </div>
              )}
              {!pairing && (
                <form
                  onSubmit={e => {
                    e.preventDefault()
                    void act(async () => {
                      const l = await linkDevice(code)
                      toggleAuto(false)
                      setLibrary(l)
                      enter('')
                      await refreshLibrary()
                      toast(prefs.auto ? 'Device linked. Auto-upload is off.' : 'Device linked')
                    })
                  }}
                >
                  <label className="field">
                    Code from another device
                    <input
                      type="text"
                      className="textbox"
                      placeholder="Enter pairing code"
                      autoCorrect="off"
                      spellCheck="false"
                      autoCapitalize="off"
                      required
                      maxLength={24}
                      value={code}
                      onChange={e => enter(e.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn primary" disabled={!code || isLocked}>
                    Link this device
                  </button>
                </form>
              )}
            </div>
            {library?.devices.map(d => (
              <Row
                key={d.id}
                title={d.name + (d.current ? ' (current)' : '')}
                desc={'Connected ' + niceDate(d.created)}
              >
                {library.devices.length > 1 && (
                  <IconButton label={'Unlink ' + d.name} disabled={isLocked} onClick={() => setRemove(d)}>
                    <Unlink size={16} />
                  </IconButton>
                )}
              </Row>
            ))}
          </>
        )}
      </div>
      <ErrorText error={fail} />
      <div className="settings-foot">
        <button
          type="button"
          data-setting="updates"
          className="settings-news"
          onClick={() => showDetail('updates')}
          disabled={busy}
        >
          Stillcut {desktop ? version : cfg.version}
          <b>{update.version ? 'Update available' : 'What’s new'}</b>
        </button>
        <PageLink path="/help">Help</PageLink>
        <PageLink path="/privacy">Privacy</PageLink>
        <PageLink path="/terms">Terms</PageLink>
      </div>
      {remove && (
        <Confirm
          title={remove === 'all' ? 'Delete all shared captures?' : 'Disconnect this device?'}
          label={remove === 'all' ? 'Delete library' : 'Disconnect'}
          body={
            remove === 'all'
              ? 'This permanently deletes every cloud project and shared link, revokes API keys and disconnects all devices. Local projects stay on your devices.'
              : 'This device will lose control of shared files until you pair it again. Its local projects stay on the device.'
          }
          onClose={() => setRemove(undefined)}
          onConfirm={unlink}
        />
      )}
    </Dialog>
  )
}
