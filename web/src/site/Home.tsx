import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Download,
  Play,
  SquareDashed,
  Video,
  LockKeyhole,
  Cloud,
  ShieldCheck,
  Link2,
  MousePointer2,
} from '../icons'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion'
import { Button, buttonVariants } from '../components/ui/button'
import { Selection } from './Selection'
import { release, repository } from './catalog'
import { Dialog, Spinner, useConfig } from '../ui'
import { mac, mobile } from '../platform'
const Demo = lazy(() => import('./Demo'))

function ArrowLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="story-link" href={href}>
      {label}
      <ArrowRight size={16} />
    </a>
  )
}
function LaunchFilm() {
  const [watch, setWatch] = useState(false)
  const [failed, fail] = useState(false)
  const film = '/downloads/Stillcut-launch.mp4'
  return (
    <>
      <Button
        variant="outline"
        size="lg"
        className="watch"
        onClick={() => {
          fail(false)
          setWatch(true)
        }}
        aria-haspopup="dialog"
      >
        <Play size={15} weight="fill" />
        Watch film <span className="film-duration">0:27</span>
      </Button>
      {watch && (
        <Dialog title="Meet Stillcut" className="sc-film" onClose={() => setWatch(false)}>
          {!failed ? (
            <video
              src={film}
              onError={() => fail(true)}
              aria-label="Stillcut launch film"
              aria-describedby="film-summary"
              controls
              autoPlay
              playsInline
            />
          ) : (
            <p role="status">This browser couldn’t play the movie. Download it to watch in your player.</p>
          )}
          <p id="film-summary">
            A screen recording becomes a short guide. Watch a click zoom into a mountain trail, follow the
            edit in the timeline and open the finished clip from its share link. Music only.
          </p>
          <div>
            <a href={film} download>
              Download MP4
            </a>
            <a href={release}>Release files</a>
          </div>
        </Dialog>
      )}
    </>
  )
}
function Intro() {
  const watch = useConfig().downloads.includes('Stillcut-launch.mp4')
  return (
    <section className="cover site-wrap">
      <div className="cover-type">
        <h1>
          Show exactly
          <br />
          <em>what you mean.</em>
        </h1>
        <p>
          Take a screenshot, record a walkthrough, and edit the details. Send a link that opens right in the
          conversation.
        </p>
        <div className="cover-links">
          <a
            data-slot="button"
            className={buttonVariants({ size: 'lg', className: 'get-app' })}
            href="/download"
          >
            <Download size={18} />
            Get Stillcut
          </a>
          {watch ? (
            <LaunchFilm />
          ) : (
            <a
              data-slot="button"
              className={buttonVariants({ size: 'lg', variant: 'outline' })}
              href="#editor"
            >
              <Play size={15} weight="fill" />
              Try the editor
            </a>
          )}
        </div>
        <div className="cover-note">
          <a href={repository}>Open source</a>
          <i />
          macOS, Windows, Linux &amp; web
          {watch && (
            <>
              <i />
              <a href="#editor">Try the editor</a>
            </>
          )}
        </div>
      </div>
      <div className="cover-art">
        <Selection />
        <p className="cover-hint">
          <MousePointer2 size={14} /> Drag the frame to try a screenshot
        </p>
      </div>
    </section>
  )
}

