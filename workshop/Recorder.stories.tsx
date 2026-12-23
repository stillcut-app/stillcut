import { useState } from 'react'
import { Recorder } from '../web/src/capture'
import { offlineConfig } from '../web/src/platform'
import type { Meta, StoryObj } from '@storybook/react-vite'
export default { title: 'Capture/Recorder', parameters: { layout: 'centered' } } satisfies Meta
function Launcher({ video = false, enabled = false }) {
  const [auto, change] = useState(enabled)
  const [notice, set] = useState('')
  return (
    <>
      <div
        style={{
          width: 'min(420px, 96vw)',
          background: 'var(--card)',
          boxShadow: 'var(--sh)',
          borderRadius: 18,
          overflow: 'hidden',
        }}
      >
        <Recorder
          desktop={false}
          autoUpload={auto}
          initial={video ? 'video' : 'image'}
          maxBytes={offlineConfig.limit}
          maxSeconds={offlineConfig.seconds}
          onCapture={result => set(result.title + ' discarded in preview')}
          onBusy={() => {}}
          onAutoUpload={change}
          onSettings={() => set('Open settings')}
          onLibrary={() => set('Open projects')}
          onImport={() => set('Import')}
          onClose={() => set('Close recorder')}
        />
      </div>
      <p className="sub" style={{ textAlign: 'center', paddingTop: 16 }} role="status">
        {notice || 'Workshop mode. Captures are discarded.'}
      </p>
    </>
  )
}
export const Screenshot: StoryObj = { render: () => <Launcher /> }
export const Recording: StoryObj = { render: () => <Launcher video /> }
export const AutoUpload: StoryObj = { render: () => <Launcher video enabled /> }
