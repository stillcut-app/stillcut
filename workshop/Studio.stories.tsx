import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Studio } from '../web/src/studio/Studio'
import { sample } from '../web/src/sample'
import type { Work, Mode } from '../web/src/projects'
import { Spinner, ToastContext } from '../web/src/ui'
export default { title: 'Editor/Workspace' } satisfies Meta
function Example({ mode }: { mode: Mode }) {
  const [work, set] = useState<Work>()
  const [message, tell] = useState('')
  useEffect(() => {
    void sample().then(w => set({ ...w, mode }))
  }, [mode])
  if (!work) return <Spinner />
  return (
    <ToastContext.Provider value={tell}>
      <Studio
        embedded
        work={work}
        done={() => {}}
        expand={() => tell('Project ready to open')}
        share={() => tell('Upload disabled in preview')}
        destroy={() => {}}
      />
      {message && (
        <button
          style={{ position: 'fixed', bottom: 20, left: '40%', zIndex: 4 }}
          className="btn ink"
          onClick={() => tell('')}
        >
          {message}
        </button>
      )}
    </ToastContext.Provider>
  )
}
export const Motion: StoryObj = { render: () => <Example mode="motion" /> }
export const Static: StoryObj = { render: () => <Example mode="static" /> }
