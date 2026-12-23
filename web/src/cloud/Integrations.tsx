import { useState, useEffect, useRef } from 'react'
import {
  Cloud,
  Plus,
  KeyRound,
  Trash2,
  ExternalLink,
  AudioLines,
  CircleCheck,
  HardDrive,
  Copy,
  Plug,
} from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { api, copy, desktop, href, message, niceDate, openBrowser, type Library } from '../platform'
import {
  Confirm,
  CopyField,
  Dialog,
  ErrorText,
  IconButton,
  PageLink,
  Select,
  Spinner,
  Toggle,
  useConfig,
  useToast,
} from '../ui'
import { autoTranscript, localAssistant } from './client'
import { mcpExample, mcpGuide } from './mcp'
import './cloud.css'
import './integrations.css'

type Key = {
  id: string
  label: string
  expires: number
  scope: 'upload' | 'read' | 'projects'
  lastUsed: number | null
}
type Profile = { id: string; nickname: string; connected: boolean; sharing: boolean }
type Status = {
  available: boolean
  connected: boolean
  sharing: boolean
  nickname?: string
  usageUrl: string
  selected?: string
  profiles: Profile[]
}
type AccountAction = 'signin' | 'switch' | 'signout'
const scopes = { upload: 'Publish captures', read: 'Read shared links', projects: 'Manage private projects' }

