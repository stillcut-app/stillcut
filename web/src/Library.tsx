import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { GuideEdit } from './guides/GuideEditor'
import {
  CloudOff,
  Clapperboard,
  Copy,
  Ellipsis,
  FileImage,
  Film,
  LayoutGrid,
  Link2,
  List,
  Play,
  Plus,
  Check,
  CheckSquare,
  Folder,
  FolderPlus,
  FolderMinus,
  Pencil,
  SquarePen,
  Tag,
  X,
  RefreshCcw,
  Search,
  ScanSearch,
  Settings2,
  Star,
  Trash2,
  Upload,
  Video,
} from './icons'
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
  niceDate,
  save,
  shareUrl,
  thumbnail,
  type Item,
  type Library,
} from './platform'
import { NewCanvas, QuickLaunch, Templates, type Start } from './dashboard/Create'
import { Navigation } from './dashboard/Navigation'
import { useLibraryPreferences } from './dashboard/preferences'
import { useCollections, collectionKey, type Section } from './dashboard/collections'
import type { Operation } from './dashboard/Organize'
import {
  deleteProject,
  organizeProjects,
  projectById,
  updateInfo,
  type Preferences,
  type Saved,
  type Work,
} from './projects'
import {
  Confirm,
  Dialog,
  ErrorText,
  IconButton,
  Options,
  PageLink,
  Select,
  Spinner,
  Toggle,
  useConfig,
  useToast,
} from './ui'
import { LinkPanel } from './Publish'
import { ProjectId } from './cloud/ProjectId'
const CloudProjects = lazy(() => import('./cloud/CloudProjects'))
const Organize = lazy(() => import('./dashboard/Organize'))
const Pictures = lazy(() => import('./search/Pictures'))

