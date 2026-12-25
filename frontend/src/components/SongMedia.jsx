import { useEffect, useMemo, useRef, useState } from 'react'
import { Circle, ExternalLink, Mic, Pencil, Plus, Share2, Trash2, Upload, Video, X } from 'lucide-react'
import client from '../api/client'
import { useAuth } from '../context/AuthContext'
import ConfirmDialog from './ConfirmDialog'
import { ShareAction } from './ShareButton'
import Menu from './ui/Menu'
import { useAddTake } from './studio/AddTakeButtons'
import TakeList from './studio/TakeList'
import { useShare } from '../lib/useShare'
import { takeOwner } from '../lib/takeOwner'

const inputCls = `w-full px-3 py-2 rounded-xl bg-gray-800 border border-gray-700 text-white
                  placeholder-gray-500 text-sm focus:outline-none focus:border-brand-500`

function today() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function formatDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' })
}

function errorText(err, fallback) {
  const detail = err?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/60">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-2xl">
        <div className="flex items-center justify-between px-5 pt-4">
          <h3 className="text-white font-semibold text-base">{title}</h3>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-200">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-3">{children}</div>
      </div>
    </div>
  )
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="block text-xs text-gray-400 mb-1">{label}</span>
      {children}
    </label>
  )
}

// addMenu (facoltativo): voci del Menu aperto da «Aggiungi» al posto di onAdd
function SectionHeader({ icon: Icon, title, count, onAdd, addMenu, sectionShare }) {
  const share = useShare()
  return (
    <div className="flex items-center justify-between mb-3">
      <h2 className="text-sm font-semibold text-gray-300 flex items-center gap-2">
        <Icon className="w-4 h-4" />
        {title} ({count})
        {sectionShare && (
          <button
            type="button"
            onClick={() => share(sectionShare)}
            className="p-1 text-gray-500 hover:text-brand-300"
            aria-label={`Condividi ${title.toLowerCase()}`}
            data-testid="share-section"
          >
            <Share2 className="w-3.5 h-3.5" />
          </button>
        )}
      </h2>
      {addMenu ? (
        <Menu
          items={addMenu}
          trigger={(open) => (
            <button onClick={open} aria-haspopup="menu" className="flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300">
              <Plus className="w-4 h-4" />
              Aggiungi
            </button>
          )}
        />
      ) : (
        <button
          onClick={onAdd}
          className="flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300"
        >
          <Plus className="w-4 h-4" />
          Aggiungi
        </button>
      )}
    </div>
  )
}

function ItemActions({ mine, share, onEdit, onDelete }) {
  if (!mine && !share) return null
  return (
    <div className="flex items-center gap-3 mt-1">
      {share && <ShareAction {...share} />}
      {mine && (
        <>
      <button onClick={onEdit} className="flex items-center gap-1 text-xs text-gray-500 hover:text-blue-400">
        <Pencil className="w-3 h-3" />
        Modifica
      </button>
      <button onClick={onDelete} className="flex items-center gap-1 text-xs text-gray-500 hover:text-red-400">
        <Trash2 className="w-3 h-3" />
        Elimina
      </button>
        </>
      )}
    </div>
  )
}

function ItemMeta({ item }) {
  return (
    <>
      <p className="text-xs text-gray-500">
        {formatDate(item.recorded_on)} · {item.username}
      </p>
      {item.note && <p className="text-sm text-gray-300 whitespace-pre-wrap mt-1">{item.note}</p>}
    </>
  )
}

// ── Video ──────────────────────────────────────────────────────────────────

