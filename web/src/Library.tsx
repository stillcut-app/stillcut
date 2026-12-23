import { lazy, Suspense, useMemo, useState } from 'react'
import type { GuideEdit } from './guides/GuideEditor'
import {
  ArrowUpRight,
  ChevronRight,
  CloudOff,
  Cloud,
  Clapperboard,
  FolderInput,
  BookOpen,
  Copy,
  Download,
  Ellipsis,
  FileImage,
  Film,
  HardDrive,
  ImagePlus,
  LayoutGrid,
  Link2,
  List,
  Play,
  Plus,
  RefreshCcw,
  Search,
  ScanSearch,
  Settings2,
  SquareDashed,
  Star,
  Trash2,
  Upload,
  Video,
} from 'lucide-react'
import {
  api,
  copy,
  desktop,
  desktopMac,
  direct,
  fmtBytes,
  fmtTime,
  href,
  message,
  mobile,
  niceDate,
  save,
  shareUrl,
  thumbnail,
  type Item,
  type Library,
} from './platform'
import { deleteProject, projectById, updateInfo, type Preferences, type Saved, type Work } from './projects'
import {
  Confirm,
  Dialog,
  ErrorText,
  IconButton,
  Logo,
  Options,
  PageLink,
  Select,
  Spinner,
  Toggle,
  useConfig,
  useToast,
} from './ui'
import { LinkPanel } from './Publish'
const CloudProjects = lazy(() => import('./cloud/CloudProjects'))
const Pictures = lazy(() => import('./search/Pictures'))

