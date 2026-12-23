import { useState,useEffect } from 'react'
import { CircleCheck } from 'lucide-react'
import { api, message } from '../platform'
import { ErrorText, Select, Spinner, useConfig } from '../ui'
const valid = /^[\w-]{22}$/
export default function Report() {
  const cfg = useConfig()
  const [url, setUrl] = useState('')
  useEffect(()=>{
    const id = new URLSearchParams(location.search).get('item') || ''
    if(valid.test(id))setUrl(location.origin + '/s/' + id)
  },[])
  const [reason, choose] = useState('privacy'),
    [detail, explain] = useState(''),
    [email, contact] = useState('')
  const [error, fail] = useState(''),
    [receipt, show] = useState('')
  const [busy, working] = useState(false)
  async function submit() {
    if (busy) return
    working(true)
    fail('')
    try {
      let item = url.trim()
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
        detail: detail.trim(),
        email: email.trim(),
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
            onSubmit={e => {
              e.preventDefault()
              void submit()
            }}
          >
            <label className="field">
              Share link or capture ID
              <input
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                required
                className="textbox"
                value={url}
                onChange={e => setUrl(e.target.value)}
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
                value={detail}
                onChange={e => explain(e.target.value)}
              />
            </label>
            <label className="field">
              Contact email (optional)
              <input
                type="email"
                autoComplete="email"
                maxLength={254}
                className="textbox"
                value={email}
                onChange={e => contact(e.target.value)}
              />
            </label>
            <small className="sub">
              Reports go to {cfg.operator}. The operator may contact you if you leave an address.{' '}
              <a href="/privacy">Privacy policy</a>
            </small>
            <ErrorText error={error} />
            <button className="btn primary large" type="submit" disabled={busy}>
              {busy && <Spinner size={16} />}Send report
            </button>
          </form>
        </>
      )}
    </article>
  )
}
