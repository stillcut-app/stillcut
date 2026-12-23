import { useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Cloud,
  Code2,
  Download,
  FolderInput,
  Keyboard,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Check,
  Copy,
  ScanLine,
  Video,
  ListVideo,
} from '../icons'
import { docs, pages, release, repository, version } from './catalog'
import { copy } from '../platform'
import { mcpExample, mcpGuide } from '../cloud/mcp'
import { useConfig, useToast } from '../ui'
import './guide.css'
import { ReleaseNotes } from '../ReleaseNotes'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

function Snippet({ children, label = 'Copy example' }: { children: string; label?: string }) {
  const [done, set] = useState(false)
  const toast = useToast()
  return (
    <div className="code-sample">
      <pre>
        <code>{children}</code>
      </pre>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        onClick={() =>
          void copy(children)
            .then(() => {
              set(true)
              setTimeout(() => set(false), 1600)
            })
            .catch(() => toast('Select and copy the example manually.', 'info'))
        }
      >
        {done ? <Check size={16} /> : <Copy size={16} />}
      </Button>
    </div>
  )
}
function Directory() {
  const [term, filter] = useState('')
  const entries = docs
    .map(([path, title, description], i) => ({
      path,
      title,
      description: path === '/docs/api' ? 'Connect an MCP client or script your own tools.' : description,
      Icon: [
        Keyboard,
        ScanLine,
        Video,
        ListVideo,
        Smartphone,
        FolderInput,
        Server,
        Cloud,
        AudioLines,
        Code2,
        ShieldCheck,
      ][i],
    }))
    .filter(row => (row.title + ' ' + row.description).toLowerCase().includes(term.toLowerCase().trim()))
  return (
    <section className="guide-index site-wrap">
      <span className="site-kicker">Stillcut guides</span>
      <h1>Documentation</h1>
      <div className="guide-search">
        <Search size={18} />
        <Input
          aria-label="Search guides"
          type="search"
          value={term}
          onChange={e => filter(e.target.value)}
          placeholder="Search guides"
        />
      </div>
      <nav aria-label="Guide directory">
        {entries.map(({ path, title, description, Icon }) => (
          <a key={path} href={path}>
            <span>
              <Icon size={20} />
            </span>
            <div>
              <h2>{title}</h2>
              <p>{description}</p>
            </div>
            <ArrowRight size={17} />
          </a>
        ))}
      </nav>
      {!entries.length && (
        <p>
          No guide matches your search.{' '}
          <button className="link" onClick={() => filter('')}>
            View all guides
          </button>
        </p>
      )}
      <div className="guide-source">
        <a href={repository}>
          Source code <ArrowUpRight size={15} />
        </a>
        <a href="/openapi.json">
          OpenAPI 3.1 <Code2 size={16} />
        </a>
        <a href="/changelog">
          Release notes <ArrowRight size={15} />
        </a>
      </div>
    </section>
  )
}
function Screenshots() {
  return (
    <>
      <p>
        For a quick reply, select the area and copy it straight into your message. For a screenshot you’ll
        reuse, keep an editable project.
      </p>
      <h2>Select just the part you need</h2>
      <ol>
        <li>
          The desktop default is <kbd>⌘ Shift 2</kbd> on Mac or <kbd>Ctrl Shift 2</kbd> on Windows or Linux.
          To change it, open Settings → General → Keyboard shortcuts and edit Select an area. In the{' '}
          <a href="/app?new=image">web recorder</a>, choose Screenshot and Area, then pick a source in your
          browser.
        </li>
        <li>
          Drag a box. Move it by dragging inside or pull a corner to resize. Use the toolbar to add an arrow,
          draw a line or cover a private detail. Escape cancels the selection.
        </li>
        <li>
          Choose Copy to paste an image, Save for a PNG, Share to upload it, or Edit to keep working. If your
          browser refuses clipboard access, save the image instead.
        </li>
      </ol>
      <p>
        On Mac, <strong>Select area</strong> freezes the display so you can draw directly on it. If Stillcut
        needs access, follow the <a href="/docs/recording">screen recording instructions</a>. A one-time
        selection in the macOS picker only applies to the current capture.
      </p>
      <h2>Capture the same area again</h2>
      <p>
        Press <kbd>L</kbd> before drawing to restore your last rectangle on a fresh image of the same size.
        Hold Space during a drag to move the box. Toggle the pixel magnifier with <kbd>M</kbd>.
      </p>
      <p>
        For one-drag copies, turn off auto-upload and choose <strong>Area → Options → Copy on release</strong>
        . Hold Shift while dragging to mark up the image first.
      </p>
      <h2>Check details before posting</h2>
      <p>
        In Static mode, click the dimensions next to the eyedropper. Inspect pixels to sample a color or
        measure a distance without guessing from a scaled preview. The editor’s Copy action uses the rendered
        result.
      </p>
      <p>
        On desktop, use Read text to extract text locally. Find private text proposes regions to cover. Check
        the image yourself, especially small type, faces and account details. Use opaque covers for secrets.
        Linux and Windows need Tesseract for text recognition.
      </p>
      <h2>Keep a reference in view</h2>
      <p>
        On desktop, open the menu next to Export and choose <strong>Pin on top</strong>. The floating image
        shows a copy of the current edit. Move it next to the window you’re working in. If you change the
        edit, pin it again to refresh your reference.
      </p>
      <p>
        To read a code in a screenshot or paused recording, use <strong>Read QR code</strong> in the same
        menu. Stillcut checks the visible frame locally. Review the decoded text before copying a link.
      </p>
      <h2>Keep a consistent style</h2>
      <p>
        In Settings, open Capture defaults to choose a starting look, watermark, name prefix and project tags.
        A look and watermark also apply to quick copies, saves and automatic uploads. Keep the original look
        and clear the watermark for unstyled images.
      </p>
      <p>
        In the editor, choose Background for an installed wallpaper or your own photo. Save a look to apply
        the same treatment to another project. In project details, Find similar compares previews in your
        local library.
      </p>
      <p>
        Choose <strong>Window frame → Browser</strong> to frame a screenshot as a browser window. Pick the
        browser, choose light or dark controls, and type the address you want people to see. The address is a
        label. Stillcut never visits it. Save the result as a look, or start with an{' '}
        <a href="/app?templates">editable template</a>.
      </p>
      <h2>Capture a long webpage</h2>
      <p>
        Use the <a href="/help#extension">browser extension</a> for full-page and responsive captures. Expand
        collapsed content first and wait for images to load. Check the result for repeating sticky headers and
        missed sections.
      </p>
    </>
  )
}
function Recording() {
  return (
    <>
      <p>
        Use the <a href="/app?new=video">recorder</a> to choose a source and sound. For a walkthrough, record
        a short test first so you can check the microphone, pointer and text size.
      </p>
      <h2>Pick a source</h2>
      <p>
        Display follows your whole screen. Area keeps a fixed rectangle, even if a window moves. Window
        follows a single app where supported. Camera makes a face-only recording. Close private tabs and mute
        notifications before you begin.
      </p>
      <ul>
        <li>
          <strong>macOS 15 or later.</strong> For direct capture, allow Stillcut in System Settings → Privacy
          &amp; Security → Screen &amp; System Audio Recording. If it’s already enabled, choose{' '}
          <strong>Show this copy in Finder</strong> in Stillcut. Select the old entry, click − and use + to
          add the copy you just located. Quit and reopen Stillcut. For one capture, choose{' '}
          <strong>Use macOS picker once</strong> in the source list.
        </li>
        <li>
          <strong>Windows.</strong> Open Screen recorder setup. Choose <strong>Download and use</strong> for a
          verified copy of FFmpeg, or select an installed version 7 or later with gdigrab and libx264. System
          audio records every app on the default output, including notifications, even when you record a
          single window.
        </li>
        <li>
          <strong>Linux.</strong> Install FFmpeg and your distribution’s GStreamer playback plugins. On X11
          choose a display, window or area. On Wayland the launcher hides during screen recording. Open
          Stillcut again to pause or stop. Try the browser’s window picker for single-window recordings.
        </li>
        <li>
          <strong>Browser.</strong> Open the site over HTTPS or localhost. Choose a tab, window or screen each
          time. For tab audio, enable the audio checkbox in the picker. On devices without screen sharing,
          import an existing recording or use Camera.
        </li>
      </ul>
      <h2>Stop and edit</h2>
      <p>
        Choose <strong>Record screen</strong>, confirm the source and wait for the timer. On Mac, a one-time
        display choice starts a countdown. Press Escape to cancel it. While recording, click the menu bar
        timer to pause, resume or stop. The default stop shortcut is <kbd>⌘ Shift 6</kbd>.
      </p>
      <p>
        Choose <strong>Stop</strong> to open your clip in the motion editor. Drag the playhead to a cut and
        press <kbd>S</kbd> to split. If auto-upload is on, sharing starts in the background. Later edits stay
        in your project. Keep auto-upload off if you need to review the take before sharing.
      </p>
      <h2>Save the last few seconds</h2>
      <p>
        On desktop, open <strong>Replay</strong>, choose the display and length, review the sound inputs and
        select <strong>Turn on replay</strong>. It starts with sound off and keeps up to five minutes of
        recent activity in a temporary local buffer. The 512 MiB limit can shorten the clip.
      </p>
      <p>
        Use <kbd>⌘ Shift 7</kbd> on Mac or <kbd>Ctrl Shift 7</kbd> on Windows or Linux to save a clip without
        stopping. Open Clips to edit or share it. Replay skips auto-upload.
        <strong> Turn off replay</strong> clears unsaved footage. You can{' '}
        <a href={repository + '/blob/main/docs/shortcuts.md'}>change the shortcuts</a> in Settings.
      </p>
      <h2>Follow clicks without covering the page</h2>
      <p>
        On macOS, Windows or local X11, choose Display or Area. Turn on <strong>Zoom on click</strong> for
        this take. Open the effects row to adjust zoom amount, duration, easing and motion blur. Preview plays
        a sample. Choose Cursor to save an editable path, then pick the shape, size, smoothing and highlight.
        These options record positions, so leave them off for sensitive material.
      </p>
      <p>
        Use Audio to set the playback level. Enable the microphone or system input separately. In the editor,
        select a clip to change its speed or volume. Open Motion and audio to adjust the whole sequence. Drag
        a zoom on the timeline to move it, or trim it with the handles.
      </p>
      <h2>Choose a frame rate and file size</h2>
      <p>
        Auto considers the display, source size and encoder budget. Supported desktop sources can request up
        to 120 fps through 1440p. A 4K source can reach 60 fps. Wayland caps capture at 30 fps. Actual frames
        depend on screen updates and hardware.
      </p>
      <p>
        Choose Compact to keep a clip small, Balanced for everyday sharing, or High for small text and fine
        detail. A lower output resolution usually makes a bigger difference than a small change in quality.
        Check your final file at the size viewers will see.
      </p>
      <p>
        <a href={repository + '/blob/main/docs/desktop.md'}>Desktop recording details and platform limits</a>
      </p>
    </>
  )
}
function Sharing() {
  return (
    <>
      <p>
        A shared link contains the rendered result. A <a href="/docs/devices">cloud project</a> includes the
        editable original, even where an opaque cover hides part of it in the final picture. Choose the one
        you need.
      </p>
      <h2>Upload a finished clip</h2>
      <ol>
        <li>
          In the editor, press Share. Check the format, title and expiration. Watch the final render and look
          for private details, including audio and text.
        </li>
        <li>
          Open Chapters &amp; transcript to add navigation. Each option starts off. Enable only the parts you
          want anyone with the link to read.
        </li>
        <li>
          Choose Upload and copy link. Open the link in a private tab to see what your viewers see. Find it
          again under Shared.
        </li>
      </ol>
      <h2>Add chapters and searchable captions</h2>
      <p>
        Use one start time and title per line. Put chapters in order and keep each time inside the clip. This
        example fits a one-minute tour.
      </p>
      <Snippet>{'0:00 Open the project\n0:12 Select a region\n0:35 Copy the result'}</Snippet>
      <p>
        Check proposed captions against the rendered timeline, or load a matching SRT or VTT file. Viewers can
        search the transcript, jump to a line or download SRT. In Shared, open the link settings to update or
        remove these sections later.
      </p>
      <h2>Send a link to a phone</h2>
      <p>
        Pick Preview page or Direct MP4 or PNG, then choose <strong>Show QR code</strong>. Scan it with your
        phone or save the code as an image. The phone must be able to reach your server. A link starting with
        localhost or 127.0.0.1 only works on the device running the server.
      </p>
      <h2>Preview in Discord</h2>
      <p>
        Use a <a href="/docs/self-hosting">public HTTPS address</a> that returns the page, image and video
        without a login. Paste the share link on its own line. Check that the channel allows embeds. If the
        preview is missing, try the direct media link or follow the{' '}
        <a href="/help#sharing">preview checklist</a>.
      </p>
      <h2>Control replies and access</h2>
      <p>
        Allow feedback if you want timestamped replies, then close comments when review is over. Deleting a
        link stops new requests to your server. Files already downloaded and previews cached by other services
        may remain.
      </p>
      <p>
        Auto-upload publishes completed captures to your selected server without another review. Turn it off
        before recording sensitive material or changing to a shared computer.
      </p>
    </>
  )
}
function ServerGuide() {
  return (
    <>
      <p>
        Run a single Rust service behind Caddy. It keeps the library in SQLite and stores media on disk or in
        a private bucket. Docker Compose includes the dashboard and HTTPS proxy.
      </p>
      <h2>1. Choose two addresses</h2>
      <p>
        Point your domain and its <code>web</code> subdomain at the same host. For example, use{' '}
        <code>clips.example.com</code> for the website and share links, with{' '}
        <code>web.clips.example.com</code> for your dashboard. Allow incoming TCP connections on ports 80 and
        443.
      </p>
      <h2>2. Prepare the server</h2>
      <p>
        On a host with Git, Docker and Compose, download the source. Use the same version for the web app,
        desktop client and server.
      </p>
      <Snippet>{`git clone --branch v${version} ${repository}.git
cd stillcut
cp .env.example .env
openssl rand -hex 32`}</Snippet>
      <p>
        Edit <code>.env</code>. Paste the generated private value into <code>STILLCUT_UPLOAD_KEY</code> and
        fill in the domain, operator name and contact address. Keep the key and file out of Git. The operator
        name and contact address appear on policy pages.
      </p>
      <Snippet>{`STILLCUT_DOMAIN=clips.example.com
STILLCUT_OPERATOR=Example Studio
STILLCUT_CONTACT=help@example.com
STILLCUT_UPLOAD_KEY=`}</Snippet>
      <p>
        Leave <code>STILLCUT_WEB_ORIGIN</code> unset for the default subdomain. Set it to an empty value for a
        single host. Review the terms, privacy policy and acceptable use policy for your deployment before
        opening it to others.
      </p>
      <h2>3. Start and verify</h2>
      <Snippet>{`docker compose up -d --build
docker compose ps
curl --fail https://clips.example.com/healthz`}</Snippet>
      <p>
        Open the dashboard. Under Settings → Server, enter your upload key. Pair additional devices with a
        one-time code to keep using that same library. Test sharing with a harmless sample, then revoke its
        link.
      </p>
      <h2>Backups and updates</h2>
      <p>
        Keep a consistent backup of the data volume, including SQLite and media, and your private
        configuration. Back up the bucket separately if you use one. Stop writes before a file-level backup.
        Test restoring to an isolated instance. Take a backup before updating the service or changing storage.
      </p>
      <p>
        For native binaries, import locations, upgrade steps and the full settings list, see the{' '}
        <a href={repository + '/blob/main/docs/self-hosting.md'}>operator guide</a>.
      </p>
    </>
  )
}
function StorageGuide() {
  const cfg = useConfig()
  const origins = Array.from(new Set([cfg.webOrigin || cfg.origin, cfg.origin]))
  return (
    <>
      <p>
        Use your own private bucket for project originals, published images and video. Give the Stillcut
        server a dedicated bucket credential. End users only receive a short-lived URL for their own upload.
      </p>
      <h2>Prepare a private bucket</h2>
      <p>
        Create a bucket with public access disabled. Issue object read and write credentials scoped to this
        bucket. Keep the access key ID and secret on the server. The desktop app and web dashboard never need
        them.
      </p>
      <h2>Configure the server</h2>
      <p>
        Set these variables in the private Compose <code>.env</code> file. Replace the blank values. For
        another S3-compatible service, replace the R2 account ID with <code>STILLCUT_S3_ENDPOINT</code> and
        set the provider’s region.
      </p>
      <Snippet>{`STILLCUT_APP_NETWORK=egress
STILLCUT_R2_ACCOUNT_ID=
STILLCUT_S3_BUCKET=stillcut-captures
STILLCUT_S3_REGION=auto
STILLCUT_S3_ACCESS_KEY_ID=
STILLCUT_S3_SECRET_ACCESS_KEY=`}</Snippet>
      <h2>Allow browser uploads</h2>
      <p>
        Allow the exact website and dashboard origins in your bucket’s CORS policy. Use your final HTTPS
        addresses. This example follows the current installation.
      </p>
      <Snippet>
        {JSON.stringify(
          [
            {
              AllowedOrigins: origins,
              AllowedMethods: ['PUT'],
              AllowedHeaders: ['Content-Type'],
              MaxAgeSeconds: 3600,
            },
          ],
          null,
          2,
        )}
      </Snippet>
      <p>
        Restart the service and check Settings → Integrations. Save a private project and open it from a
        paired device. See Cloudflare’s{' '}
        <a href="https://developers.cloudflare.com/r2/buckets/cors/">CORS guide</a> for allowed origin syntax.
      </p>
      <h2>Where the original goes</h2>
      <p>
        The client uploads directly to a temporary object. Your server reads and checks the file. A private
        save retains the original. Publishing creates a prepared image or video, a thumbnail and a revocable
        link. The server checks ownership or link expiry on reads and streams the media from the bucket.
      </p>
      <p>
        Keep existing bucket access available when changing configuration. Enabling a bucket affects new
        uploads. It does not move previously stored captures.
      </p>
    </>
  )
}
function ApiGuide() {
  const cfg = useConfig()
  return (
    <>
      <p>
        Publish a finished capture or synchronize a private project from your scripts. The same HTTP API
        serves the desktop and web apps.
      </p>
      <div className="docs-button-row">
        <a href="/openapi.json" className="btn ink" download>
          <Download size={15} />
          OpenAPI 3.1
        </a>
        <a className="btn" href={repository + '/blob/main/docs/api.md'}>
          Full API guide
          <ArrowUpRight size={15} />
        </a>
        <a className="btn" href="#mcp">
          MCP setup
        </a>
      </div>
      <h2>Create a scoped key</h2>
      <p>
        Open <a href="/app/settings?integrations">Settings → Integrations</a>, then choose New key. Pick one
        permission and an expiration. Save the token in a secret manager. Revoke it from the same screen when
        you’re done.
      </p>
      <ul>
        <li>
          <b>Publish captures</b> creates public links for finished files.
        </li>
        <li>
          <b>Read shared links</b> lists published items in your library.
        </li>
        <li>
          <b>Manage private projects</b> reads and writes originals and editable snapshots, including
          deletion.
        </li>
      </ul>
      <h2 id="mcp">Edit projects with MCP</h2>
      <p>
        Connect a local Model Context Protocol client to preview cuts, style screenshots and add solid
        redactions. The client sees timings, dimensions and edit summaries. The original, private text and
        thumbnails stay out of the tool results.
      </p>
      <ol>
        <li>
          Keep the files in <a href={repository + '/tree/main/tools/mcp'}>tools/mcp</a> together and use
          Node.js 22.12 or later. Set the script path and your Stillcut API origin in the example below.
        </li>
        <li>
          In Cloud projects, choose <b>Copy project ID</b>. Replace the example ID, separating multiple
          private project IDs with commas.
        </li>
        <li>
          Create a dedicated <b>Manage private projects</b> key. Inject it as <code>STILLCUT_MCP_KEY</code>{' '}
          through your client’s secret settings. Keep the key out of chat and configuration files.
        </li>
      </ol>
      <Snippet label="Copy MCP config">{mcpExample}</Snippet>
      <p>
        The key can manage the whole library. The local MCP server limits access to listed projects and starts
        read-only. To enable apply and undo, set <code>STILLCUT_MCP_WRITE</code> to <code>1</code> and restart
        the connection. Require approval for every change. If a cloud revision changes, preview again before
        saving. <a href={mcpGuide}>Read the MCP setup and editing guide</a>.
      </p>
      <h2>Publish an image</h2>
      <p>
        Set <code>STILLCUT_TOKEN</code> to a publishing key in your shell. Send the reviewed PNG as the raw
        request body. This example sets a lifetime of one day.
      </p>
      <Snippet>{`BASE='${cfg.origin}'
curl --fail-with-body -X POST \\
  -H "Authorization: Bearer $STILLCUT_TOKEN" \\
  -H "x-stillcut: 1" \\
  -H "Content-Type: image/png" \\
  --data-binary @reviewed.png \\
  "$BASE/api/uploads?kind=image&ttl=86400"`}</Snippet>
      <p>
        Use <code>/s/&#123;id&#125;</code> with the returned ID for the link page or{' '}
        <code>/m/&#123;id&#125;/shot.png</code> for the direct image. For MP4 use <code>kind=video</code> and
        the file path <code>clip.mp4</code>.
      </p>
      <h2>Common operations</h2>
      <div className="endpoint-table">
        {[
          ['GET', '/api/config', 'Server limits and enabled features'],
          ['GET', '/api/uploads', 'Shared items'],
          ['POST', '/api/storage/tickets', 'Direct upload URL'],
          ['POST', '/api/projects', 'Private original'],
          ['GET', '/api/projects/{id}/source', 'Private media, including ranges'],
          ['PATCH', '/api/projects/{id}', 'Save edits with revision'],
          ['DELETE', '/api/projects/{id}', 'Delete a private project'],
        ].map(([m, p, t]) => (
          <div key={m + p}>
            <b>{m}</b>
            <code>{p}</code>
            <span>{t}</span>
          </div>
        ))}
      </div>
      <p>
        Use <code>x-stillcut: 1</code> for every write. Send JSON for metadata changes. If a revision
        conflicts, fetch the current version and review the differences. Retrying with a newer revision
        without reviewing can overwrite another device’s work.
      </p>
    </>
  )
}
function DeviceGuide() {
  const cfg = useConfig()
  return (
    <>
      <p>
        Your library belongs to your connected devices. There is no email or password reset. Pair a second
        device before clearing app data or browser storage.
      </p>
      <h2 id="workspace">Organize your workspace</h2>
      <p>
        Open the <a href="/app">dashboard</a> and press <kbd>⌘ K</kbd> or <kbd>Ctrl K</kbd>. Search by title,
        tag or collection. You can also start a capture, create a blank canvas or browse templates from Quick
        find. Select a template to open a copy, or use its image button to start with a screenshot of your
        own.
      </p>
      <p>
        Choose <strong>Select projects</strong> to tag, favorite or group several projects. Collections hold
        references, so the same project can sit in two folders without duplicating the file. Removing a
        collection keeps your projects. These folders stay on this device.
      </p>
      <p>
        In Settings → General, change the theme, card density, counts and tags. Check available local space in
        Storage. Saving a project to the cloud and sharing a public link are separate actions.
      </p>
      <h2>Connect your first device</h2>
      <p>
        Open <a href="/app/settings">Settings → Server</a>. On desktop, enter <code>{cfg.origin}</code> and
        verify the host before connecting. Use the operator’s upload key when prompted. Opening another new
        library with that key creates a separate workspace.
      </p>
      <h2>Pair your dashboard</h2>
      <ol>
        <li>On a connected device, open Settings → Devices and create a pairing code.</li>
        <li>
          Open <a href={(cfg.webOrigin || cfg.origin) + '/app/settings'}>dashboard settings</a> on the other
          device. Choose Devices and enter the code within ten minutes.
        </li>
        <li>
          On the first device, finish pairing and check the new device label. Remove unfamiliar devices.
        </li>
      </ol>
      <p>
        Only give the code to a trusted device. A paired device can manage links, original files, projects and
        integration keys.
      </p>
      <h2>Save a private project</h2>
      <p>
        Open an edit and choose the cloud icon next to its name. Review the destination. Saving sends the
        original, including trimmed or covered material, together with your editable settings, preview, notes
        and transcript.
      </p>
      <p>
        On another device, open Cloud projects and choose the project. It downloads an editable local copy.
        Done saves changes back to your server. To stop syncing, use the cloud button in the editor.
      </p>
      <h2>Handle concurrent edits</h2>
      <p>
        If another device saves first, keep your edits locally or save a separate cloud copy. The newer cloud
        version remains available. When you need to publish an update, create a new share link and revoke the
        earlier link if necessary.
      </p>
    </>
  )
}
function ImportGuide() {
  return (
    <>
      <p>
        Bring together downloaded media and related text files without handing Stillcut a login to the
        original service.
      </p>
      <a className="btn ink" href="/app?import=library">
        <FolderInput size={16} />
        Import library
      </a>
      <h2>From Loom</h2>
      <p>
        Download the videos you’re allowed to export. Include matching SRT, VTT, transcript text and available
        CSV or JSON metadata. Keep filenames together, for example <code>Demo.mp4</code> and{' '}
        <code>Demo.srt</code>. See{' '}
        <a href="https://support.atlassian.com/loom/docs/download-your-loom-video/">
          Loom’s export instructions
        </a>
        .
      </p>
      <h2>From Cap</h2>
      <p>
        Choose the exported videos or a folder of <code>.cap</code> projects with rendered outputs. A render
        keeps the edits you see in Cap. It cannot recreate the original timeline.
      </p>
      <p>
        If you have a project without a render, choose Cap and then <strong>Review unedited takes</strong>.
        Stillcut checks the recording metadata locally and lists complete screen recordings it can identify.
        Each take needs your confirmation. These recordings may show trimmed or masked content. Camera and
        microphone sidecars stay out of the import. For fragmented or ambiguous recordings, export a video
        from Cap first.
      </p>
      <h2>Review before importing</h2>
      <p>
        Open Import library from the dashboard. Choose a source, then select files, a folder or a ZIP export.
        Stillcut reads the archive locally, one recording at a time. Extract password-protected archives
        yourself before importing.
      </p>
      <p>
        Check the preview list for duplicates and unmatched captions. If a video already has text burned into
        its frames, turn off adding captions to the timeline.
      </p>
      <p>
        Imported projects start local. Review notes under Export → View original. Choose the cloud button to
        sync selected projects. Stillcut does not import provider account settings, analytics, permissions,
        private links or comment threads.
      </p>
      <p>
        Read the <a href={repository + '/blob/main/docs/imports.md'}>file matching guide</a> for supported
        sidecars and limits.
      </p>
    </>
  )
}
function AiGuide() {
  return (
    <>
      <p>
        Transcription and suggested edits are optional. Start with subtitles you already have, run processing
        on your own hardware, or connect a provider. You can review every suggestion before changing a
        project.
      </p>
      <h2>Use your ChatGPT plan</h2>
      <p>
        In the desktop app, open Settings → Integrations and choose Continue with ChatGPT. Finish
        authorization in your browser and grant plan usage if eligible. The app stores its connection in the
        system credential store. You can manage usage or sign out in the same panel.
      </p>
      <p>
        Open a recording, choose Clips and review the transcript. Under AI edit, describe the highlight you
        want. Find highlights uses your eligible plan or credits and sends the reviewed transcript and
        request. The desktop plan connection stays on that device. See{' '}
        <a href="https://developers.openai.com/siwc/token-sharing-open-source">OpenAI’s plan usage guide</a>.
      </p>
      <h2>Transcribe on your own server</h2>
      <p>
        Save a video with audio to the private cloud first. In Clips choose Transcript, then Transcribe.
        Enable automatic transcription from Integrations to process future cloud saves. This includes muted
        and trimmed audio from the original recording.
      </p>
      <p>
        For local processing, install <a href="https://github.com/ggml-org/whisper.cpp">whisper.cpp</a> with a
        suitable model on the server. For Compose, put a compatible Linux CLI and model in the mounted
        directory as described in the operator guide.
      </p>
      <Snippet>{`STILLCUT_TRANSCRIBE=whisper
STILLCUT_WHISPER_BIN=/opt/whisper/whisper-cli
STILLCUT_WHISPER_MODEL=/opt/whisper/model.bin`}</Snippet>
      <h2>Configure optional server providers</h2>
      <p>
        Set <code>STILLCUT_EDIT_PROVIDER=ollama</code> and choose an installed instruction model with{' '}
        <code>STILLCUT_EDIT_MODEL</code>. Set the Ollama origin to an HTTPS endpoint or loopback. The server
        asks for short selections and restricts them to existing transcript lines.
      </p>
      <p>
        For hosted processing, set one or both options to <code>openai</code> and provide a private{' '}
        <code>STILLCUT_OPENAI_API_KEY</code> on the server. Enable outbound networking in Compose. These API
        requests use the operator’s API account and may cost money. Audio is sent in short segments with
        approximate caption timing. Review the text and timing before exporting.
      </p>
      <h2>Finish your clip</h2>
      <p>
        Preview suggested ranges. Save one as a separate project, join the selected highlights, or apply
        captions and export an SRT file. Nothing is published automatically by the editing assistant.
      </p>
    </>
  )
}
function Security() {
  return (
    <>
      <p>
        Keep personal information and recording links out of public issues. If a defect can expose media or
        affect someone else’s access, use our private channel.
      </p>
      <a className="btn ink" href={repository + '/security/advisories/new'}>
        Report privately <ArrowUpRight size={16} />
      </a>
      <h2>Coordinated disclosure</h2>
      <p>
        Use the latest Stillcut release or main branch and an isolated installation with synthetic data you
        control. Include the affected version, platform, impact and a minimal description. Please coordinate
        publication so maintainers and operators can prepare an update.
      </p>
      <p>
        The program gives no permission to access other installations, accounts, recordings, service providers
        or cloud buckets. Stop if you encounter someone else’s data. Keep it private and tell the maintainers.
      </p>
      <h2>Recognition and rewards</h2>
      <p>
        Maintainers may credit a confirmed original finding with your permission. There is no funded cash
        bounty. The <a href={repository + '/security/policy'}>full security policy</a> explains scope and
        reporting expectations.
      </p>
      <h2>Other reports</h2>
      <p>
        For an abusive or unwanted upload, <a href="/report">contact this server’s operator</a>. For a regular
        product bug, <a href={repository + '/issues/new/choose'}>open a public issue</a> using synthetic
        examples.
      </p>
    </>
  )
}
function Releases() {
  return (
    <>
      <p>Stillcut 1.0 brings the desktop recorder, editor and self-hosted dashboard together.</p>
      <a href={release} className="btn ink">
        View GitHub release <ArrowUpRight size={16} />
      </a>
      <ReleaseNotes />
      <h2>Compatibility</h2>
      <p>
        macOS builds use a local signature. Windows installers and portable builds have no Authenticode
        certificate. All in-app updates require a separate release signature. Mobile devices use the web app.
        Review the <a href="/download">platform notes</a> and{' '}
        <a href={repository + '/blob/main/docs/testing.md'}>test matrix</a> before rollout.
      </p>
    </>
  )
}
const content: Record<string, () => ReactNode> = {
  '/docs/screenshots': Screenshots,
  '/docs/recording': Recording,
  '/docs/sharing': Sharing,
  '/docs/self-hosting': ServerGuide,
  '/docs/storage': StorageGuide,
  '/docs/api': ApiGuide,
  '/docs/devices': DeviceGuide,
  '/docs/import': ImportGuide,
  '/docs/ai': AiGuide,
  '/security': Security,
  '/changelog': Releases,
}
export default function Guide({ page }: { page: string }) {
  if (page === '/docs') return <Directory />
  const Content = content[page]
  return (
    <div className="guide-layout site-wrap">
      <nav className="guide-nav" aria-label="Documentation">
        <a href="/docs">Documentation</a>
        {docs.map(([link, name]) => (
          <a href={link} key={link} aria-current={page === link ? 'page' : undefined}>
            {name}
          </a>
        ))}
        <a href="/changelog" aria-current={page === '/changelog' ? 'page' : undefined}>
          Release notes
        </a>
      </nav>
      <article className="site-doc">
        <h1>{pages[page][0]}</h1>
        <Content />
        <div className="guide-next">
          <a href="/docs">All guides</a>
          <a href="/help">
            Get help <ArrowRight size={15} />
          </a>
        </div>
      </article>
    </div>
  )
}
