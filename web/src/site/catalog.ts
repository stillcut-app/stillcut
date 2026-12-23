import { version } from '../version.ts'

export { version }
export const repository = 'https://github.com/stillcut-app/stillcut'
export const release = repository + '/releases/tag/v' + version
export const pages: Record<string, [string, string]> = {
  '/': [
    'Stillcut — Screenshots and screen recordings',
    'Capture a screenshot, edit a screen recording or make a short clip. Keep projects local or share previews from your own Stillcut server.',
  ],
  '/capture': [
    'Capture your screen',
    'Choose an area, a window or your full display. Annotate screenshots, record audio, and capture a full web page with Stillcut.',
  ],
  '/editor': [
    'Screenshot and video editor',
    'Redact a screenshot, trim a recording and animate a walkthrough. Try the live Stillcut editor with an editable sample.',
  ],
  '/sharing': [
    'Sharing and feedback',
    'Send a link with an image or video preview, collect timestamped comments, and revoke access from your own dashboard.',
  ],
  '/download': [
    'Downloads',
    'Get the Stillcut desktop app for macOS, Windows and Linux, the browser extension, or a self-hosted server bundle.',
  ],
  '/docs': [
    'Documentation',
    'Start recording, migrate clips, pair devices and set up your own cloud storage and developer integrations.',
  ],
  '/docs/screenshots': [
    'Work with screenshots',
    'Select an area, copy or save a PNG, hide sensitive text, inspect pixel colors and reuse your favorite screenshot settings.',
  ],
  '/docs/recording': [
    'Set up a recording',
    'Choose a display, window or area, set sound levels, follow clicks with zooms and pick a frame rate and export size.',
  ],
  '/docs/sharing': [
    'Publish a walkthrough',
    'Share a rendered clip, add chapters and captions, check Discord previews, collect feedback or take a link down.',
  ],
  '/docs/self-hosting': [
    'Self-host Stillcut',
    'Set up the Rust server, HTTPS, a separate dashboard URL, private storage and backups for your Stillcut installation.',
  ],
  '/docs/storage': [
    'Direct uploads to Cloudflare R2',
    'Connect Stillcut to a private Cloudflare R2 or compatible S3 bucket and set the allowed browser origins.',
  ],
  '/docs/api': [
    'Developer API',
    'Upload screenshots, list links and save private projects with the Stillcut HTTP API, scoped keys and OpenAPI specification.',
  ],
  '/docs/import': [
    'Import Loom and Cap projects',
    'Bring exported recordings, sidecar captions, chapters and descriptions together in a local Stillcut library.',
  ],
  '/docs/ai': [
    'Transcription and suggested edits',
    'Set up offline Whisper transcription, optional hosted transcription and reviewed clip suggestions in Stillcut.',
  ],
  '/docs/devices': [
    'Pair devices and edit in the cloud',
    'Connect your desktop and browser, send an original to a private library, and resolve conflicting edits.',
  ],
  '/changelog': [
    'Release notes',
    'See what shipped in Stillcut, the limits of each platform and the checks that accompany each release.',
  ],
  '/security': [
    'Security and disclosure',
    'Read the scope of the Stillcut vulnerability disclosure program and how to submit a confidential report.',
  ],
  '/help': [
    'Help',
    'Learn about capture permissions, keyboard shortcuts, the extension and troubleshooting Discord previews.',
  ],
  '/terms': ['Terms of service', 'The agreement for using this Stillcut server and sharing captures.'],
  '/privacy': [
    'Privacy policy',
    'How your device, this server and optional service providers handle captures, private projects and shared links.',
  ],
  '/aup': [
    'Acceptable use policy',
    'What you may share on this installation, how to report concerns, and how the server operator responds.',
  ],
  '/report': ['Report a capture', 'Send a private report to the operator of this Stillcut server.'],
}
export const pageTitle = (path: string) =>
  path === '/' ? pages['/'][0] : (pages[path]?.[0] || 'Stillcut') + ' — Stillcut'
export const docs = [
  ['/help', 'Capture and shortcuts', 'Screen access, input devices and quick fixes'],
  ['/docs/screenshots', 'Work with screenshots', 'Select, annotate and copy an image in a few steps.'],
  ['/docs/recording', 'Set up a recording', 'Choose inputs, tune motion and keep text clear.'],
  ['/docs/sharing', 'Publish a walkthrough', 'Guide viewers with chapters and searchable captions.'],
  ['/docs/devices', 'Devices and cloud editing', 'Pair your app and browser. Pick up on another device.'],
  ['/docs/import', 'Import your library', 'Move recordings, captions and notes into Stillcut.'],
  ['/docs/self-hosting', 'Self-hosting', 'Run the server and dashboard on your domain.'],
  ['/docs/storage', 'Cloud storage', 'Upload directly to a private R2 or S3 bucket.'],
  ['/docs/ai', 'Transcription and edits', 'Choose where to process audio and suggest clips.'],
  ['/docs/api', 'API reference', 'Build a shortcut or connect your own tools.'],
  ['/security', 'Security', 'Send a confidential report or review the program.'],
] as const
