import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Clapperboard,
  Cloud,
  Download,
  FileImage,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  Folders,
  GalleryVerticalEnd,
  ImagePlus,
  LayoutTemplate,
  Link2,
  PanelLeft,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
  SquareDashed,
  SquarePen,
  Star,
  Video,
  X,
  type WebIcon,
} from '../icons'
import { desktop, fmtBytes, mac, mobile, type Library } from '../platform'
import type { Saved } from '../projects'
import { Dialog, IconButton, Logo, PageLink, useConfig } from '../ui'
import { collectionKey, type Collections, type Section } from './collections'

type Link = { key: Section; name: string; icon: WebIcon; compact?: string; count?: number }
type Choice = {
  title: string
  detail: string
  keywords?: string
  action: () => void
  icon: WebIcon
  thumb?: string
}
interface Props {
  projects: Saved[]
  groups: Collections
  library?: Library
  counts: boolean
  section: Section
  visit: (to: Section) => void
  newFolder: () => void
  settings: () => void
  migrate: () => void
  upload: () => void
  capture: (kind: 'image' | 'video' | 'camera') => void
  blank: () => void
  open: (id: string) => void
  compact: boolean
  toggle: () => void
  canDisplay: boolean
  projectError?: string
}

function QuickFind({ options, close }: { options: Choice[]; close: () => void }) {
  const [query, search] = useState('')
  const [focus, move] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/)
    const matching: Choice[] = []
    for (const entry of options) {
      const label = [entry.title, entry.detail, entry.keywords || ''].join(' ').toLowerCase()
      if (words.every(w => label.includes(w))) matching.push(entry)
      if (matching.length === 40) break
    }
    return matching
  }, [options, query])
  const position = Math.min(focus, results.length - 1)
  useEffect(() => {
    input.current?.focus()
  }, [])
  useEffect(() => {
    document.getElementById('find-entry-' + position)?.scrollIntoView({ block: 'nearest' })
  }, [position, query])
  function choose(entry: Choice) {
    close()
    entry.action()
  }
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !results.length) return
    if (e.key === 'Enter') {
      e.preventDefault()
      choose(results[position])
      return
    }
    const direction = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (direction) {
      e.preventDefault()
      move((position + direction + results.length) % results.length)
    }
  }
  return (
    <Dialog title="Quick find" header={false} onClose={close} className="dash-find">
      <div className="dash-query">
        <Search size={20} />
        <input
          aria-label="Find projects and actions"
          role="combobox"
          aria-controls="find-entries"
          aria-expanded="true"
          aria-activedescendant={results.length ? 'find-entry-' + position : undefined}
          aria-autocomplete="list"
          type="text"
          autoComplete="off"
          autoCorrect="off"
          placeholder="Find projects, collections or actions"
          ref={input}
          value={query}
          onChange={e => {
            search(e.target.value)
            move(0)
          }}
          onKeyDown={key}
        />
        <IconButton label="Close" onClick={close}>
          <X size={16} />
        </IconButton>
      </div>
      <div role="listbox" aria-label="Results" id="find-entries">
        {results.map((entry, i) => (
          <div
            id={'find-entry-' + i}
            key={i}
            role="option"
            aria-selected={position === i}
            onMouseMove={() => {
              if (position !== i) move(i)
            }}
            onClick={() => choose(entry)}
          >
            {entry.thumb ? <img src={entry.thumb} alt="" /> : <entry.icon size={19} />}
            <span>{entry.title}</span>
            <small>{entry.detail}</small>
          </div>
        ))}
      </div>
      {!results.length && <p className="dash-find-none">No match. Try a project name, tag, or action.</p>}
      <div className="dash-find-help">
        <span>↑ ↓ Navigate</span>
        <span>↵ Open</span>
        <span>Esc Close</span>
      </div>
    </Dialog>
  )
}

