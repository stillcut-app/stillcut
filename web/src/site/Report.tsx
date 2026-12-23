import { useState, useEffect, useRef } from 'react'
import { CircleCheck } from '../icons'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { api, message } from '../platform'
import { ErrorText, Select, Spinner, useConfig } from '../ui'
const valid = /^[\w-]{22}$/
export default function Report() {
  const cfg = useConfig()
  const link = useRef<HTMLInputElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('item') || ''
    if (valid.test(id) && link.current && !link.current.value)
      link.current.value = location.origin + '/s/' + id
    setReady(true)
  }, [])
  const [reason, choose] = useState('privacy')
  const [error, fail] = useState(''),
    [receipt, show] = useState('')
  const [busy, working] = useState(false)
  async function submit(form: HTMLFormElement) {
    if (!ready || busy) return
    const fields = new FormData(form)
    const read = (key: string) => String(fields.get(key) ?? '').trim()
    working(true)
    fail('')
    try {
      let item = read('item')
      if (!valid.test(item)) {
        let u: URL
        try {
          u = new URL(item)
        } catch {
          throw new Error('Paste a Stillcut link from this server.')
        }
        const path = u.pathname.match(
          /^\/(?:s\/([\w-]{22})|m\/([\w-]{22})\/(?:clip\.mp4|shot\.png|preview\.jpg))\/?$/,
        )
        if (!path || ![location.origin, cfg.origin].includes(u.origin))
          throw new Error('Check the link. You can report only captures from this server.')
        item = path[1] || path[2]
      }
      const answer = await api<{ receipt: string }>('/api/reports', 'POST', {
        item,
        reason,
        detail: read('detail'),
        email: read('email'),
      })
      show(answer.receipt)
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  return (
    <article className="site-doc">
      {receipt ? (
        <>
          <CircleCheck size={42} className="report-success" />
          <h1>Report received</h1>
          <p>
            Your reference is <strong>{receipt}</strong>. Save it if you need to follow up with the operator.
          </p>
          <a className="btn" href="/">
            Back home
          </a>
        </>
      ) : (
        <>
          <h1>Report a capture</h1>
          <p>
            Send a private report to the operator of this server. Reports are reviewed by the operator. They
            don’t remove a link automatically.
          </p>
          <form
            className="report-form"
            method="post"
            onSubmit={e => {
              e.preventDefault()
              void submit(e.currentTarget)
            }}
          >
            <label className="field">
              Share link or capture ID
              <Input
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                required
                className="textbox"
                ref={link}
                name="item"
                placeholder={cfg.origin + '/s/…'}
              />
            </label>
            <div className="field">
              Reason
              <Select
                label="Reason"
                value={reason}
                onChange={choose}
                options={[
                  ['privacy', 'Personal information or lack of consent'],
                  ['copyright', 'Copyright or intellectual property'],
                  ['abuse', 'Harassment or harmful feedback'],
                  ['safety', 'Safety or exploitation'],
                  ['illegal', 'Illegal content'],
                  ['spam', 'Spam or scams'],
                  ['other', 'Other'],
                ]}
              />
            </div>
            <label className="field">
              What happened?
              <textarea
                rows={5}
                className="textbox"
                placeholder="Describe the issue and where it appears. Avoid sensitive details."
                required
                minLength={5}
                maxLength={2000}
                name="detail"
              />
            </label>
            <label className="field">
              Contact email (optional)
              <Input type="email" autoComplete="email" maxLength={254} className="textbox" name="email" />
            </label>
            <small className="sub">
              Reports go to {cfg.operator}. The operator may contact you if you leave an address.{' '}
              <a href="/privacy">Privacy policy</a>
            </small>
            <ErrorText error={error} />
            <Button size="lg" className="btn primary large" type="submit" disabled={!ready || busy}>
              {busy && <Spinner size={16} />}Send report
            </Button>
          </form>
        </>
      )}
    </article>
  )
}