function RecorderStory({ full = false }: { full?: boolean }) {
  const [record, switchTo] = useState(true)
  const [control, showControl] = useState(false)
  useEffect(() => {
    showControl(!mac && !mobile)
  }, [])
  return (
    <section className="capture-story site-wrap" id="recorder">
      <div className="recorder-art">
        <div className="recorder-window">
          <img
            src={'/examples/' + (record ? 'recorder' : 'screenshot') + '.png'}
            width="420"
            height="536"
            loading="lazy"
            alt={
              record
                ? 'Stillcut recording controls, with display, window, area and camera sources'
                : 'The Stillcut screenshot picker set to area capture'
            }
          />
        </div>
        <div className="recorder-tabs" role="group" aria-label="Recorder previews">
          <button aria-pressed={!record} onClick={() => switchTo(false)}>
            <SquareDashed size={15} />
            Screenshot
          </button>
          <button aria-pressed={record} onClick={() => switchTo(true)}>
            <Video size={16} />
            Record
          </button>
        </div>
      </div>
      <div className="story-copy">
        <span className="site-kicker">Capture</span>
        <h2>{record ? 'Record the right window.' : 'A shortcut for the small stuff.'}</h2>
        <p>
          {record
            ? 'Pick a window, drag an area, or use the whole screen. Add your mic when a quick explanation helps. Leave it off when the motion speaks for itself.'
            : 'Draw around the part that matters. Point with an arrow, mark a step, or cover a private detail. Copy straight to your clipboard or open the editor.'}
        </p>
        <div className="keystroke">
          <span>{record ? 'Start or stop recording' : 'Select a region'}</span>
          <div>
            <kbd>{control ? 'Ctrl' : '⌘'}</kbd>
            <kbd aria-label="Shift">⇧</kbd>
            <kbd>{record ? '6' : '2'}</kbd>
          </div>
        </div>
        <small>
          {control
            ? 'Use ⌘ for this shortcut in the Mac app.'
            : 'Use Ctrl for this shortcut on Windows and Linux.'}
        </small>
        <ArrowLink
          href={full ? (record ? '/app?new=video' : '/app?new=image') : '/capture'}
          label={full ? 'Open the recorder' : 'Explore capture'}
        />
      </div>
    </section>
  )
}

export function EditorStory({ full = false }: { full?: boolean }) {
  const [mounted, mount] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element || !('IntersectionObserver' in window) || location.hash === '#editor') {
      mount(true)
      return
    }
    const observer = new IntersectionObserver(
      events => {
        if (events.some(e => e.isIntersecting)) {
          mount(true)
          observer.disconnect()
        }
      },
      { rootMargin: '350px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <section className={'editor-story' + (full ? ' solo' : '')} id="editor" aria-label="Interactive editor">
      {!full && (
        <div className="story-heading site-wrap">
          <div>
            <span className="site-kicker">Edit</span>
            <h2>Guide the eye.</h2>
          </div>
          <div>
            <p>
              Drag a zoom on the timeline. Switch the backdrop. Press play. This is the editor you’ll use for
              your own projects.
            </p>
            <ArrowLink href="/editor" label="See editing tools" />
          </div>
        </div>
      )}
      <div ref={ref} className="site-demo">
        <div className="demo-window">
          {mounted ? (
            <Suspense
              fallback={
                <div className="demoload">
                  <Spinner />
                </div>
              }
            >
              <Demo />
            </Suspense>
          ) : (
            <div className="demoload">
              <a className="btn" href="/app?demo">
                Open the editor sample
              </a>
            </div>
          )}
        </div>
        <p>
          <span />
          <b>Live example</b>{' '}
          <a href="/app?demo">
            Open full editor <ArrowUpRight size={15} />
          </a>
        </p>
      </div>
    </section>
  )
}

function ShareStory({ full = false }: { full?: boolean }) {
  const player = useRef<HTMLVideoElement>(null)
  const [time, view] = useState<number>()
  function jump(at: number) {
    const video = player.current
    if (!video) return
    video.currentTime = at
    view(at)
    void video.play().catch(() => video.focus())
  }
  return (
    <section className="share-story site-wrap">
      <div className="story-copy">
        <span className="site-kicker">Share</span>
        <h2>One link to the right moment.</h2>
        <p>
          Post a preview in Discord, or send someone straight to a timestamp. Turn comments on for feedback.
          When you’re done, set an expiry or remove the link.
        </p>
        <ArrowLink
          href={full ? '/help#sharing' : '/sharing'}
          label={full ? 'Preview troubleshooting' : 'See how links work'}
        />
      </div>
      <div className="review-art">
        <figure className="review-window">
          <figcaption>
            <span className="video-label">
              <Video size={17} />
              Dolomites walkthrough
            </span>
            <span>0:05</span>
          </figcaption>
          <video
            ref={player}
            muted
            playsInline
            controls
            preload="none"
            width="960"
            height="540"
            aria-label="Silent walkthrough showing two animated zooms"
            src="/examples/valley.mp4"
            poster="/examples/valley.webp"
            onEnded={() => view(undefined)}
          />
          <div className="review-notes">
            <button onClick={() => jump(1.15)} aria-pressed={time === 1.15}>
              <span>0:01</span> Zoom into the headline <Play size={13} weight="fill" />
            </button>
            <button onClick={() => jump(3.35)} aria-pressed={time === 3.35}>
              <span>0:03</span> Follow the second zoom <Play size={13} weight="fill" />
            </button>
          </div>
        </figure>
      </div>
    </section>
  )
}

