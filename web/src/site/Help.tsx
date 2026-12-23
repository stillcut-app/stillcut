import { useEffect } from 'react'
import { fmtBytes } from '../platform'
import { useConfig } from '../ui'
export default function Help() {
  const cfg = useConfig()
  useEffect(() => {
    const el = document.getElementById(location.hash.slice(1))
    el?.scrollIntoView()
  }, [])
  return (
    <article className="site-doc">
      <h1>Stillcut help</h1>
      <p>
        Start in the <a href="/app">web app</a>, open the <a href="/app?demo">sample project</a> or install a{' '}
        <a href="/download">desktop build</a>.
      </p>
      <nav className="doc-toc">
        {[
          ['capture', 'Capture'],
          ['shortcuts', 'Shortcuts'],
          ['extension', 'Web pages'],
          ['sharing', 'Discord'],
          ['devices', 'Devices'],
          ['hosting', 'Self-hosting'],
        ].map(([id, label]) => (
          <a href={'#' + id} key={id}>
            {label}
          </a>
        ))}
      </nav>
      <h2 id="capture">Capture and edit</h2>
      <p>
        Choose Screenshot or Record. Pick a source, grant permission for the inputs you need and start. For an
        area, drag to draw your selection. In a desktop browser, select the screen, window or tab in the
        browser picker. If the browser doesn’t support screen capture, import a file from your device.
      </p>
      <p>
        On macOS, use <strong>Choose with macOS</strong> to grant access to one source. For ongoing access,
        open System Settings, go to Privacy &amp; Security and select Screen &amp; System Audio Recording.
        Enable the exact Stillcut app you’re running, then quit it from the tray and reopen it. A different
        local build can need fresh approval. Read the <a href="/docs/recording">recording guide</a> for
        platform details.
      </p>
      <p>
        Use a solid redaction to hide sensitive information. Review every frame of a moving recording before
        you share. Pixelation can leave details recognizable. The editor keeps the original on this device so
        you can undo changes.
      </p>
      <p>
        Choose Static for an image or Motion for a video. Add a background, adjust the frame, or use the
        timeline to split a clip and add zooms and captions. Done saves a local project. Export creates a
        separate file. Share link renders the selected output and uploads it.
      </p>
      <p>
        To inspect your source, open the menu next to Export and choose View original. The original shows the
        unedited capture, including any parts hidden in your project.
      </p>
      <p>
        Missing audio? Check the selected microphone and make sure the browser or desktop picker offers system
        audio for that source. For long clips, keep Stillcut in the foreground during export. If MP4 encoding
        is unavailable, try WebM and share it to create an MP4 on the server.
      </p>
      <h2 id="shortcuts">Keyboard shortcuts</h2>
      <p>
        Use ⌘ on Mac and Ctrl on Windows or Linux. To change the desktop defaults, open Settings → General →
        Keyboard shortcuts → Edit. Select an action, press the new keys and choose Save changes. Backspace
        clears an assignment. Escape cancels the key change.
      </p>
      <p>
        System-wide shortcuts work while Stillcut is running. For shortcuts marked In Stillcut, bring the
        window to the front first. This includes Wayland desktops. If another screenshot tool uses Print
        Screen on Windows or Linux, try a different combination.
      </p>
      <ul>
        <li>
          <kbd>⌘/Ctrl Shift 2</kbd> — Area screenshot
        </li>
        <li>
          <kbd>⌘/Ctrl Shift 6</kbd> — Start or stop recording
        </li>
        <li>
          <kbd>⌘/Ctrl Shift 7</kbd> — Save replay
        </li>
        <li>
          <kbd>⌘/Ctrl I</kbd> — Import into the library
        </li>
        <li>
          <kbd>⌘/Ctrl Z</kbd> — Undo. Hold Shift to redo.
        </li>
        <li>
          <kbd>⌘/Ctrl C</kbd> — Copy the edited image in Static mode
        </li>
        <li>
          <kbd>⌘/Ctrl S</kbd> — Save a PNG in Static mode or open Export in Motion mode
        </li>
        <li>
          <kbd>⌘/Ctrl Shift S</kbd> — Choose export settings
        </li>
        <li>
          <kbd>Space</kbd> — Play or pause when the canvas has focus
        </li>
        <li>
          <kbd>←</kbd> <kbd>→</kbd> — Step through a recording. Hold Shift to seek one second.
        </li>
        <li>
          <kbd>S</kbd> — Split at the playhead
        </li>
        <li>
          <kbd>Z</kbd> — Add zoom
        </li>
        <li>
          <kbd>T</kbd> — Add a caption or text
        </li>
        <li>
          <kbd>Delete</kbd> — Remove the selection
        </li>
      </ul>
      <h2 id="extension">Full-page screenshots</h2>
      <p>
        The <a href="/download">Web capture extension</a> for desktop Chrome and Edge can take a full-page
        screenshot or just the viewport. It uses the debugger permission to change the selected tab’s layout
        and capture it. Install only a copy you trust. Your browser can show a debugging notice while it’s
        active.
      </p>
      <p>
        Choose a screen size and appearance. Scroll through long pages first if images load lazily. Dark mode
        depends on the website. Save a PNG or send it to the Stillcut editor. Set the editor address to{' '}
        <strong>{cfg.webOrigin || cfg.origin}</strong>. Check the URL and review the image for private
        content.
      </p>
      <h2 id="sharing">Sharing in Discord</h2>
      <p>
        In Export choose Share link and review the result. Paste the copied URL into a channel where you have
        permission to embed links. To share the file itself, copy Direct PNG or Direct MP4 from the Shared
        tab. A link preview depends on the receiving app, its settings and its cache.
      </p>
      <p>
        Discord needs an internet-accessible HTTPS address. A local address, sign-in page, VPN or bot filter
        can prevent a preview. Test the link in a private browser window.{' '}
        <a
          href="https://support.discord.com/hc/en-us/articles/42500550752919-About-Discord-Link-Previews-and-the-Discordbot"
          target="_blank"
          rel="noreferrer"
        >
          Discord’s preview guide
        </a>
      </p>
      <p>
        Anyone with a working link can see and download its contents. Auto-upload is off by default. When
        enabled it sends a completed capture immediately, before you can review it in the editor. To revoke
        access, open Shared → Manage link and delete it. Chat previews and copies saved elsewhere may remain.
      </p>
      <p>
        Choose Allow comments and reactions before publishing or later under Link settings. Viewers can
        comment and add a timestamp on a video. Turning feedback off hides it. Clear feedback deletes it.
      </p>
      <h2 id="devices">Link your devices</h2>
      <p>
        Open Settings → Devices on the device that owns your links. Create a one-use pairing code and keep the
        window open. On the other device connect to the same server and enter the code under Devices. A paired
        device can manage and delete your uploads. Never post this code in chat.
      </p>
      <p>
        Local projects stay on their original device. Export important work before removing the app or
        clearing site data. Losing your last session can leave you without access to manage older uploads.
        Contact the operator with the link if you need help removing it.
      </p>
      <h2 id="hosting">Run your own server</h2>
      <p>
        Get the <a href="/download">source bundle</a> and unpack it. For public access, point a domain at your
        host and install Docker with Compose. Copy the example configuration, fill in your domain, operator
        contact and a private upload key, then start the services.
      </p>
      <pre>
        cp .env.example .env{'\n'}# Edit .env before starting{'\n'}docker compose up -d --build
      </pre>
      <p>
        The included reverse proxy handles HTTPS. Keep ports 80 and 443 reachable and the internal media
        server private. Review the policies, backup instructions and moderation commands in the release guide
        before inviting users.
      </p>
      <p>
        To run a development copy, install Rust, Node.js 22.12 or later and FFmpeg with H.264 and AAC support.
        From the project folder run
      </p>
      <pre>
        npm ci{'\n'}npm run build{'\n'}npm start
      </pre>
      <p>
        The local default is <code>http://127.0.0.1:4123</code>. In the desktop app open Settings → Server and
        enter the server origin. A new server turns off auto-upload.
      </p>
      <h2>This server</h2>
      <p>
        {cfg.operator} runs <strong>{cfg.origin}</strong>. Each upload may be up to {fmtBytes(cfg.limit)} and{' '}
        {Math.floor(cfg.seconds / 60)} minutes long. Each library holds up to {cfg.maxItems} captures or{' '}
        {fmtBytes(cfg.libraryLimit)}.{' '}
        {cfg.uploadKey
          ? 'An upload key is required to create a library.'
          : 'No upload key is required to create a library.'}
      </p>
      <p>
        {cfg.contact && (
          <>
            Contact <a href={'mailto:' + cfg.contact}>{cfg.contact}</a> or{' '}
          </>
        )}
        <a href="/report">Report a capture</a>.
      </p>
      <p>
        <a href="/third-party.txt">Third-party licenses and artwork credits</a>
      </p>
    </article>
  )
}