type Props = {
  projects: Saved[]
  library?: Library
  section: Section
  start: Start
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
        {item.type === 'local' && (item.item.thumb || item.item.cloud?.origin === href()) && (
          <div className="project-detail-tools">
            {item.item.thumb && (
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => findSimilar(item.item)}
              >
                <ScanSearch size={16} />
                Find similar
              </button>
            )}
            {item.item.cloud?.origin === href() && <ProjectId id={item.item.cloud.id} disabled={busy} />}
          </div>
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
  const groups = useCollections()
  const [organizing, organize] = useState<Operation>()
  const [canvas, blank] = useState(false)
  const [preferences] = useLibraryPreferences()
  const [narrow, shrink] = useState(() => {
    try {
      return localStorage.getItem('sc-rail') === 'narrow'
    } catch {
      return false
    }
  })
  const toggleRail = useCallback(() => shrink(v => !v), [])
  useEffect(() => {
    try {
      localStorage.setItem('sc-rail', narrow ? 'narrow' : 'wide')
    } catch {
      /* Sidebar still toggles without storage. */
    }
  }, [narrow])
  const folder = groups.folders.find(f => collectionKey(f.id) === section)
  const inFolder = section.startsWith('collection:')
  const folderItems = useMemo(() => new Set(folder?.items), [folder])
  useEffect(() => {
    if (inFolder && groups.ready && !groups.problem && !folder) viewSection('local')
  }, [inFolder, groups.ready, groups.problem, folder, viewSection])
  const [picking, setPicking] = useState(false)
  const [chosen, select] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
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
            .filter(x =>
              inFolder
                ? folderItems.has(x.id)
                : section === 'clips'
                  ? x.clip
                  : section === 'favorites'
                    ? x.star
                    : true,
            )
            .map(item => ({ type: 'local', item })),
    [shared, library, projects, section, inFolder, folderItems],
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
  const visibleLocal = useMemo(() => files.flatMap(v => (v.type === 'local' ? [v.item] : [])), [files])
  const chosenItems = useMemo(() => visibleLocal.filter(v => chosen.has(v.id)), [visibleLocal, chosen])
  const allChosen = !!visibleLocal.length && chosenItems.length === visibleLocal.length
  const allStars = chosenItems.every(item => item.star)
  const cancelPick = useCallback(() => {
    setPicking(false)
    select(new Set())
  }, [])
  function toggleItem(id: string) {
    setPicking(true)
    select(before => {
      const next = new Set(before)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  useEffect(() => {
    if (!picking || saving) return
    function key(e: KeyboardEvent) {
      if (
        document.querySelector('dialog[open]') ||
        e.isComposing ||
        (e.target as Element)?.closest('input,textarea,select')
      )
        return
      if (e.key === 'Escape') cancelPick()
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        select(new Set(visibleLocal.map(v => v.id)))
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [picking, saving, cancelPick, visibleLocal])
  async function applySelected(mode: 'favorite' | 'remove') {
    if (saving || !chosenItems.length) return
    setSaving(true)
    try {
      if (mode === 'favorite') {
        await organizeProjects(chosenItems, { star: !allStars })
        await refreshLocal()
        toast(allStars ? 'Removed from favorites' : 'Added to favorites')
      } else if (folder) {
        await groups.members(
          folder.id,
          chosenItems.map(v => v.id),
          false,
        )
        toast('Removed from collection')
      }
      cancelPick()
    } catch (e) {
      toast(message(e), true)
      await refreshLocal()
    } finally {
      setSaving(false)
    }
  }
  const localHome = section === 'local'
  function visit(key: Props['section']) {
    viewSection(key)
    cancelPick()
    window.scrollTo(0, 0)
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
  const newFolder = () => organize({ kind: 'new', projects: picking ? chosenItems : [] })
  const makeBlank = (
    <button className="btn blank-action" onClick={() => blank(true)}>
      <SquarePen size={16} /> Blank canvas
    </button>
  )
  return (
    <div
      className={'sc-workspace' + (desktopMac ? ' native-mac' : '') + (narrow ? ' narrow-rail' : '')}
      data-density={preferences.density}
    >
      <Navigation
        projects={projects}
        groups={groups}
        section={section}
        visit={visit}
        library={library}
        counts={preferences.showCounts}
        newFolder={newFolder}
        settings={settings}
        migrate={props.migrate}
        upload={upload}
        capture={capture}
        blank={() => blank(true)}
        open={localClick}
        compact={narrow}
        toggle={toggleRail}
        canDisplay={canDisplay}
        projectError={localError}
      />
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
      ) : section === 'templates' ? (
        <main className="lib-body templates-view">
          <div className="lib-caption">
            <div>
              <h1>Templates</h1>
              <p className="sub">Open an example or use the image button to add your own screenshot.</p>
            </div>
            {makeBlank}
          </div>
          <Templates start={props.start} browse={() => visit('templates')} />
        </main>
      ) : (
        <main className="lib-body">
          <div className="lib-caption">
            <div>
              <h1>
                {shared
                  ? 'Shared links'
                  : inFolder
                    ? folder?.name || 'Collection'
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
                  : inFolder
                    ? 'Local collection · ' + all.length + (all.length === 1 ? ' project' : ' projects')
                    : section === 'clips'
                      ? 'Short edits saved from your recordings.'
                      : section === 'favorites'
                        ? 'Your starred projects on this device.'
                        : desktop
                          ? 'Saved on this device.'
                          : 'Saved in this browser.'}
              </p>
            </div>
            {shared ? (
              <button className="btn" onClick={refreshServer} disabled={connecting}>
                <RefreshCcw className={connecting ? 'spin' : ''} size={16} />
                Refresh
              </button>
            ) : folder ? (
              <div className="lib-caption-buttons">
                <IconButton label="Edit collection" onClick={() => organize({ kind: 'edit', folder })}>
                  <Pencil size={16} />
                </IconButton>
                <IconButton label="Delete collection" onClick={() => organize({ kind: 'delete', folder })}>
                  <Trash2 size={16} />
                </IconButton>
                {!!projects.length && (
                  <button className="btn primary" onClick={() => organize({ kind: 'pick', folder })}>
                    <Plus size={16} />
                    Add projects
                  </button>
                )}
              </div>
            ) : localHome && empty ? (
              makeBlank
            ) : !empty ? (
              <div className="lib-caption-buttons">
                <button className="btn" onClick={upload}>
                  <Upload size={15} />
                  Import
                </button>
                <button className="btn" onClick={() => capture(canDisplay ? 'video' : 'camera')}>
                  <Video size={16} />
                  {canDisplay ? 'Record' : 'Camera'}
                </button>
                <button className="btn primary" onClick={canDisplay ? () => capture('image') : upload}>
                  <Plus size={17} />
                  {canDisplay ? 'Screenshot' : 'Photo'}
                </button>
              </div>
            ) : null}
          </div>
          {localError && <ErrorText error={localError} />}
          {groups.problem && <ErrorText error={groups.problem} />}
          {localHome && empty && (
            <QuickLaunch capture={capture} canDisplay={canDisplay} upload={upload} sample={props.sample} />
          )}
          {!empty && picking && !shared ? (
            <div className="batch-actions" role="group" aria-label="Selected projects">
              <button
                type="button"
                className="btn small"
                disabled={saving}
                onClick={() => select(new Set(allChosen ? [] : visibleLocal.map(v => v.id)))}
              >
                {allChosen ? 'Clear selection' : 'Select all'}
              </button>
              <span aria-live="polite">{chosenItems.length} selected</span>
              <div>
                <IconButton
                  label={allStars && chosenItems.length ? 'Remove from favorites' : 'Add to favorites'}
                  disabled={saving || !chosenItems.length}
                  onClick={() => void applySelected('favorite')}
                >
                  <Star size={16} weight={allStars && chosenItems.length ? 'fill' : 'regular'} />
                </IconButton>
                <IconButton
                  label="Add tags"
                  disabled={saving || !chosenItems.length}
                  onClick={() => organize({ kind: 'tags', projects: chosenItems })}
                >
                  <Tag size={16} />
                </IconButton>
                {folder && (
                  <IconButton
                    label="Remove from collection"
                    disabled={saving || !chosenItems.length}
                    onClick={() => void applySelected('remove')}
                  >
                    <FolderMinus size={16} />
                  </IconButton>
                )}
                <button
                  type="button"
                  className="btn small"
                  disabled={saving || !chosenItems.length}
                  onClick={() => organize({ kind: 'choose', projects: chosenItems })}
                >
                  <FolderPlus size={16} /> Add to collection
                </button>
                <IconButton label="Stop selecting" disabled={saving} onClick={cancelPick}>
                  <X size={18} />
                </IconButton>
              </div>
            </div>
          ) : (
            !empty && (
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
                    <IconButton label="Select projects" onClick={() => setPicking(true)}>
                      <CheckSquare size={16} />
                    </IconButton>
                  )}
                  {!shared && section !== 'favorites' && (
                    <IconButton label="Filter favorites" aria-pressed={star} onClick={() => favorites(!star)}>
                      <Star size={16} weight={star ? 'fill' : 'regular'} />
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
            )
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
          ) : empty && localHome ? (
            <Templates start={props.start} home browse={() => visit('templates')} />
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
              ) : inFolder ? (
                !groups.ready ? (
                  <Spinner />
                ) : (
                  <>
                    <Folder size={32} color={folder?.color} />
                    <h2>This collection is empty</h2>
                    <p>
                      {projects.length
                        ? 'Use Add projects to group your screenshots and videos.'
                        : 'Import a project, then add it to this collection.'}
                    </p>
                    <button className="btn" onClick={() => visit('local')}>
                      Browse projects
                    </button>
                  </>
                )
              ) : (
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
                  else if (picking) toggleItem(item.id)
                  else void localClick(item.id)
                }
                return (
                  <article
                    className={'file' + (picking && chosen.has(item.id) ? ' selected-file' : '')}
                    key={v.type + item.id}
                  >
                    {v.type === 'local' && (
                      <button
                        type="button"
                        className={'pick-file' + (picking ? ' visible' : '')}
                        aria-pressed={chosen.has(item.id)}
                        disabled={saving}
                        aria-label={'Select ' + item.title}
                        onClick={() => toggleItem(item.id)}
                      >
                        <Check size={14} weight="bold" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="file-image"
                      disabled={saving}
                      aria-label={
                        (picking ? 'Toggle ' : 'Open ') +
                        item.title +
                        (seconds > 0 ? ' ' + fmtTime(seconds) : '')
                      }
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
                          <Play size={10} weight="fill" />
                          {fmtTime(seconds)}
                        </span>
                      )}
                    </button>
                    <div className="file-desc">
                      <button onClick={openItem} title={item.title}>
                        {item.title}
                      </button>
                      <small>{status}</small>
                      {preferences.showTags && v.type === 'local' && !!v.item.tags.length && (
                        <div className="file-tags">
                          {v.item.tags.map(tag => (
                            <button
                              key={tag}
                              onClick={() => {
                                cancelPick()
                                search(tag)
                              }}
                            >
                              #{tag}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="file-tools" hidden={picking}>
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
                          <Star size={16} weight={v.item.star ? 'fill' : 'regular'} />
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
      {canvas && <NewCanvas start={props.start} close={() => blank(false)} />}
      {organizing && (
        <Suspense fallback={<Spinner />}>
          <Organize
            action={organizing}
            collections={groups}
            library={projects}
            onCancel={() => organize(undefined)}
            refresh={refreshLocal}
            onDone={key => {
              organize(undefined)
              cancelPick()
              if (key !== undefined) visit(key ? collectionKey(key) : 'local')
            }}
          />
        </Suspense>
      )}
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
