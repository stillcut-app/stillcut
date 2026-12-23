import { useEffect, useState } from 'react'
import { sample } from '../sample'
import { Studio } from '../studio/Studio'
import { message } from '../platform'
import { persist, readPrefs, type Work } from '../projects'
import { Publish, type Publishing } from '../Publish'
import { Spinner, useToast, useConfig } from '../ui'
import '../workspace.css'

export default function Demo() {
  const [work, load] = useState<Work>()
  const [error, setError] = useState('')
  const [publisher, offer] = useState<Publishing>()
  const toast = useToast()
  const cfg = useConfig()
  useEffect(() => {
    let active = true
    sample()
      .then(w => {
        if (active) load(w)
      })
      .catch(e => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [])
  async function expand(next: Work) {
    try {
      if (cfg.webOrigin && cfg.webOrigin !== location.origin) {
        const origin = cfg.webOrigin
        const nonce = crypto.randomUUID()
        const other = window.open(origin + '/app?import=sample#' + nonce, '_blank')
        if (!other) throw new Error('Allow a new tab to open your project on the dashboard.')
        const stop = () => {
          clearTimeout(timer)
          window.removeEventListener('message', reply)
        }
        const reply = (e: MessageEvent) => {
          if (e.origin !== origin || e.source !== other || e.data?.nonce !== nonce) return
          if (e.data.type === 'stillcut-sample-ready') {
            const { doc, mode, cursor, title } = next
            other.postMessage({ type: 'stillcut-sample', nonce, title, edits: { doc, mode, cursor } }, origin)
          } else if (e.data.type === 'stillcut-sample-saved') stop()
        }
        const timer = window.setTimeout(() => {
          stop()
          toast('The dashboard didn’t receive your sample. Your edits are still here.', true)
        }, 30000)
        window.addEventListener('message', reply)
        return
      }
      await persist(next)
      location.assign('/app?project=' + next.id)
    } catch (e) {
      toast(message(e), true)
    }
  }
  if (error)
    return (
      <div className="demoload">
        <p>{error}</p>
        <a href="/app" className="btn primary">
          Open app
        </a>
      </div>
    )
  if (!work)
    return (
      <div className="demoload">
        <Spinner />
      </div>
    )
  return (
    <>
      <Studio
        embedded
        work={work}
        done={() => location.assign('/app')}
        expand={expand}
        destroy={() => {}}
        share={(source, title, video) => offer({ source, title, video, instant: false })}
      />
      {publisher && (
        <Publish
          job={publisher}
          prefs={readPrefs()}
          connected={false}
          complete={() => {}}
          close={() => offer(undefined)}
          settings={() => location.assign('/app/settings')}
        />
      )}
    </>
  )
}
