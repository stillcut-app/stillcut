import { useState } from 'react'
import { Copy } from 'lucide-react'
import { copy } from '../platform'
import { Dialog, IconButton, useToast } from '../ui'

/** Only explicitly cloud-linked projects have an ID usable by the private API. */
export function ProjectId({ id, title, disabled }: { id: string; title?: string; disabled?: boolean }) {
  const [manual, show] = useState(false)
  const toast = useToast()
  if (!/^[\w-]{22}$/.test(id)) return null
  const copyId = () => {
    void copy(id)
      .then(() => toast('Project ID copied'))
      .catch(() => show(true))
  }
  return (
    <>
      {title === undefined ? (
        <button type="button" className="btn small" disabled={disabled} onClick={copyId}>
          <Copy size={15} /> Copy project ID
        </button>
      ) : (
        <IconButton label={'Copy project ID for ' + title} title="Copy project ID" onClick={copyId}>
          <Copy size={16} />
        </IconButton>
      )}
      {manual && (
        <Dialog title="Cloud project ID" onClose={() => show(false)}>
          <div className="dialog-content">
            <p className="sub">Clipboard access is unavailable. Select and copy the ID below.</p>
            <input
              autoFocus
              readOnly
              className="textbox"
              aria-label="Project ID"
              value={id}
              onFocus={e => e.currentTarget.select()}
            />
          </div>
        </Dialog>
      )}
    </>
  )
}