function PrivateStory() {
  return (
    <section className="privacy-story">
      <div className="site-wrap">
        <div className="privacy-intro">
          <span className="site-kicker">Your storage</span>
          <h2>
            Keep the original
            <br />
            <em>in your hands.</em>
          </h2>
          <p>
            Start on one device. Connect a server when you want to share a link or keep editing somewhere
            else.
          </p>
          <a className="btn ink" href="/docs/self-hosting">
            Self-host Stillcut <ArrowRight size={16} />
          </a>
        </div>
        <div className="privacy-rows">
          <div>
            <LockKeyhole />
            <div>
              <h3>On this device</h3>
              <p>Capture and export without creating an account. Auto-upload starts off.</p>
            </div>
          </div>
          <div>
            <Cloud />
            <div>
              <h3>In your cloud</h3>
              <p>
                Sync originals and edits to a private dashboard. Use disk storage or connect your own
                Cloudflare R2 bucket.
              </p>
            </div>
          </div>
          <div>
            <Link2 />
            <div>
              <h3>In the conversation</h3>
              <p>
                Share a finished PNG or MP4. Viewers get the export, while your original stays in the library.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

const faq = [
  [
    'Can I use Stillcut without a server?',
    'Yes. The desktop app can capture, edit and export locally. Sharing a link or syncing projects requires a running server.',
  ],
  [
    'Can people play a video inside Discord?',
    'Public HTTPS links include video and image preview metadata. Previews depend on the Discord client and channel permissions. Copy the MP4 link for direct playback. Localhost links work only on your own machine.',
  ],
  [
    'Can I bring over videos from Loom or Cap?',
    'Choose Import library, then select downloaded videos and their matching subtitles or metadata. Cap project folders need a rendered export. Private share URLs and account permissions stay with the original service.',
  ],
  [
    'What frame rate can I record?',
    'On supported Mac, Windows and Linux X11 displays, you can request up to 120 fps through 1440p or 60 fps at 4K. Auto adjusts to your display and recording setup. The actual rate depends on available hardware, capture method and encoder.',
  ],
  [
    'What runs on my phone?',
    'Use the web dashboard to open captures, trim a clip, make captions, upload a recording from Photos and manage links. The screen picker and export formats depend on your browser.',
  ],
  [
    'Does Stillcut use AI?',
    'Only if you turn on a provider. You can run Whisper on your server or enable hosted transcription, then review suggested cuts before applying them. The desktop app can connect an eligible ChatGPT plan for suggested edits.',
  ],
]
function Questions() {
  return (
    <section className="questions site-wrap">
      <div>
        <h2>Good to know.</h2>
        <ArrowLink href="/docs" label="Browse the docs" />
      </div>
      <Accordion multiple>
        {faq.map(([title, text]) => (
          <AccordionItem key={title} value={title}>
            <AccordionTrigger>{title}</AccordionTrigger>
            <AccordionContent keepMounted>
              <p>{text}</p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  )
}
export function Home() {
  return (
    <>
      <Intro />
      <RecorderStory />
      <EditorStory />
      <ShareStory />
      <PrivateStory />
      <Questions />
    </>
  )
}

const usecases = {
  '/capture': {
    title: 'Capture only',
    ending: 'what matters.',
    lead: 'Choose how much to show before you press record. Use a hotkey for quick screenshots and the recorder for a longer explanation.',
    rows: [
      [
        'Choose the source',
        'Use Display for a full tour or Window for a single app. Pick Area to frame a small detail. Make a separate camera recording for a message that needs a face.',
      ],
      [
        'Tune quality',
        'Use Auto for the highest supported frame-rate target or choose a fixed rate. Use compact export for a smaller file, balanced for everyday clips, or high quality for fine text.',
      ],
      [
        'Follow a click',
        'Enable Zoom on click for a supported display or area recording. Try the motion with a sample, then tune the timing, cursor and blur before your take.',
      ],
      [
        'Go beyond the fold',
        'The Chrome and Edge extension stitches a scrolling page into an image. Review it before passing it into your editor.',
      ],
      [
        'Skip repetitive edits',
        'Pick reusable styling and project tags under Capture defaults. For a one-off screenshot you can also copy, save or share straight from the selection.',
      ],
      [
        'Keep distractions out',
        'Check notification settings, close sensitive windows, and use the smallest area that explains your point. Open the setup guide again in desktop Settings if an input was denied.',
      ],
    ],
    next: '/docs/recording',
    action: 'Set up a recording',
  },
  '/editor': {
    title: 'Make a clip',
    ending: 'worth replaying.',
    lead: 'Try the sample. Trim a take, move the playhead or switch to Static to draw on a frame. Your changes stay in this tab until you open the full editor.',
    rows: [
      [
        'Draw on a frame',
        'Add text, numbered pins, arrows or solid covers. Use opaque redaction for account details and check every frame before sharing.',
      ],
      [
        'Move with the story',
        'Split or reorder takes and adjust speed or volume. Add a timed zoom, aim it at a control and choose how quickly it eases back out.',
      ],
      [
        'Save the good part',
        'In a recording, choose Clips, set a start and end, then save an independent project. Open the original whenever you want another cut.',
      ],
      [
        'Work from the transcript',
        'Bring in SRT or VTT, or transcribe with your configured provider. Review timed lines, apply captions, export SRT or ask for highlight suggestions.',
      ],
    ],
    next: '/docs/screenshots',
    action: 'Learn screenshot tools',
  },
  '/sharing': {
    title: 'Send a link.',
    ending: 'Get a clear reply.',
    lead: 'Share the finished capture on your domain. Keep a project private until you choose to send the result.',
    rows: [
      [
        'Preview in chat',
        'The sharing page supplies Open Graph metadata, a poster image and a seekable MP4. Give preview clients public HTTPS access or use a direct file link.',
      ],
      [
        'Build a viewing guide',
        'Add chapter markers, correct caption timings and publish only the text you want viewers to see. People can search for a word and jump to that moment.',
      ],
      [
        'Start a conversation',
        'Enable feedback on a link to let visitors react or leave a timestamped note. You can remove a comment, pause replies or clear the thread.',
      ],
      [
        'Decide what stays up',
        'Set a lifetime for new links. Review, rename or delete existing links under Shared. Expiration stops future requests to Stillcut but cannot erase saved files or third-party caches.',
      ],
      [
        'Skip the extra steps',
        'When you enable auto-upload, a finished capture is sent to the reviewed server immediately. Stillcut tries to copy its link. Leave it off when you need to hide details first.',
      ],
    ],
    next: '/docs/sharing',
    action: 'Set up sharing',
  },
}
export function Feature({ path }: { path: keyof typeof usecases }) {
  const page = usecases[path]
  return (
    <div className="feature-page">
      <div className="feature-intro site-wrap">
        <h1>
          {page.title}
          <br />
          <em>{page.ending}</em>
        </h1>
        <div>
          <p>{page.lead}</p>
          <a
            className="btn ink"
            href={path === '/capture' ? '/app?new=image' : path === '/sharing' ? '/app' : '/app?demo'}
          >
            Open {path === '/capture' ? 'capture' : path === '/editor' ? 'editor' : 'your dashboard'}
            <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
      {path === '/capture' ? (
        <RecorderStory full />
      ) : path === '/editor' ? (
        <EditorStory full />
      ) : (
        <ShareStory full />
      )}
      <section className="feature-notes site-wrap">
        {page.rows.map(([heading, p], i) => (
          <article key={heading}>
            <span>0{i + 1}</span>
            <div>
              <h2>{heading}</h2>
              <p>{p}</p>
            </div>
          </article>
        ))}
        <a className="story-link" href={page.next}>
          <ShieldCheck size={17} />
          {page.action}
          <ArrowRight size={16} />
        </a>
      </section>
    </div>
  )
}