function Plan() {
  const [status, show] = useState<Status>()
  const [pending, wait] = useState<AccountAction>()
  const [issue, fail] = useState('')
  const [welcome, greet] = useState(false)
  const [usePlan, choose] = useState(localAssistant)
  const mounted = useRef(false)
  const gate = useRef<AccountAction | undefined>(undefined)
  function change(on: boolean) {
    try {
      if (on) localStorage.setItem('sc-assistant', 'chatgpt')
      else localStorage.removeItem('sc-assistant')
      window.dispatchEvent(new Event('stillcut-assistant'))
      choose(on)
      if (on && !localStorage.getItem('sc-chatgpt-welcome')) greet(true)
    } catch {
      fail('Allow local storage to save this preference.')
    }
  }
  async function refresh() {
    const result = await invoke<Status>('assistant_status')
    if (!mounted.current) return
    show(result)
    if (!result.sharing && localAssistant()) change(false)
  }
  function load() {
    fail('')
    void refresh().catch(e => {
      if (mounted.current) fail(message(e))
    })
  }
  useEffect(() => {
    mounted.current = true
    load()
    return () => {
      mounted.current = false
      if (gate.current === 'signin') void invoke('assistant_cancel').catch(() => {})
    }
  }, [])
  async function connect(profile?: string, disconnect = false) {
    if (gate.current) return
    const switching = profile && status?.profiles.some(p => p.id === profile && p.connected)
    const keepDisabled = switching && status?.connected && !usePlan
    gate.current = disconnect ? 'signout' : switching ? 'switch' : 'signin'
    fail('')
    wait(gate.current)
    if (disconnect) change(false)
    try {
      const data = await invoke<Status>(
        disconnect ? 'assistant_disconnect' : 'assistant_connect',
        disconnect ? {} : { profile },
      )
      if (!mounted.current) return
      show(data)
      if (!disconnect) change(data.sharing && !keepDisabled)
    } catch (e) {
      // Local logout can succeed even when OpenAI cannot confirm revocation.
      // Re-read the native store, keeping the original warning visible.
      if (disconnect && mounted.current) {
        show(undefined)
        await refresh().catch(() => {})
      }
      if (mounted.current) fail(message(e))
    } finally {
      gate.current = undefined
      if (mounted.current) wait(undefined)
    }
  }
  function acknowledge() {
    try {
      localStorage.setItem('sc-chatgpt-welcome', 'seen')
    } catch {
      fail('Allow local storage to remember this choice.')
    }
    greet(false)
  }
  const manage = (
    <button
      className="link"
      onClick={() => void invoke('assistant_manage_usage').catch(e => fail(message(e)))}
    >
      Manage usage <ExternalLink size={12} />
    </button>
  )
  return (
    <section className="integration-block">
      <h3>Use your ChatGPT plan</h3>
      <p>
        Find highlights with your eligible plan or credits. Only the timed text you review and your
        instructions go to OpenAI. Audio transcription is separate.
      </p>
      {!status && !issue && !pending && <Spinner />}
      {!status && issue && !pending && (
        <button className="link" onClick={load}>
          Check account again
        </button>
      )}
      {status?.connected && (
        <div className="connected-account">
          <span>
            <CircleCheck size={16} /> {status.nickname || 'ChatGPT'}
          </span>
          <button className="link" disabled={!!pending} onClick={() => connect(undefined, true)}>
            Sign out
          </button>
        </div>
      )}
      {status?.connected && !status.sharing && (
        <p>Sign-in succeeded. Your account has not enabled ChatGPT plan usage for Stillcut.</p>
      )}
      {status?.available && (!status.connected || !status.sharing) && (
        <button
          data-oai-siwc-button=""
          className="btn chatgpt-signin"
          disabled={!!pending}
          onClick={() => connect()}
        >
          {pending === 'signin' ? <Spinner /> : null}Continue with ChatGPT
        </button>
      )}
      {status?.connected && status.sharing && (
        <div className="integration-head">
          <span>{usePlan ? 'Using ChatGPT plan' : 'Use ChatGPT for highlights'}</span>
          <Toggle label="Use ChatGPT plan" checked={usePlan} disabled={!!pending} onChange={change} />
        </div>
      )}
      {status?.available && !!status.profiles?.length && (
        <div className="integration-head">
          <Select
            label="ChatGPT account"
            disabled={!!pending}
            value={status.selected || ''}
            options={[
              ...status.profiles.map(p => [p.id, p.nickname || 'ChatGPT account'] as [string, string]),
              ['new', 'Add account'],
            ]}
            onChange={id => void connect(id)}
          />
          {manage}
        </div>
      )}
      {pending === 'signin' && (
        <p role="status">
          Finish in your browser and return here.{' '}
          <button
            className="link"
            onClick={() => void invoke('assistant_cancel').catch(e => fail(message(e)))}
          >
            Cancel
          </button>
        </p>
      )}
      {pending === 'switch' && <p role="status">Switching accounts…</p>}
      {pending === 'signout' && <p role="status">Signing out…</p>}
      {status && !status.available && <p>Unlock your system credential store and reopen Stillcut.</p>}
      <ErrorText error={issue} />
      {welcome && (
        <Dialog title="You’re using your ChatGPT plan" onClose={acknowledge}>
          <div className="dialog-content">
            <p>
              Suggested cuts use your plan or credits. You can set limits for Stillcut in ChatGPT settings.
            </p>
            <div className="dialog-actions">
              {manage}
              <button className="btn primary" onClick={acknowledge}>
                Got it
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  )
}

function Keys({ device }: { device: string }) {
  const [keys, update] = useState<Key[]>()
  const [label, name] = useState('')
  const [scope, setScope] = useState<keyof typeof scopes>('upload')
  const [days, expire] = useState(30)
  const [busy, wait] = useState(false)
  const [issue, fail] = useState('')
  const [selected, remove] = useState<Key>()
  const [form, ask] = useState(false)
  const [token, reveal] = useState('')
  const toast = useToast()
  const load = () => api<Key[]>('/api/keys', 'GET', undefined, undefined, { device }).then(update)
  useEffect(() => {
    void load().catch(e => fail(message(e)))
  }, [device])
  async function create() {
    wait(true)
    fail('')
    try {
      const result = await api<{ token: string }>(
        '/api/keys',
        'POST',
        { label: label.trim(), scope, days },
        undefined,
        { device },
      )
      reveal(result.token)
      name('')
      ask(false)
      await load()
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="integration-block">
      <div className="integration-head">
        <h3>
          <KeyRound size={16} />
          API keys
        </h3>
        <button className="btn small" disabled={busy || form || !!token} onClick={() => ask(true)}>
          <Plus size={14} />
          New key
        </button>
      </div>
      <p>
        Connect an app or script with one permission. <PageLink path="/docs/api">Read the API guide</PageLink>
      </p>
      {form && (
        <form
          className="key-entry"
          onSubmit={e => {
            e.preventDefault()
            void create()
          }}
        >
          <label className="field">
            Key name
            <input
              autoFocus
              autoComplete="off"
              maxLength={60}
              value={label}
              onChange={e => name(e.target.value)}
              placeholder="My upload shortcut"
              required
            />
          </label>
          <div className="key-options">
            <label>
              Permission
              <Select
                label="Permission"
                value={scope}
                options={Object.entries(scopes) as [string, string][]}
                onChange={v => setScope(v as Key['scope'])}
              />
            </label>
            <label>
              Expires in
              <Select
                label="Expires in"
                value={days}
                options={[
                  [1, '1 day'],
                  [7, '7 days'],
                  [30, '30 days'],
                  [90, '90 days'],
                  [365, '1 year'],
                ]}
                onChange={v => expire(Number(v))}
              />
            </label>
          </div>
          {scope === 'projects' && (
            <p>This key can download original files, read transcripts, change edits and delete projects.</p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn small" disabled={busy} onClick={() => ask(false)}>
              Cancel
            </button>
            <button type="submit" className="btn small primary" disabled={!label.trim() || busy}>
              Create key
            </button>
          </div>
        </form>
      )}
      {token && (
        <div className="key-entry">
          <b>Save this key now</b>
          <p>You won’t see it again. Keep it private.</p>
          <CopyField url={token} label="Copy key" link={false} />
          <button className="btn small" onClick={() => reveal('')}>
            I’ve saved it
          </button>
        </div>
      )}
      {keys?.map(k => (
        <div key={k.id} className="integration-head key-item">
          <div>
            <b>{k.label}</b>
            <small>
              {scopes[k.scope]} · Expires {niceDate(k.expires)}
            </small>
          </div>
          <IconButton label={'Revoke ' + k.label} onClick={() => remove(k)}>
            <Trash2 size={16} />
          </IconButton>
        </div>
      ))}
      <ErrorText error={issue} />
      {selected && (
        <Confirm
          title="Revoke API key?"
          label="Revoke key"
          body={
            <>
              Apps using <strong>{selected.label}</strong> will lose access immediately.
            </>
          }
          onClose={() => remove(undefined)}
          onConfirm={async () => {
            await api('/api/keys/' + selected.id, 'DELETE', undefined, undefined, { device })
            if (token) reveal('')
            update(old => old?.filter(x => x.id !== selected.id))
            toast('Key revoked')
          }}
        />
      )}
    </section>
  )
}

function McpSetup() {
  const [open, show] = useState(false)
  const example = useRef<HTMLTextAreaElement>(null)
  const toast = useToast()
  function copyExample() {
    void copy(mcpExample)
      .then(() => toast('MCP config copied'))
      .catch(() => {
        example.current?.focus()
        example.current?.select()
        toast('Copy the selected example manually.', 'info')
      })
  }
  return (
    <section className="integration-block">
      <div className="integration-head">
        <h3>
          <Plug size={16} /> MCP editing
        </h3>
        <button type="button" className="btn small" onClick={() => show(true)}>
          Set up MCP
        </button>
      </div>
      <p>Preview trims, zooms and redactions from a local MCP client. Start in read-only mode.</p>
      {open && (
        <Dialog title="Set up MCP" onClose={() => show(false)} className="mcp-setup">
          <div className="dialog-content">
            <ol>
              <li>
                Keep the files in <code>tools/mcp</code> together. Use Node.js 22.12 or later.
              </li>
              <li>
                In Cloud projects, choose <b>Copy project ID</b>. Replace the example ID, server address and
                script path in your MCP client.
              </li>
              <li>
                Make a dedicated <b>Manage private projects</b> key. Pass it as <code>STILLCUT_MCP_KEY</code>{' '}
                through your client’s secret settings. Keep it out of the config and chat.
              </li>
            </ol>
            <textarea
              aria-label="MCP configuration example"
              ref={example}
              onFocus={e => e.currentTarget.select()}
              value={mcpExample}
              spellCheck={false}
              wrap="off"
              readOnly
            />
            <p>
              The key covers your library. The local server limits access to listed IDs. To allow changes, set{' '}
              <code>STILLCUT_MCP_WRITE</code> to <code>1</code> and reconnect. Review each edit or undo before
              approving.
            </p>
          </div>
          <div className="dialog-actions">
            <a
              className="link"
              href={mcpGuide}
              rel="noreferrer"
              target="_blank"
              onClick={
                desktop
                  ? e => {
                      e.preventDefault()
                      void openBrowser(mcpGuide)?.catch(e => toast(message(e), true))
                    }
                  : undefined
              }
            >
              Setup guide <ExternalLink size={13} />
            </a>
            <button type="button" className="btn primary" onClick={copyExample}>
              <Copy size={15} /> Copy MCP config
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}

export default function Integrations({ library, server }: { library?: Library; server: () => void }) {
  const cfg = useConfig()
  const direct = cfg.storage?.direct
  const device = library?.devices.find(x => x.current)?.id
  const provider = cfg.features?.transcript || 'off'
  const [auto, switchAuto] = useState(false)
  const [review, ask] = useState(false)
  const toast = useToast()
  useEffect(() => {
    switchAuto(!!device && autoTranscript(provider, href(), device))
  }, [provider, device])
  function change(enable: boolean) {
    try {
      if (enable && device) localStorage.setItem('sc-transcribe', JSON.stringify([provider, href(), device]))
      else localStorage.removeItem('sc-transcribe')
      switchAuto(enable)
    } catch {
      toast('Allow local storage to save this preference.', true)
    }
  }
  return (
    <div className="integrations">
      <section className="integration-block">
        <div className="integration-head">
          <h3>{direct ? <Cloud size={17} /> : <HardDrive size={17} />}Storage</h3>
          <button className="link" onClick={server}>
            Change server
          </button>
        </div>
        <p>
          {direct
            ? 'Direct to your configured bucket. Files are processed by your server before sharing.'
            : 'This server stores files on its own disk. Configure a private R2 or S3 bucket on the server for direct uploads.'}
        </p>
        <PageLink path="/docs/storage" className="link">
          Set up Cloudflare R2 <ExternalLink size={12} />
        </PageLink>
      </section>
      {desktop && <Plan />}
      <section className="integration-block">
        <div className="integration-head">
          <h3>
            <AudioLines size={17} />
            Transcription and clips
          </h3>
          <PageLink className="link" path="/docs/ai">
            Setup guide
          </PageLink>
        </div>
        <p>
          {provider === 'off'
            ? 'Transcription is off on this server. You can import subtitles in Clips.'
            : provider === 'whisper'
              ? 'Whisper runs on your server.'
              : 'The server uses OpenAI’s audio API. The operator’s API account is billed.'}
        </p>
        {provider !== 'off' && device && (
          <div className="integration-head">
            <span>Transcribe new cloud recordings</span>
            <Toggle
              label="Transcribe new cloud recordings"
              checked={auto}
              onChange={enabled => (enabled ? ask(true) : change(false))}
            />
          </div>
        )}
        <p>
          {cfg.features?.plan === 'ollama'
            ? 'Ollama can suggest cuts on your server.'
            : cfg.features?.plan === 'openai'
              ? 'The server can send reviewed text to OpenAI for suggested cuts.'
              : 'Server suggestions are off.'}
          {!desktop ? ' Connect an eligible ChatGPT plan in the desktop app.' : ''}
        </p>
        {review && (
          <Confirm
            title="Transcribe new recordings?"
            label="Enable transcription"
            body={
              <>
                When you first save a recording to this cloud library, all original audio, including muted and
                trimmed sections, will be processed{' '}
                {provider === 'whisper'
                  ? 'by Whisper on this server'
                  : 'by OpenAI using the operator’s paid API account'}
                . The transcript stays with the private project.
              </>
            }
            danger={false}
            onClose={() => ask(false)}
            onConfirm={async () => change(true)}
          />
        )}
      </section>
      <McpSetup />
      {device ? (
        <Keys key={device} device={device} />
      ) : (
        <button className="btn" onClick={server}>
          Connect a library to manage API keys
        </button>
      )}
    </div>
  )
}
