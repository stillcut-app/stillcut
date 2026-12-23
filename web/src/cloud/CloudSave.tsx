import { useEffect, useRef, useState } from 'react'
import { Cloud, CloudOff, Files, LockKeyhole } from 'lucide-react'
import { href, isCancel, message, ServerError } from '../platform'
import { Dialog, ErrorText, Spinner, useConfig } from '../ui'
import type { Work } from '../projects'
import { activeDevice, autoTranscript, syncProject, transcribe } from './client'
import './cloud.css'

type Props = {
  work: Work
  error: string
  conflict?: boolean
  close: () => void
  settings: () => void
  prepare: () => Promise<Work>
  remember: (snapshot: Work) => Promise<void>
  complete: (message: string, error?: boolean) => void
  leaveLocal?: () => void
}

export default function CloudSave({
  work,
  error,
  conflict,
  close,
  settings,
  prepare,
  remember,
  complete,
  leaveLocal,
}: Props) {
  const origin = href()
  const cfg = useConfig()
  const here = work.cloud?.origin === origin
  const canUpdate = here && !conflict
  const [detail, fail] = useState(error)
  const [askCopy, setCopy] = useState(!canUpdate)
  const [step, report] = useState('')
  const [amount, progress] = useState(0)
  const cancel = useRef<AbortController | null>(null)
  useEffect(() => () => cancel.current?.abort(), [])
  const title = askCopy && work.cloud ? 'Save a cloud copy' : canUpdate ? 'Save changes' : 'Save to cloud'
  async function send() {
    if (cancel.current) return
    const controller = new AbortController()
    cancel.current = controller
    const signal = controller.signal
    fail('')
    report('Saving edits')
    progress(0)
    try {
      const data = await prepare()
      if (signal.aborted) return
      if (askCopy) report('Uploading original')
      const cloud = await syncProject(data, askCopy, origin, signal, n => {
        progress(n)
        if (n === 1) report('Saving project')
      })
      const saved = { ...data, cloud }
      await remember(saved)
      const provider = cfg.features?.transcript
      if (askCopy && saved.video && !saved.transcript?.length && provider && provider !== 'off') {
        try {
          const device = await activeDevice(origin, signal)
          if (autoTranscript(provider, origin, device)) {
            report('Transcribing audio')
            const cues = await transcribe(cloud, signal)
            if (cues.length) {
              const withTranscript = { ...saved, transcript: cues }
              const revision = await syncProject(withTranscript, false, origin, signal, () =>
                report('Saving transcript'),
              )
              await remember({ ...withTranscript, cloud: revision })
              complete('Project and transcript saved')
              return
            }
          }
        } catch (e) {
          complete(
            isCancel(e) ? 'Project saved. Transcription stopped.' : 'Project saved. ' + message(e),
            !isCancel(e),
          )
          return
        }
      }
      complete('Saved to cloud')
    } catch (e) {
      if (!isCancel(e)) {
        fail(message(e))
        if (e instanceof ServerError && [404, 409].includes(e.status)) setCopy(true)
      } else fail('Upload canceled. Your local edits are safe.')
    } finally {
      cancel.current = null
      report('')
    }
  }
  async function disconnect() {
    report('Saving locally')
    try {
      const data = await prepare()
      await remember({ ...data, cloud: undefined })
      complete('This copy is now local')
    } catch (e) {
      fail(message(e))
    } finally {
      report('')
    }
  }
  return (
    <Dialog title={title} locked={!!step} onClose={close} className="cloud-save">
      <div className="dialog-content">
        <div className="cloud-destination">
          <span>
            <Cloud size={21} />
          </span>
          <div>
            <b>{new URL(origin).host}</b>
            <small>{cfg.storage?.direct ? 'Private bucket · Direct upload' : 'Private library'}</small>
          </div>
          <LockKeyhole size={15} />
        </div>
        {askCopy ? (
          <p>
            The <strong>unedited original</strong>, including cropped, covered or muted content, will be
            uploaded with your edits, notes and transcript. Paired devices and the server operator can access
            it.
          </p>
        ) : (
          <p>
            Update this private project on your other devices. Future edits sync when you choose Done. Shared
            links stay as published.
          </p>
        )}
        {askCopy && <p>No public link will be created. Future edits sync when you choose Done.</p>}
        {!step && (
          <button
            className="link"
            onClick={() => {
              close()
              settings()
            }}
          >
            Review storage and transcription
          </button>
        )}
        <ErrorText error={detail} />
        {step && (
          <div className="cloud-step" role="status">
            <Spinner />
            {step}…{amount > 0 && amount < 1 && <progress value={amount} max={1} />}
          </div>
        )}
        <div className="dialog-actions">
          {step ? (
            <button
              className="btn"
              disabled={!['Uploading original', 'Transcribing audio'].includes(step)}
              onClick={() => cancel.current?.abort()}
            >
              {step === 'Transcribing audio' ? 'Stop transcription' : 'Cancel'}
            </button>
          ) : (
            <>
              {leaveLocal ? (
                <button className="btn" onClick={leaveLocal}>
                  Keep local edits
                </button>
              ) : work.cloud ? (
                <button
                  className="btn"
                  onClick={disconnect}
                  title="Keep the cloud version, stop syncing this device copy"
                >
                  <CloudOff size={15} />
                  Stop syncing
                </button>
              ) : (
                <button className="btn" onClick={close}>
                  Cancel
                </button>
              )}
              <button className="btn primary" onClick={send}>
                {askCopy && work.cloud ? <Files size={15} /> : <Cloud size={15} />}
                {title}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