function VideoForm({ basePath, video, onSaved, onClose }) {
  const editing = !!video
  const [url, setUrl] = useState(video?.url ?? '')
  const [title, setTitle] = useState(video?.title ?? '')
  const [date, setDate] = useState(video?.recorded_on ?? today())
  const [note, setNote] = useState(video?.note ?? '')
  const [thumb, setThumb] = useState(video?.thumb_url ?? null)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const previewed = useRef('')

  async function loadPreview() {
    const link = url.trim()
    if (editing || !/^https?:\/\//i.test(link) || previewed.current === link) return
    previewed.current = link
    setPreviewing(true)
    try {
      const { data } = await client.post('/media/preview', { url: link })
      setThumb(data.image)
      setTitle(prev => (prev.trim() ? prev : data.title ?? ''))
    } catch {
      // l'anteprima è facoltativa
    } finally {
      setPreviewing(false)
    }
  }

  async function submit(e) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const body = { title, recorded_on: date, note }
      const { data } = editing
        ? await client.put(`${basePath}/videos/${video.id}`, body)
        : await client.post(`${basePath}/videos`, { ...body, url, thumb_url: thumb })
      onSaved(data)
    } catch (err) {
      setError(errorText(err, 'Salvataggio non riuscito'))
      setSaving(false)
    }
  }

  return (
    <Modal title={editing ? 'Modifica video' : 'Aggiungi video'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {!editing && (
          <Field label="Link (es. cloud GoPro)">
            <input
              type="url"
              value={url}
              onChange={e => setUrl(e.target.value)}
              onBlur={loadPreview}
              onPaste={() => setTimeout(loadPreview, 0)}
              placeholder="https://..."
              required
              className={inputCls}
            />
          </Field>
        )}
        {thumb && (
          <img
            src={thumb}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setThumb(null)}
            className="w-full max-h-40 object-cover rounded-xl"
          />
        )}
        {previewing && <p className="text-xs text-gray-500">Recupero anteprima...</p>}
        <Field label="Titolo">
          <input value={title} onChange={e => setTitle(e.target.value)} maxLength={150} required className={inputCls} />
        </Field>
        <Field label="Data della prova">
          <input type="date" value={date} max={today()} onChange={e => setDate(e.target.value)} required className={inputCls} />
        </Field>
        <Field label="Nota">
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={1000} className={`${inputCls} resize-none`} />
        </Field>
        {error && <p className="text-sm text-red-400">{error}</p>}
        <button
          type="submit"
          disabled={saving}
          className="w-full py-2.5 rounded-xl bg-brand-600 text-on-accent text-sm font-medium disabled:opacity-50 hover:bg-brand-700"
        >
          {saving ? 'Salvataggio...' : 'Salva'}
        </button>
      </form>
    </Modal>
  )
}

