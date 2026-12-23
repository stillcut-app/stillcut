import { lazy, Suspense, useState } from 'react'
import { Pipette } from 'lucide-react'
import type { Media, Project, Size } from '../engine/model'
import { Dialog, IconButton, Spinner } from '../ui'

const InspectPixels = lazy(() => import('./InspectPixels'))

export default function PixelTool({
  doc,
  media,
  size,
  disabled,
  currentTime,
}: {
  doc: Project
  media: Media
  size: Size
  disabled: boolean
  currentTime: () => number
}) {
  const [time, show] = useState<number>()
  const close = () => show(undefined)
  return (
    <>
      <IconButton
        label={`Inspect pixels · ${size.width} × ${size.height}`}
        title="Inspect pixels · Pick a color or measure"
        aria-haspopup="dialog"
        disabled={disabled}
        style={{ width: 'auto', paddingInline: 7, gap: 7 }}
        onClick={() => show(currentTime())}
      >
        <Pipette size={17} />
        <span className="static-info" style={{ width: 'auto', color: 'inherit' }}>
          {size.width} × {size.height}
        </span>
      </IconButton>
      {time !== undefined && (
        <Suspense
          fallback={
            <Dialog title="Inspect pixels" onClose={close}>
              <Spinner />
            </Dialog>
          }
        >
          <InspectPixels doc={doc} media={media} time={time} close={close} />
        </Suspense>
      )}
    </>
  )
}
