import { useState, type ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { LibraryView } from '../web/src/Library'
import { readPrefs } from '../web/src/projects'
import '../web/src/workspace.css'
import '../web/src/dashboard.css'
export default { title: 'Library/Local and shared' } satisfies Meta
function Example({ locked = false }) {
  const [section, show] = useState<ComponentProps<typeof LibraryView>['section']>(locked ? 'remote' : 'local')
  const [action, tell] = useState('')
  const note = (s: string) => () => tell(s)
  return (
    <>
      <LibraryView
        projects={[]}
        section={section}
        viewSection={show}
        migrate={note('Import from a recorder')}
        prefs={readPrefs()}
        error=""
        localError=""
        locked={locked}
        connecting={false}
        open={note('Open project')}
        refreshLocal={async () => {}}
        refreshServer={async () => {}}
        sample={note('Sample project')}
        start={v => tell('New project · ' + v.id)}
        settings={note('Settings')}
        upload={note('Import')}
        capture={v => tell('Capture ' + v)}
        updated={() => {}}
      />
      {action && (
        <button
          style={{ position: 'fixed', bottom: 22, left: '40%' }}
          className="btn ink"
          onClick={() => tell('')}
        >
          {action}
        </button>
      )}
    </>
  )
}
export const NewLibrary: StoryObj = { render: () => <Example /> }
export const KeyRequired: StoryObj = { render: () => <Example locked /> }
