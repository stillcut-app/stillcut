import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Badge } from '../components/ui/badge'
import { Button, buttonVariants } from '../components/ui/button'
import {
  ArrowUpRight,
  Download,
  Menu,
  X,
  Globe,
  Monitor,
  PanelsTopLeft,
  Server,
  Code2,
  FileArchive,
  ChevronDown,
} from '../icons'
import { mobile } from '../platform'
import { Logo, Spinner, useConfig } from '../ui'
import { pages, pageTitle, repository, release, version } from './catalog'
import { Home, Feature } from './Home'
import { ThemeControl } from './ThemeControl'
import '@fontsource/instrument-serif/latin-400-italic.css'
import './shadcn.css'
import './site.css'
import './paper.css'
const Help = lazy(() => import('./Help'))
const Policy = lazy(() => import('./Policy'))
const Report = lazy(() => import('./Report'))
const Guide = lazy(() => import('./Guide'))

function Header({ page }: { page: string }) {
  const [open, menu] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const cfg = useConfig()
  const dashboard = cfg.webOrigin && cfg.webOrigin !== cfg.origin ? cfg.webOrigin + '/app' : '/app'
  useEffect(() => {
    if (!open) return
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        menu(false)
        toggle.current?.focus()
      }
    }
    const leave = (e: PointerEvent) => {
      if (!(e.target as HTMLElement)?.closest('.site-top')) menu(false)
    }
    window.addEventListener('keydown', close)
    window.addEventListener('pointerdown', leave)
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('pointerdown', leave)
    }
  }, [open])
  return (
    <header className="site-top site-wrap" data-open={open}>
      <a href="/" title="Stillcut home">
        <Logo />
      </a>
      <nav aria-label="Main" id="site-links">
        {[
          ['/capture', 'Capture'],
          ['/editor', 'Editor'],
          ['/sharing', 'Sharing'],
          ['/docs', 'Docs'],
          ['/download', 'Downloads'],
        ].map(([path, name]) => (
          <a
            className={buttonVariants({ variant: 'ghost', className: 'site-link' })}
            href={path}
            key={path}
            aria-current={page === path || page.startsWith(path + '/') ? 'page' : undefined}
          >
            {name}
          </a>
        ))}
      </nav>
      <div className="site-access">
        <a data-slot="button" className={buttonVariants({ className: 'site-open' })} href={dashboard}>
          Open app <ArrowUpRight size={16} />
        </a>
        <Button
          variant="ghost"
          size="icon-lg"
          ref={toggle}
          className="site-toggle"
          aria-label="Menu"
          aria-expanded={open}
          aria-controls="site-links"
          onClick={() => menu(!open)}
        >
          {open ? <X size={20} /> : <Menu size={21} />}
        </Button>
      </div>
    </header>
  )
}

function Footer() {
  const columns = [
    [
      'Product',
      ['Capture', '/capture'],
      ['Editor', '/editor'],
      ['Sharing', '/sharing'],
      ['Downloads', '/download'],
      ['Release notes', '/changelog'],
    ],
    [
      'Resources',
      ['Documentation', '/docs'],
      ['Self-hosting', '/docs/self-hosting'],
      ['API', '/docs/api'],
      ['Help', '/help'],
      ['GitHub', repository],
    ],
    [
      'Trust',
      ['Security', '/security'],
      ['Terms', '/terms'],
      ['Privacy', '/privacy'],
      ['Acceptable use', '/aup'],
      ['Report abuse', '/report'],
    ],
  ] as const
  return (
    <footer className="paper-footer site-wrap">
      <div>
        <a href="/">
          <Logo />
        </a>
        <p>Screen capture on your terms.</p>
        <a className="version" href={release}>
          Version {version} <ArrowUpRight size={13} />
        </a>
        <ThemeControl />
      </div>
      {columns.map(([label, ...links]) => (
        <nav key={label} aria-label={label}>
          <b>{label}</b>
          {links.map(([name, href]) => (
            <a href={href} key={href}>
              {name}
            </a>
          ))}
        </nav>
      ))}
    </footer>
  )
}