export function Navigation(props: Props) {
  const {
    projects,
    groups,
    library,
    counts,
    section,
    visit,
    newFolder,
    settings,
    migrate,
    upload,
    capture,
    blank,
    open,
    compact,
    toggle,
    canDisplay,
  } = props
  const cfg = useConfig()
  const [find, showFind] = useState(false)
  const [locations, showLocations] = useState(false)
  const [showFolders, expand] = useState(true)
  const links: Link[] = [
    { key: 'local', name: 'Projects', icon: GalleryVerticalEnd, count: projects.length },
    { key: 'favorites', name: 'Favorites', icon: Star, count: projects.filter(item => item.star).length },
    { key: 'clips', name: 'Clips', icon: Clapperboard, count: projects.filter(item => item.clip).length },
    { key: 'templates', name: 'Templates', icon: LayoutTemplate },
    { key: 'cloud', name: 'Cloud projects', compact: 'Cloud', icon: Cloud },
    { key: 'remote', name: 'Shared', icon: Link2, count: library?.items.length },
  ]
  const visible = useMemo(() => new Set(projects.map(p => p.id)), [projects])
  const folderLinks = useMemo(
    () =>
      groups.folders.map(f => ({ ...f, count: f.items.reduce((n, id) => n + Number(visible.has(id)), 0) })),
    [groups.folders, visible],
  )
  const folderSelected = section.startsWith('collection:')
  useEffect(() => {
    if (folderSelected) expand(true)
  }, [section, folderSelected])
  useEffect(() => {
    function key(e: globalThis.KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        document.querySelector('dialog[open],.sc-delivery,.sc-importing')
      )
        return
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        showFind(true)
      }
      if (e.key === '\\' && (e.metaKey || e.ctrlKey) && window.matchMedia('(min-width:861px)').matches) {
        e.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [toggle])
  function go(key: Section) {
    visit(key)
    showLocations(false)
  }
  const commands = (): Choice[] => {
    const local: Choice[] = projects.map(item => ({
      title: item.title,
      icon: item.seconds ? Film : FileImage,
      detail: 'Project',
      keywords: item.tags.join(' '),
      thumb: item.thumb,
      action: () => open(item.id),
    }))
    return [
      {
        title: canDisplay ? 'Take a screenshot' : 'Open a photo',
        detail: 'Create',
        icon: SquareDashed,
        action: canDisplay ? () => capture('image') : upload,
      },
      {
        title: canDisplay ? 'Record screen' : 'Record camera',
        detail: 'Create',
        icon: Video,
        action: () => capture(canDisplay ? 'video' : 'camera'),
      },
      { title: 'Import file', detail: 'Create', icon: ImagePlus, action: upload },
      { title: 'Blank canvas', detail: 'Create', icon: SquarePen, action: blank },
      ...local.slice(0, 4),
      ...links.map(({ key, name, icon }) => ({ title: name, detail: 'Go to', icon, action: () => go(key) })),
      { title: 'New collection', detail: 'Organize', icon: FolderPlus, action: newFolder },
      {
        title: 'Import library',
        detail: 'Open',
        keywords: 'Loom Cap ZIP backup',
        icon: FolderInput,
        action: migrate,
      },
      {
        title: 'Settings',
        detail: 'Open',
        keywords: 'theme shortcuts defaults server devices cloud keys MCP integrations',
        icon: Settings2,
        action: settings,
      },
      ...groups.folders.map(f => ({
        title: f.name,
        detail: 'Collection',
        icon: Folder,
        action: () => go(collectionKey(f.id)),
      })),
      ...local.slice(4),
    ]
  }
  const navButton = ({ key, name, icon: Icon, compact: short, count }: Link) => (
    <button
      key={key}
      type="button"
      onClick={() => go(key)}
      aria-current={section === key ? 'page' : undefined}
      aria-label={name}
      title={name}
      className={'dash-nav dash-link-' + key}
      data-count={
        counts && count !== undefined && (!props.projectError || key === 'remote') ? count : undefined
      }
    >
      <Icon size={19} weight={section === key ? 'duotone' : 'regular'} />
      <span className={short ? 'nav-long' : ''}>{name}</span>
      {short && <span className="nav-short">{short}</span>}
    </button>
  )
  const folders = folderLinks.map(f => (
    <button
      type="button"
      className="dash-nav"
      onClick={() => go(collectionKey(f.id))}
      key={f.id}
      aria-label={f.name}
      title={f.name}
      aria-current={section === collectionKey(f.id) ? 'page' : undefined}
      data-count={counts && !props.projectError ? f.count : undefined}
    >
      <Folder size={19} color={f.color} weight={section === collectionKey(f.id) ? 'fill' : 'duotone'} />
      <span>{f.name}</span>
    </button>
  ))
  const createFolder = () => {
    showLocations(false)
    newFolder()
  }
  const storage = library && !!cfg.libraryLimit && (
    <button className="rail-quota" title="View shared links" onClick={() => go('remote')}>
      <span>
        <Cloud size={15} /> Server storage
      </span>
      <progress
        max={cfg.libraryLimit}
        value={Math.min(cfg.libraryLimit, library.used)}
        aria-label="Server storage used"
      />
      <small>
        {fmtBytes(library.used)} of {fmtBytes(cfg.libraryLimit)}
      </small>
    </button>
  )
  const kbd = mac ? '⌘ K' : 'Ctrl K'
  return (
    <header className="lib-top" data-tauri-drag-region="">
      <div className="rail-heading" data-tauri-drag-region="">
        {desktop ? (
          <button onClick={() => capture('image')} title="Open recorder">
            <Logo />
          </button>
        ) : (
          <a href={cfg.origin + '/'} title="Stillcut home">
            <Logo />
          </a>
        )}
        <IconButton
          className="rail-toggle"
          label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={toggle}
        >
          {compact ? <PanelLeft size={19} /> : <PanelLeftClose size={19} />}
        </IconButton>
      </div>
      <button
        className="quick-find"
        type="button"
        aria-label="Quick find"
        aria-keyshortcuts={mac ? 'Meta+k' : 'Control+k'}
        title={'Quick find (' + kbd + ')'}
        onClick={() => showFind(true)}
      >
        <Search size={18} />
        <span>Quick find</span>
        <kbd aria-hidden="true" data-key={kbd} />
      </button>
      <nav className="project-sections" aria-label="Library section">
        <span className="rail-label">Library</span>
        {links.slice(0, 4).map(navButton)}
        <span className="rail-label">Online</span>
        {links.slice(4).map(navButton)}
        <button
          type="button"
          className={'dash-nav locations-link' + (folderSelected ? ' chosen' : '')}
          onClick={() => showLocations(true)}
          aria-label="Collections"
          title="Collections"
        >
          <Folders size={19} weight={folderSelected ? 'duotone' : 'regular'} />
          <span>Collections</span>
        </button>
        <div className="folder-links">
          <div className="rail-label">
            <button type="button" aria-expanded={showFolders} onClick={() => expand(!showFolders)}>
              <ChevronRight size={13} /> Collections
            </button>
            <IconButton label="New collection" onClick={createFolder}>
              <Plus size={16} />
            </IconButton>
          </div>
          {showFolders &&
            (folders.length ? (
              folders
            ) : (
              <button type="button" className="dash-nav add-first" onClick={createFolder}>
                <FolderPlus size={19} />
                <span>Create collection</span>
              </button>
            ))}
        </div>
      </nav>
      <div className="lib-menu">
        {storage}
        <button
          type="button"
          className="dash-nav library-import"
          onClick={migrate}
          title="Import library"
          aria-label="Import library"
        >
          <FolderInput size={19} />
          <span>Import library</span>
        </button>
        <PageLink path="/docs" className="dash-nav library-docs">
          <BookOpen size={19} />
          <span>Guides</span>
          <ArrowUpRight size={14} className="nav-external" />
        </PageLink>
        {!desktop && !mobile && (
          <PageLink path="/download" className="dash-nav library-download">
            <Download size={19} />
            <span>Downloads</span>
            <ArrowUpRight size={14} className="nav-external" />
          </PageLink>
        )}
        <IconButton label="Settings" className="dash-nav dash-settings" onClick={settings}>
          <Settings2 size={19} />
          <span>Settings</span>
        </IconButton>
      </div>
      {find && <QuickFind options={commands()} close={() => showFind(false)} />}
      {locations && (
        <Dialog title="Collections" className="rail-locations" onClose={() => showLocations(false)}>
          <button className="dash-nav create-group" onClick={createFolder}>
            <FolderPlus size={19} />
            New collection
          </button>
          {folders}
          {groups.problem && <p className="sub">{groups.problem}</p>}
          <div className="small-links">
            {navButton(links[3])}
            <PageLink path="/docs" className="dash-nav">
              <BookOpen size={19} />
              <span>Guides</span>
            </PageLink>
            {!desktop && (
              <PageLink path="/download" className="dash-nav">
                <Download size={19} />
                <span>Downloads</span>
              </PageLink>
            )}
          </div>
        </Dialog>
      )}
    </header>
  )
}
