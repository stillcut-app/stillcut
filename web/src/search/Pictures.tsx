import { useEffect, useState } from 'react'
import { ArrowUpRight, ImageOff } from 'lucide-react'
import { type Saved } from '../projects'
import { Dialog, ErrorText, Spinner } from '../ui'
import { fmtTime, message, niceDate } from '../platform'
import { similar } from './compare'
import './pictures.css'

export default function Pictures({
  sample,
  projects,
  close,
  choose,
}: {
  sample: Saved
  projects: Saved[]
  close: () => void
  choose: (id: string) => void
}) {
  const [results, show] = useState<Saved[]>()
  const [count, update] = useState(0)
  const [error, fail] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void similar(sample, projects, abort.signal, update)
      .then(list => {
        if (!abort.signal.aborted) show(list)
      })
      .catch(e => {
        if (!abort.signal.aborted) fail(message(e))
      })
    return () => abort.abort()
  }, [sample, projects])
  return (
    <Dialog title="Similar projects" onClose={close} className="sc-similar">
      <div className="sp-source">
        <img src={sample.thumb} alt="" />
        <div>
          <strong>{sample.title}</strong>
          <p>Closest by color and layout on this device.</p>
        </div>
      </div>
      <ErrorText error={error} />
      {!results && !error && (
        <div role="status">
          <Spinner />
          Checking previews… {count > 0 ? count : ''}
        </div>
      )}
      {results && !results.length && (
        <div role="status">
          <ImageOff />
          No other projects have previews yet.
        </div>
      )}
      {results && (
        <div className="sp-results">
          {results.map(item => (
            <button
              type="button"
              key={item.id}
              onClick={() => choose(item.id)}
              aria-label={'Open ' + item.title}
            >
              <span>
                <img src={item.thumb} loading="lazy" decoding="async" alt="" />
                {!!item.seconds && <small>{fmtTime(item.seconds)}</small>}
              </span>
              <b>{item.title}</b>
              <span>
                {niceDate(item.updated)}
                <ArrowUpRight size={14} />
              </span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  )
}