const installers = [
  {
    system: 'macOS',
    detail: 'macOS 15 or later',
    label: 'Disk image',
    variants: [
      ['Apple silicon', 'Stillcut-mac-arm64.dmg'],
      ['Intel', 'Stillcut-mac-x64.dmg'],
    ],
  },
  {
    system: 'Windows',
    detail: 'Windows 10 or 11',
    label: 'Installer',
    variants: [
      ['x64', 'Stillcut-windows-x64.exe'],
      ['ARM64', 'Stillcut-windows-arm64.exe'],
      ['x64 portable', 'Stillcut-windows-x64.zip'],
      ['ARM64 portable', 'Stillcut-windows-arm64.zip'],
    ],
  },
  {
    system: 'Linux',
    detail: 'Debian 12 or later',
    label: 'Package',
    variants: [
      ['x64', 'Stillcut-linux-x64.deb'],
      ['ARM64', 'Stillcut-linux-arm64.deb'],
    ],
  },
] as const
function PackageLink({ file, label, primary = false }: { file: string; label: string; primary?: boolean }) {
  const cfg = useConfig()
  const local = cfg.downloads.includes(file)
  const url = local ? '/downloads/' + file : repository + '/releases/download/v' + version + '/' + file
  return (
    <a
      data-slot="button"
      className={buttonVariants({
        variant: primary ? 'default' : 'outline',
        size: 'sm',
        className: 'package-download' + (primary ? ' preferred' : ''),
      })}
      href={url}
      download={local ? file : undefined}
      aria-label={'Download ' + label}
    >
      <Download size={15} />
      Download
    </a>
  )
}
function Installer({ item, preferred }: { item: (typeof installers)[number]; preferred: boolean }) {
  const { system, variants } = item
  const [selected, choose] = useState(0)
  const [cpu, file] = variants[selected]!
  return (
    <div className="download-row desktop-package">
      <div>
        <strong>{system}</strong>
        <small>{item.detail}</small>
      </div>
      <label className="build-picker">
        <select
          value={selected}
          aria-label={system + ' build'}
          onChange={event => choose(Number(event.target.value))}
        >
          {variants.map(([name, file], index) => (
            <option key={file} value={index}>
              {name}
            </option>
          ))}
        </select>
        <ChevronDown size={15} aria-hidden="true" />
      </label>
      <PackageLink
        file={file}
        primary={preferred}
        label={system + ' ' + cpu + ' ' + (file.endsWith('zip') ? 'ZIP' : item.label)}
      />
    </div>
  )
}
const packages = [
  ['Desktop app', Monitor, []],
  [
    'Web capture',
    PanelsTopLeft,
    [['Chrome and Edge', 'Full-page browser extension', 'Stillcut-extension.zip']],
  ],
  [
    'Self-hosting',
    Server,
    [
      ['Self-hosted release', 'Source, setup files and downloads', 'Stillcut-selfhost.zip'],
      ['Mac server', 'Apple silicon · requires FFmpeg', 'Stillcut-server-mac-arm64.zip'],
      ['Linux server', 'x86-64 · requires FFmpeg', 'Stillcut-server-linux-amd64.tar.gz'],
      ['Linux server', 'ARM64 · requires FFmpeg', 'Stillcut-server-linux-arm64.tar.gz'],
    ],
  ],
  [
    'Developers',
    Code2,
    [
      ['Source code', 'Desktop, server, web and extension', 'Stillcut-source.zip'],
      ['Checksums', 'SHA-256 release hashes', 'SHA256SUMS'],
    ],
  ],
] as const
function Downloads() {
  const cfg = useConfig()
  const [group, select] = useState('Desktop app')
  const [platform, highlight] = useState('')
  useEffect(() => {
    if (!mobile) {
      const os = navigator.platform
      highlight(/^Mac/i.test(os) ? 'macOS' : /^Win/i.test(os) ? 'Windows' : /^Linux/i.test(os) ? 'Linux' : '')
    }
  }, [])
  return (
    <section className="downloads-v2 site-wrap">
      <div className="downloads-intro">
        <Badge variant="secondary" className="build-version">
          Version {version}
        </Badge>
        <h1>Get Stillcut</h1>
        <p>Install the recorder or start with a file in your browser. The same editor works in both.</p>
        <a className="btn ink" href="/app">
          <Globe size={16} />
          Open web app
          <ArrowUpRight size={14} />
        </a>
      </div>
      <div className="package-box">
        <nav aria-label="Download category">
          {packages.map(([category, Icon]) => (
            <Button
              variant="ghost"
              type="button"
              key={category}
              aria-pressed={group === category}
              onClick={() => select(category)}
            >
              <Icon size={16} />
              {category}
            </Button>
          ))}
        </nav>
        {packages.map(([category, , files]) => (
          <section hidden={category !== group} key={category} aria-label={category}>
            {category === 'Desktop app' && (
              <>
                {installers.map(item => (
                  <Installer key={item.system} item={item} preferred={platform === item.system} />
                ))}
                <details className="picker-help">
                  <summary>Which build do I need?</summary>
                  <p>
                    <b>Mac</b> — Open the Apple menu and choose About This Mac. Select Apple silicon for an
                    Apple M-series chip, or Intel for an Intel processor.
                  </p>
                  <p>
                    <b>Windows</b> — Look for System type in Settings → System → About. Pick the matching x64
                    or ARM64 installer. For a portable copy, choose a ZIP and extract the whole folder.
                  </p>
                  <p>
                    <b>Linux</b> — Run <code>uname -m</code>. Choose x64 for <code>x86_64</code> or ARM64 for{' '}
                    <code>aarch64</code>.
                  </p>
                </details>
              </>
            )}
            {files.map(([name, detail, file]) => {
              return (
                <div key={file} className="download-row">
                  <div>
                    <strong>{name}</strong>
                    <small>{detail}</small>
                  </div>
                  <PackageLink file={file} label={name + ' ' + detail} />
                </div>
              )
            })}
          </section>
        ))}
        <small className="release-origin">
          <FileArchive size={15} />
          <span>
            Files come from this server or the <a href={release}>GitHub release</a>.
          </span>
        </small>
      </div>
      <article className="download-notes site-doc">
        <h2>Before your first capture</h2>
        <p>
          Open the app and follow the permission guide. Allow screen recording to capture a display. You can
          skip microphone and camera access until you need them.
        </p>
        <details open={group === 'Desktop app'}>
          <summary>Desktop setup</summary>
          <p>
            <b>macOS</b> — Choose Apple silicon or Intel. Open the disk image and drag Stillcut to
            Applications. These builds are locally signed and have not been notarized. macOS can block them.
          </p>
          <p>
            <b>Windows</b> — Run the per-user installer or extract the entire portable ZIP. The app has no
            Authenticode certificate. Install the WebView2 runtime and FFmpeg with libx264 for recording.
          </p>
          <p>
            <b>Debian</b> — Install the .deb package for your processor with the system package manager. Use a
            graphical session with screen capture support. Some Wayland features depend on the desktop portal.
          </p>
        </details>
        <details>
          <summary>Phone and tablet</summary>
          <p>
            Open the web app. Use Add to Home Screen or Install in your browser for quick access. Import a
            recording from Photos or use the camera. Browsers without a screen picker can still edit existing
            files.
          </p>
        </details>
        <details open={group === 'Web capture'}>
          <summary>Chrome and Edge</summary>
          <p>
            Unzip the extension. In Manage extensions enable Developer mode, select Load unpacked and select
            that folder. Review its permissions and use <strong>{cfg.webOrigin || cfg.origin}</strong> as the
            editor address. <a href="/help#extension">Setup notes</a>
          </p>
        </details>
        <details open={group === 'Self-hosting'}>
          <summary>Connect your server</summary>
          <p>
            Set up HTTPS with the <a href="/docs/self-hosting">hosting guide</a>, then enter{' '}
            <strong>{cfg.origin}</strong> in desktop Settings → Server. Pair another device to open private
            cloud projects. You can always edit and export locally.
          </p>
        </details>
        <p>
          <a href="/docs">Read the guides</a> · <a href="/changelog">Release notes</a> ·{' '}
          <a href={repository + '/blob/main/LICENSE'}>Apache 2.0</a>
        </p>
      </article>
    </section>
  )
}

export default function Site({ page, ready }: { page: string; ready: boolean }) {
  useEffect(() => {
    document.title = pageTitle(page)
    if (location.hash === '#editor') document.getElementById('editor')?.scrollIntoView()
  }, [page])
  return (
    <div className="sc-site">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <Header page={page} />
      <Suspense
        fallback={
          <main id="content" aria-busy="true" className="demoload">
            <Spinner />
          </main>
        }
      >
        <main id="content" aria-busy={!ready}>
          {page === '/' ? (
            <Home />
          ) : page === '/capture' || page === '/editor' || page === '/sharing' ? (
            <Feature path={page} />
          ) : page === '/download' ? (
            <Downloads />
          ) : page === '/help' ? (
            <Help />
          ) : page === '/report' ? (
            <Report />
          ) : page.startsWith('/docs') || page === '/security' || page === '/changelog' ? (
            <Guide page={page} />
          ) : (
            <Policy page={page} title={pages[page]?.[0]} ready={ready} />
          )}
        </main>
      </Suspense>
      <Footer />
    </div>
  )
}