function VideoItem({ video, mine, share, onEdit, onDelete }) {
  const [thumbOk, setThumbOk] = useState(true)
  return (
    <div className="flex gap-3 rounded-xl" data-share-id={`video-${video.id}`}>
      <a
        href={video.url}
        target="_blank"
        rel="noopener noreferrer"
        className="relative w-28 h-20 flex-shrink-0 rounded-xl overflow-hidden bg-gray-800 flex items-center justify-center"
      >
        {video.thumb_url && thumbOk ? (
          <img
            src={video.thumb_url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setThumbOk(false)}
            className="w-full h-full object-cover"
          />
        ) : (
          <Video className="w-8 h-8 text-gray-600" />
        )}
      </a>
      <div className="flex-1 min-w-0">
        <a
          href={video.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-sm font-medium text-white hover:text-brand-300"
        >
          <span className="truncate">{video.title}</span>
          <ExternalLink className="w-3 h-3 flex-shrink-0" />
        </a>
        <ItemMeta item={video} />
        <ItemActions mine={mine} share={share} onEdit={onEdit} onDelete={onDelete} />
      </div>
    </div>
  )
}

// basePath: dove stanno i link video (default: quelli del brano `songId`; per un brano di prova `/studio/projects/<pid>`)
// shareCtx: { path, title, artist? } per condividere i singoli video (focus=video-<id>); sectionShare: argomenti di share() per la sezione
export function VideoSection({ songId, basePath = `/songs/${songId}`, onCount, shareCtx, sectionShare }) {
  const { user } = useAuth()
  const [videos, setVideos] = useState([])
  const [videosLoaded, setVideosLoaded] = useState(false)
  const [form, setForm] = useState(null)   // null | 'new' | video
  const [deleteTarget, setDeleteTarget] = useState(null)

  useEffect(() => {
    let cancelled = false
    client.get(`${basePath}/videos`).then(({ data }) => {
      if (!cancelled) { setVideos(data); setVideosLoaded(true) }
    }).catch(() => { if (!cancelled) setVideosLoaded(true) })
    return () => { cancelled = true }
  }, [basePath])

  useEffect(() => {
    if (videosLoaded) onCount?.(videos.length)
  }, [videos.length, videosLoaded]) // eslint-disable-line react-hooks/exhaustive-deps

  function saved(v) {
    setVideos(prev => {
      const next = prev.some(x => x.id === v.id) ? prev.map(x => x.id === v.id ? v : x) : [v, ...prev]
      return next.sort((a, b) => b.recorded_on.localeCompare(a.recorded_on) || b.id - a.id)
    })
    setForm(null)
  }

  async function confirmDelete() {
    const id = deleteTarget.id
    try {
      await client.delete(`${basePath}/videos/${id}`)
      setVideos(prev => prev.filter(v => v.id !== id))
    } catch {
      // ignore
    } finally {
      setDeleteTarget(null)
    }
  }

  return (
    <div className="px-4 mb-6">
      <SectionHeader icon={Video} title="Video prove" count={videos.length} onAdd={() => setForm('new')} sectionShare={sectionShare} />
      {videos.length === 0 ? (
        <p className="text-sm text-gray-600 italic">Nessun video ancora.</p>
      ) : (
        <div className="space-y-4">
          {videos.map(v => (
            <VideoItem
              key={v.id}
              video={v}
              mine={v.user_id === user?.id}
              share={shareCtx && {
                kind: 'video',
                ctx: { title: shareCtx.title, artist: shareCtx.artist, item: v.title },
                path: shareCtx.path,
                params: { focus: `video-${v.id}` },
              }}
              onEdit={() => setForm(v)}
              onDelete={() => setDeleteTarget(v)}
            />
          ))}
        </div>
      )}
      {form && (
        <VideoForm
          basePath={basePath}
          video={form === 'new' ? null : form}
          onSaved={saved}
          onClose={() => setForm(null)}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Elimina video"
          message={`Eliminare "${deleteTarget.title}"? Il video sul cloud non viene toccato.`}
          onConfirm={confirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}

// ── Registrazioni (contenuti come nella Sala prove: lib/takeOwner.js, components/studio/) ───────────

function TakeSection({ songId, title, onLoaded, sectionShare }) {
  const [takes, setTakes] = useState([])
  const owner = useMemo(() => takeOwner({ id: songId }), [songId])
  const { record, upload, dialog } = useAddTake(owner)

  useEffect(() => {
    let cancelled = false
    client.get(owner.takesApi).then(({ data }) => {
      if (cancelled) return
      setTakes(data)
      onLoaded?.()
    }).catch(() => onLoaded?.())
    return () => { cancelled = true }
  }, [owner]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="px-4 mb-6" data-testid="song-takes">
      <SectionHeader
        icon={Mic}
        title="Registrazioni delle prove"
        count={takes.length}
        sectionShare={sectionShare}
        addMenu={[
          { icon: Circle, label: 'Registra', onClick: record },
          { icon: Upload, label: 'Carica file', onClick: upload },
        ]}
      />
      {takes.length === 0 ? (
        <p className="text-sm text-gray-600 italic">
          Nessuna registrazione ancora. Registra nell'app (anche sopra un'altra registrazione) o carica un file audio o video.
        </p>
      ) : (
        <div className="-mx-4 border-t border-gray-800">
          <TakeList takes={takes} owner={owner} title={title} />
        </div>
      )}
      {dialog}
    </div>
  )
}
// shareCtx: { path, title, artist } della cover; title: titolo del brano;
// onLoaded: chiamata quando video e registrazioni sono caricati
export default function SongMedia({ songId, title, shareCtx, onLoaded }) {
  const [videosReady, setVideosReady] = useState(false)
  const [takesReady, setTakesReady] = useState(false)
  useEffect(() => {
    if (videosReady && takesReady) onLoaded?.()
  }, [videosReady, takesReady]) // eslint-disable-line react-hooks/exhaustive-deps

  const sectionShare = shareCtx && {
    kind: 'songPart',
    ctx: { title: shareCtx.title, artist: shareCtx.artist, label: 'video e registrazioni delle prove' },
    path: shareCtx.path,
    params: { focus: 'media' },
  }
  return (
    <div data-share-id="media" className="rounded-xl">
      <VideoSection songId={songId} onCount={() => setVideosReady(true)} shareCtx={shareCtx} sectionShare={sectionShare} />
      <TakeSection songId={songId} title={title ?? shareCtx?.title} onLoaded={() => setTakesReady(true)} sectionShare={sectionShare} />
    </div>
  )
}