type Props = {
  projects: Saved[]
  library?: Library
  section: 'local' | 'remote' | 'cloud' | 'favorites' | 'clips'
  viewSection: (val: Props['section']) => void
  migrate: () => void
  prefs: Preferences
  error: string
  localError: string
  locked: boolean
  connecting: boolean
  open: (item: Work) => void
  refreshLocal: () => Promise<void>
  refreshServer: () => Promise<void>
  sample: () => void
  settings: () => void
  upload: () => void
  capture: (kind: 'image' | 'video' | 'camera') => void
  updated: (item: Item | null, id: string) => void
}
type FileView = { type: 'remote'; item: Item } | { type: 'local'; item: Saved }
const GuideEditor = lazy(() => import('./guides/GuideEditor'))
function Details({
  value,
  findSimilar,
  onClose,
  updated,
  refreshLocal,
  prefs,
}: Pick<Props, 'updated' | 'refreshLocal' | 'prefs'> & {
  value: FileView
  onClose: () => void
  findSimilar: (s: Saved) => void
}) {
  const [title, rename] = useState(value.item.title)
  const [tags, setTags] = useState(value.type === 'local' ? value.item.tags.join(', ') : '')
  const [expiry, change] = useState<number>()
  const [feedback, allowFeedback] = useState(value.type === 'remote' && value.item.feedback)
  const [guide, editGuide] = useState<GuideEdit>({})
  const [clearing, clear] = useState(false)
  const [item, show] = useState(value)
  const [error, setError] = useState('')
  const [deletePrompt, setDelete] = useState(false),
    [busy, setBusy] = useState(false),
    [editing, edit] = useState(value.type === 'local')
  const toast = useToast()
  const key = value.item.id
  const local = value.type === 'local'
  const apply = async () => {
    setBusy(true)
    setError('')
    try {
      if (value.type === 'local') {
        const clean = [
          ...new Set(
            tags
              .split(',')
              .map(s => s.trim().replace(/^#/, '').slice(0, 40))
              .filter(Boolean),
          ),
        ].slice(0, 14)
        await updateInfo({ ...value.item, title: title.trim(), tags: clean })
        await refreshLocal()
        onClose()
      } else {
        if (guide.error) throw new Error(guide.error)
        const next = await api<Item>('/api/uploads/' + key, 'PATCH', {
          guide: guide.value,
          title: title.trim(),
          ttl: expiry,
          feedback,
        })
        change(undefined)
        editGuide({})
        updated(next, key)
        show({ type: 'remote', item: next })
        edit(false)
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    if (local) {
      await deleteProject(value.item)
      await refreshLocal()
    } else {
      await api('/api/uploads/' + key, 'DELETE')
      updated(null, key)
    }
    toast(local ? 'Project deleted' : 'Share link deleted')
    onClose()
  }
  return (
    <Dialog
      title={local ? 'Project details' : editing ? 'Link settings' : 'Shared capture'}
      onClose={onClose}
      locked={busy}
      className="publish-dialog"
    >
      <div className="dialog-content">
        {item.type === 'remote' && !editing && <LinkPanel item={item.item} initial={prefs.direct} />}
        {item.type === 'local' && item.item.thumb && (
          <div className="publish-thumb">
            <img src={item.item.thumb} alt="Project preview" />
          </div>
        )}
        {editing && (
          <>
            <label className="field">
              Title
              <input
                className="textbox"
                value={title}
                onChange={e => rename(e.target.value)}
                maxLength={100}
                onKeyDown={e => {
                  if (e.key === 'Enter' && title.trim()) void apply()
                }}
              />
            </label>
            {local ? (
              <label className="field">
                Tags
                <input
                  className="textbox"
                  aria-label="Tags"
                  placeholder="Design, bugs, walkthroughs"
                  value={tags}
                  onChange={e => setTags(e.target.value)}
                />
                <small className="sub">Separate tags with commas.</small>
              </label>
            ) : (
              <div className="link-row">
                <span>Change expiry</span>
                <Select
                  label="Change expiry"
                  value={expiry ?? -1}
                  options={[
                    [-1, 'Keep current'],
                    [0, 'Never'],
                    [3600, '1 hour'],
                    [86400, '1 day'],
                    [604800, '7 days'],
                    [2592000, '30 days'],
                  ]}
                  onChange={v => change(v === '-1' ? undefined : Number(v))}
                />
              </div>
            )}
          </>
        )}
        {!local && editing && (
          <>
            {item.type === 'remote' && item.item.video && (
              <Suspense>
                <GuideEditor item={item.item} onChange={editGuide} />
              </Suspense>
            )}
            <div className="link-row">
              <span>Allow comments and reactions</span>
              <Toggle label="Allow feedback" checked={feedback} onChange={allowFeedback} />
            </div>
            <div className="link-row">
              <span className="sub">Turning feedback off hides it.</span>
              <button className="link danger" onClick={() => clear(true)}>
                Clear feedback
              </button>
            </div>
          </>
        )}
        {item.type === 'local' && item.item.thumb && (
          <button type="button" className="btn small" disabled={busy} onClick={() => findSimilar(item.item)}>
            <ScanSearch size={16} />
            Find similar
          </button>
        )}
        {local && (
          <p className="sub">
            Original and edits are stored on this device. Shared versions are managed separately.
          </p>
        )}
        <ErrorText error={error} />
      </div>
      <div className="dialog-actions">
        <IconButton
          label={local ? 'Delete project' : 'Delete link'}
          className="danger"
          disabled={busy}
          onClick={() => setDelete(true)}
        >
          <Trash2 size={17} />
        </IconButton>
        <span className="spacer" />
        {local && (
          <button
            className="btn quiet"
            onClick={() =>
              projectById(key)
                .then(w => save(w.source, w.title))
                .catch(e => toast(message(e), true))
            }
          >
            Save original
          </button>
        )}
        {editing ? (
          <button className="btn primary" disabled={!title.trim() || busy} onClick={apply}>
            {busy && <Spinner size={15} />}Save changes
          </button>
        ) : (
          <>
            <button className="btn" onClick={() => edit(true)}>
              <Settings2 size={15} />
              Link settings
            </button>
            <button className="btn primary" onClick={onClose}>
              Done
            </button>
          </>
        )}
      </div>
      {clearing && (
        <Confirm
          title="Clear all feedback?"
          label="Clear feedback"
          body="All comments and reactions on this link will be permanently deleted."
          onConfirm={async () => {
            await api('/api/uploads/' + key, 'PATCH', { clearFeedback: true })
            toast('Feedback cleared')
          }}
          onClose={() => clear(false)}
        />
      )}
      {deletePrompt && (
        <Confirm
          title={local ? 'Delete project?' : 'Delete share link?'}
          body={
            local
              ? 'The source and edits on this device will be deleted. Published versions will stay online.'
              : 'This removes the hosted file, preview and feedback. Copies saved by other people or chat services may remain.'
          }
          label={local ? 'Delete project' : 'Delete link'}
          onConfirm={remove}
          onClose={() => setDelete(false)}
        />
      )}
    </Dialog>
  )
}

export function LibraryView(props: Props) {
  const {
    projects,
    library,
    locked,
    section,
    viewSection,
    prefs,
    settings,
    upload,
    capture,
    open,
    refreshServer,
    refreshLocal,
    localError,
    error,
    connecting,
  } = props
  const shared = section === 'remote'
  const viewShared = (v: boolean) => viewSection(v ? 'remote' : 'local')
  const [query, search] = useState(''),
    [star, favorites] = useState(false)
  const [filter, limit] = useState('all'),
    [order, sort] = useState('new')
  const [layout, grid] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('sc-view') === 'list' ? 'list' : 'grid'
    } catch {
      return 'grid'
    }
  })
  const [details, setDetails] = useState<FileView>()
  const [reference, compare] = useState<Saved>()
  const toast = useToast(),
    cfg = useConfig()
  const all = useMemo<FileView[]>(
    () =>
      shared
        ? (library?.items || []).map(item => ({ type: 'remote', item }))
        : projects
            .filter(x => (section === 'clips' ? x.clip : section === 'favorites' ? x.star : true))
            .map(item => ({ type: 'local', item })),
    [shared, library, projects, section],
  )
  const empty = !all.length
  const term = query.trim().toLowerCase()
  const files = useMemo(
    () =>
      all
        .filter(v => {
          const info = v.item
          const video = v.type === 'local' ? v.item.seconds > 0 : v.item.video
          return (
            (v.type === 'remote' || !star || v.item.star) &&
            (filter === 'all' || (filter === 'video') === video) &&
            [info.title, ...(v.type === 'local' ? v.item.tags : [])].join(' ').toLowerCase().includes(term)
          )
        })
        .sort((a, b) => {
          if (order === 'name') return a.item.title.localeCompare(b.item.title)
          const t = (v: FileView) => (v.type === 'local' ? v.item.updated : v.item.created)
          return (t(b) - t(a)) * (order === 'new' ? 1 : -1)
        }),
    [all, term, filter, star, order],
  )
  const tabs = [
    { key: 'local', icon: HardDrive, name: 'Projects' },
    { key: 'favorites', icon: Star, name: 'Favorites' },
    { key: 'clips', icon: Clapperboard, name: 'Clips' },
    { key: 'cloud', icon: Cloud, name: 'Cloud projects' },
    { key: 'remote', icon: Link2, name: 'Shared' },
  ] as const
  const localHome = section === 'local'
  function visit(key: Props['section']) {
    viewSection(key)
    search('')
    limit('all')
    favorites(false)
  }
  const canDisplay = desktop || !!navigator.mediaDevices?.getDisplayMedia
  const setView = (view: 'grid' | 'list') => {
    grid(view)
    try {
      localStorage.setItem('sc-view', view)
    } catch {
      /* Keep this view for the current visit. */
    }
  }
  async function localClick(id: string) {
    try {
      open(await projectById(id))
    } catch (e) {
      toast(message(e), true)
    }
  }
  const actions = [
    {
      label: 'Screenshot',
      help: canDisplay ? 'Display, window or area' : 'Choose from photos',
      icon: SquareDashed,
      onClick: canDisplay ? () => capture('image') : upload,
    },
    {
      label: canDisplay ? 'Record' : 'Camera',
      help: canDisplay ? 'Screen and audio' : 'Record a video',
      icon: Video,
      onClick: () => capture(canDisplay ? 'video' : 'camera'),
    },
    { label: 'Import', help: 'Images and videos', icon: ImagePlus, onClick: upload },
  ]
  return (
    <div className={'sc-workspace' + (desktopMac ? ' native-mac' : '')}>
      <header className="lib-top" data-tauri-drag-region="">
        {desktop ? (
          <button onClick={() => capture('image')} title="Open recorder">
            <Logo />
          </button>
        ) : (
          <a href={cfg.origin + '/'} title="Stillcut home">
            <Logo />
          </a>
        )}
        <nav className="project-sections" aria-label="Library section">
          {tabs.map(({ key, icon: Icon, name }, i) => (
            <button
              type="button"
              onClick={() => visit(key)}
              key={key}
              aria-current={section === key ? 'page' : undefined}
              aria-label={name}
              title={name}
            >
              {i === 3 && <i aria-hidden="true" />}
              <Icon size={17} />
              <span>{name}</span>
            </button>
          ))}
        </nav>
        <div className="lib-menu">
          <button
            type="button"
            className="library-import"
            onClick={props.migrate}
            title="Import library"
            aria-label="Import library"
          >
            <FolderInput size={17} />
            <span>Import library</span>
          </button>
          <PageLink path="/docs" className="library-docs">
            <BookOpen size={17} />
            <span>Guides</span>
          </PageLink>
          {!desktop && !mobile && (
            <PageLink path="/download" className="btn quiet small">
              <Download size={17} />
              <span>Downloads</span>
            </PageLink>
          )}
          <IconButton label="Settings" onClick={settings}>
            <Settings2 size={17} />
            <span>Settings</span>
          </IconButton>
        </div>
      </header>
      {section === 'cloud' ? (
        <Suspense
          fallback={
            <main className="lib-body">
              <Spinner />
            </main>
          }
        >
          <CloudProjects
            library={library}
            error={error}
            connecting={connecting}
            locked={locked}
            settings={settings}
            local={() => visit('local')}
            refresh={refreshServer}
            open={open}
          />
        </Suspense>
      ) : (
        <main className="lib-body">
          <div className="lib-caption">
            <div>
              <h1>
                {shared
                  ? 'Shared links'
                  : localHome
                    ? 'Your projects'
                    : section === 'clips'
                      ? 'Clips'
                      : 'Favorites'}
              </h1>
              <p className="sub">
                {shared
                  ? library
                    ? fmtBytes(library.used) +
                      ' of ' +
                      fmtBytes(cfg.libraryLimit) +
                      ' used on ' +
                      new URL(href()).host
                    : 'Manage uploads and links on your server.'
                  : section === 'clips'
                    ? 'Short edits saved from your recordings.'
                    : section === 'favorites'
                      ? 'Your starred projects on this device.'
                      : 'Originals and edits saved on this device.'}
              </p>
            </div>
            {shared ? (
              <button className="btn" onClick={refreshServer} disabled={connecting}>
                <RefreshCcw className={connecting ? 'spin' : ''} size={16} />
                Refresh
              </button>
            ) : (
              !empty && (
                <div className="lib-caption-buttons">
                  <button className="btn" onClick={upload}>
                    <Upload size={15} />
                    Import
                  </button>
                  <button className="btn primary" onClick={() => capture(canDisplay ? 'image' : 'camera')}>
                    <Plus size={17} />
                    New capture
                  </button>
                </div>
              )
            )}
          </div>
          {localError && <ErrorText error={localError} />}
          {localHome && empty && (
            <div className="quick-launch">
              {actions.map(({ label, help, icon: Icon, onClick }, i) => (
                <button onClick={onClick} key={label}>
                  <span className={'quick-icon i' + i}>
                    <Icon size={20} />
                  </span>
                  <span>
                    <b>{label}</b>
                    <small>{help}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          )}
          {!empty && (
            <div className="lib-tools">
              <label className="lib-search">
                <Search size={16} />
                <input
                  aria-label="Search"
                  type="search"
                  value={query}
                  onChange={e => search(e.target.value)}
                  placeholder={shared ? 'Find a shared capture' : 'Search names and tags'}
                />
              </label>
              <div className="lib-filter">
                {!shared && (
                  <IconButton label="Favorites" aria-pressed={star} onClick={() => favorites(!star)}>
                    <Star size={16} fill={star ? 'currentColor' : 'none'} />
                  </IconButton>
                )}
                <Select
                  label="Filter"
                  value={filter}
                  onChange={limit}
                  options={[
                    ['all', 'All files'],
                    ['image', 'Images'],
                    ['video', 'Videos'],
                  ]}
                />
                <Select
                  label="Sort"
                  value={order}
                  onChange={sort}
                  options={[
                    ['new', 'Newest'],
                    ['old', 'Oldest'],
                    ['name', 'Name'],
                  ]}
                />
                <Options<'grid' | 'list'>
                  label="View"
                  options={[
                    { id: 'grid', content: <LayoutGrid size={15} />, title: 'Grid view' },
                    { id: 'list', content: <List size={16} />, title: 'List view' },
                  ]}
                  value={layout}
                  onChange={setView}
                />
              </div>
            </div>
          )}
          {shared && (locked || error) ? (
            <div className="lib-empty">
              <CloudOff size={33} />
              <h2>{locked ? 'Upload key needed' : 'Can’t reach your server'}</h2>
              <p>
                {error ||
                  (locked
                    ? 'Enter your upload key or link this device to an existing library.'
                    : 'Check your server settings.')}
              </p>
              <button className="btn primary" onClick={settings}>
                Open settings
              </button>
            </div>
          ) : shared && !library && connecting ? (
            <div className="lib-empty">
              <Spinner />
            </div>
          ) : empty ? (
            <div className="lib-empty">
              {shared ? (
                <>
                  <Link2 size={32} />
                  <h2>No shared links yet</h2>
                  <p>
                    Open a project, choose Export, then Share link. You can also turn on auto-upload when you
                    capture.
                  </p>
                  <button className="btn" onClick={() => viewShared(false)}>
                    Open projects
                  </button>
                </>
              ) : !localHome ? (
                <>
                  {section === 'clips' ? <Clapperboard size={32} /> : <Star size={32} />}
                  <h2>{section === 'clips' ? 'Make your first clip' : 'Your favorite projects'}</h2>
                  <p>
                    {section === 'clips'
                      ? 'Open a recording, choose Clips, then save the part you want to keep.'
                      : 'Select the star on any project to find it here.'}
                  </p>
                  <button className="btn" onClick={() => visit('local')}>
                    Browse projects
                  </button>
                </>
              ) : (
                <>
                  <div className="empty-art">
                    <img src="/glacier.svg" alt="" />
                    <img src="/valley.webp" alt="" />
                    <span>
                      <Play size={14} fill="currentColor" />
                    </span>
                  </div>
                  <h2>{mobile ? 'Open a screenshot or video' : 'Drop a file to start editing'}</h2>
                  <p>
                    {mobile
                      ? 'Use Import for screen recordings from your device, or capture a new video with the camera.'
                      : 'Capture something new, paste an image, or try the editor with a sample project.'}
                  </p>
                  <button className="btn" onClick={props.sample}>
                    Try the sample project <ArrowUpRight size={15} />
                  </button>
                </>
              )}
            </div>
          ) : !files.length ? (
            <div className="lib-empty">
              <Search size={26} />
              <h2>No matches</h2>
              <button
                className="link"
                onClick={() => {
                  limit('all')
                  favorites(false)
                  search('')
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <section className={'files ' + layout} aria-label={shared ? 'Shared captures' : 'Local projects'}>
              {files.map(v => {
                const photo = v.type === 'local' ? v.item.thumb : thumbnail(v.item)
                const item = v.item
                const seconds = v.type === 'local' ? v.item.seconds : v.item.duration
                const status =
                  v.type === 'local'
                    ? niceDate(v.item.updated)
                    : v.item.expires
                      ? 'Expires ' + niceDate(v.item.expires)
                      : 'Shared ' + niceDate(v.item.created)
                function openItem() {
                  if (v.type === 'remote') setDetails(v)
                  else void localClick(item.id)
                }
                return (
                  <article className="file" key={v.type + item.id}>
                    <button
                      type="button"
                      className="file-image"
                      aria-label={'Open ' + item.title + (seconds > 0 ? ' ' + fmtTime(seconds) : '')}
                      onClick={openItem}
                    >
                      {photo ? (
                        <img src={photo} loading="lazy" decoding="async" alt="" />
                      ) : item.video ? (
                        <Film />
                      ) : (
                        <FileImage />
                      )}
                      {seconds > 0 && (
                        <span className="file-duration">
                          <Play size={10} fill="currentColor" />
                          {fmtTime(seconds)}
                        </span>
                      )}
                    </button>
                    <div className="file-desc">
                      <button onClick={openItem} title={item.title}>
                        {item.title}
                      </button>
                      <small>{status}</small>
                      {v.type === 'local' && !!v.item.tags.length && (
                        <div className="file-tags">
                          {v.item.tags.map(tag => (
                            <button key={tag} onClick={() => search(tag)}>
                              #{tag}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="file-tools">
                      {v.type === 'remote' ? (
                        <IconButton
                          label="Copy link"
                          onClick={() =>
                            copy(prefs.direct ? direct(v.item) : shareUrl(v.item))
                              .then(() => toast('Link copied'))
                              .catch(() => setDetails(v))
                          }
                        >
                          <Copy size={16} />
                        </IconButton>
                      ) : (
                        <IconButton
                          label={v.item.star ? 'Remove favorite' : 'Add favorite'}
                          className={v.item.star ? 'is-star' : ''}
                          onClick={() =>
                            updateInfo({ ...v.item, star: !v.item.star })
                              .then(refreshLocal)
                              .catch(e => toast(message(e), true))
                          }
                        >
                          <Star size={16} fill={v.item.star ? 'currentColor' : 'none'} />
                        </IconButton>
                      )}
                      <IconButton
                        label={v.type === 'local' ? 'Project details' : 'Manage link'}
                        onClick={() => setDetails(v)}
                      >
                        <Ellipsis size={18} />
                      </IconButton>
                    </div>
                  </article>
                )
              })}
            </section>
          )}
        </main>
      )}
      <footer className="lib-footer">
        <span>{shared || section === 'cloud' ? new URL(href()).host : 'Local library'}</span>
        <PageLink path="/help">Help</PageLink>
        <PageLink path="/privacy">Privacy</PageLink>
        <PageLink path="/terms">Terms</PageLink>
        <PageLink path="/aup">Acceptable use</PageLink>
      </footer>
      {details && (
        <Details {...props} value={details} findSimilar={compare} onClose={() => setDetails(undefined)} />
      )}
      {reference && (
        <Suspense>
          <Pictures
            sample={reference}
            projects={projects}
            close={() => compare(undefined)}
            choose={id => {
              compare(undefined)
              setDetails(undefined)
              void localClick(id)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
