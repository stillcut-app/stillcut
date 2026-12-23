import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Options, Toggle, Expiry, Dialog } from '../web/src/ui'
import '../web/src/workspace.css'
export default { title: 'Controls/Sharing', parameters: { layout: 'centered' } } satisfies Meta
function Sharing() {
  const [choice, select] = useState<'page' | 'file'>('page')
  const [feedback, change] = useState(false)
  const [ttl, expiry] = useState(0)
  const [open, show] = useState(false)
  return (
    <div
      className="dialog-content"
      style={{ padding: 24, width: 'min(370px,98vw)', borderRadius: 18, background: 'var(--card)' }}
    >
      <Options<'page' | 'file'>
        label="Link type"
        options={[
          { id: 'page', content: 'Preview page' },
          { id: 'file', content: 'Direct MP4' },
        ]}
        value={choice}
        onChange={select}
      />
      <div className="link-row">
        Expires after <Expiry value={ttl} onChange={expiry} />
      </div>
      <div className="link-row">
        Allow feedback <Toggle label="Allow feedback" checked={feedback} onChange={change} />
      </div>
      <button className="btn primary" onClick={() => show(true)}>
        Review
      </button>
      {open && (
        <Dialog title="Review" onClose={() => show(false)}>
          <p>Anyone with the link can view this recording.</p>
        </Dialog>
      )}
    </div>
  )
}
export const Link: StoryObj = { render: () => <Sharing /> }
