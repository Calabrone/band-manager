import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, AudioLines, ExternalLink, FileText, Guitar, Layers, Maximize2, Music, Pencil, RefreshCw, Share2, Youtube } from 'lucide-react'
import client from '../api/client'
import { useAuth } from '../context/AuthContext'
import ConfirmDialog from '../components/ConfirmDialog'
import LikeButton from '../components/LikeButton'
import { useOnboarding } from '../context/OnboardingContext'
import { trackStep } from '../lib/onboarding'
import CommentSection from '../components/CommentSection'
import SongMedia from '../components/SongMedia'
import LyricsView from '../components/LyricsView'
import Teleprompter from '../components/Teleprompter'
import CoverPicker from '../components/CoverPicker'
import ShareButton from '../components/ShareButton'
import TimingLink from '../components/TimingLink'
import { useShare } from '../lib/useShare'
import { useDeepLink, useFocusTarget } from '../lib/useDeepLink'

const CATEGORY_LABELS = {
  proposta: 'Proposta',
  da_provare: 'Da Provare',
  in_scaletta: 'In Scaletta',
}

const CATEGORY_COLORS = {
  proposta: 'bg-yellow-900/40 text-yellow-300',
  da_provare: 'bg-blue-900/40 text-blue-300',
  in_scaletta: 'bg-green-900/40 text-green-300',
}

export default function SongDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user, isAdmin } = useAuth()
  const [song, setSong] = useState(null)
  const [loading, setLoading] = useState(true)
  const [enriching, setEnriching] = useState(false)
  const [chordsEnabled, setChordsEnabled] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const { setCtx } = useOnboarding()

  useEffect(() => {
    setCtx({ lastSongId: Number(id) })
  }, [id, setCtx])
  const [pickingCover, setPickingCover] = useState(false)
  const [moving, setMoving] = useState(null) // null | { message, busy, error }

  // Link condiviso: ?focus=lyrics|media|comments|take-<id>|video-<id>|comment-<id>
  // (i vecchi audio-<id> non esistono più dopo la conversione in registrazioni: «Elemento non più disponibile»)
  const share = useShare()
  const { focus, consume } = useDeepLink()
  const [mediaReady, setMediaReady] = useState(false)
  const [commentsReady, setCommentsReady] = useState(false)
  const focusReady = !loading && (
    !focus ? false
      : ['media', 'audio', 'take', 'video'].includes(focus.kind) ? mediaReady
        : ['comments', 'comment'].includes(focus.kind) ? commentsReady
          : true
  )
  useFocusTarget(focus, focusReady && !!song, consume)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [songRes, configRes] = await Promise.all([
          client.get(`/songs/${id}`),
          client.get('/config'),
        ])
        if (!cancelled) {
          setSong(songRes.data)
          setChordsEnabled(configRes.data.chords_enabled)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [id])

  async function handleEnrich() {
    setEnriching(true)
    try {
      await client.post(`/songs/${id}/enrich`)
      // Poll until validated
      const poll = setInterval(async () => {
        const { data } = await client.get(`/songs/${id}`)
        if (data.validated || data.validation_error) {
          setSong(data)
          setEnriching(false)
          clearInterval(poll)
        }
      }, 2000)
    } catch {
      setEnriching(false)
    }
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

  // Riepilogo di ciò che viaggia con il brano, letto dagli stessi endpoint della pagina
  async function openMove() {
    setMoving({ message: 'Preparo il riepilogo…', busy: true, error: '' })
    let comments = []
    let videos = []
    let takes = []
    try {
      ;[comments, videos, takes] = (await Promise.all([
        client.get(`/songs/${id}/comments`), client.get(`/songs/${id}/videos`), client.get(`/songs/${id}/takes`),
      ])).map((r) => r.data)
    } catch {
      // il riepilogo è solo informativo: si può spostare lo stesso
    }
    const carried = [
      song.lyrics ? 'il testo' : null,
      comments.length ? plural(comments.length, 'commento', 'commenti') : null,
      takes.length ? plural(takes.length, 'registrazione', 'registrazioni') : null,
      videos.length ? plural(videos.length, 'link video', 'link video') : null,
    ].filter(Boolean)
    const back = song.studio_project_id ? ' Il brano torna nel brano di prova da cui era stato promosso.' : ' Diventa un brano di prova in stato «Idea».'
    setMoving({
      busy: false,
      error: '',
      message: `«${song.title}» passa nelle Prove${carried.length ? ` con ${carried.join(', ')}` : ''}.${back} `
        + "Si perdono i like, la copertina, l'artista, la tablatura, gli accordi automatici e la sezione (Proposta, Da provare, In scaletta): il brano non sarà più nella lista.",
    })
  }

  async function doMove() {
    setMoving((m) => ({ ...m, busy: true, error: '' }))
    try {
      const { data } = await client.post(`/songs/${id}/to-studio`)
      navigate(`/studio/${data.project_id}`, { replace: true })
    } catch (err) {
      const detail = err?.response?.data?.detail
      setMoving((m) => ({ ...m, busy: false, error: typeof detail === 'string' ? detail : 'Spostamento non riuscito, riprova' }))
    }
  }

  const canMove = song && (song.proposed_by_id === user?.id || isAdmin())
  const shareCtx = song && { path: `/songs/${id}`, title: song.title, artist: song.artist }
  const sharePart = (label, part) => share({ kind: 'songPart', ctx: { ...shareCtx, label }, path: shareCtx.path, params: { focus: part } })

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <RefreshCw className="w-6 h-6 text-gray-600 animate-spin" />
      </div>
    )
  }

  if (!song) {
    return (
      <div className="min-h-screen flex items-center justify-center text-gray-400">
        Brano non trovato
      </div>
    )
  }

  return (
    <div className="min-h-screen pb-8">
      {/* Header */}
      <div className="sticky top-0 z-10 flex items-center gap-3 px-4 py-3 bg-gray-950/95 backdrop-blur border-b border-gray-800">
        <button onClick={() => navigate(-1)} className="p-1 text-gray-400 hover:text-gray-200" aria-label="Indietro">
          <ArrowLeft className="w-6 h-6" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-white truncate">{song.title}</h1>
          <p className="text-xs text-gray-400 truncate">{song.artist}</p>
        </div>
        <ShareButton kind="song" ctx={shareCtx} path={shareCtx.path} label="Condividi la cover" />
        {canMove && (
          <button onClick={openMove} className="p-2 text-gray-400 hover:text-gray-200" title="Sposta in Prove" aria-label="Sposta in Prove">
            <Layers className="w-5 h-5" />
          </button>
        )}
        <button
          onClick={() => navigate(`/songs/${id}/edit`)}
          className="p-2 text-gray-400 hover:text-gray-200"
          aria-label="Modifica"
        >
          <Pencil className="w-5 h-5" />
        </button>
      </div>

      {/* Cover + meta */}
      <div className="flex gap-4 p-4">
        <div className="flex-shrink-0 w-24">
          <div className="w-24 h-24 rounded-xl overflow-hidden bg-gray-800 flex items-center justify-center">
            {song.cover_url ? (
              <img src={song.cover_url} alt={song.title} className="w-full h-full object-cover" />
            ) : (
              <Music className="w-8 h-8 text-gray-600" />
            )}
          </div>
          <button
            onClick={() => setPickingCover(true)}
            className="mt-1 w-full text-center text-[11px] text-brand-400 hover:text-brand-300"
          >
            Cambia copertina
          </button>
        </div>
        <div className="flex-1 min-w-0 flex flex-col justify-center gap-1">
          <span className={`self-start text-xs px-2 py-0.5 rounded-full ${CATEGORY_COLORS[song.category]}`}>
            {CATEGORY_LABELS[song.category]}
          </span>
          <p className="text-xs text-gray-400">
            Proposto da <span className="text-gray-200">{song.proposed_by_username}</span>
          </p>
          <p className="text-xs text-gray-400">
            Modificato da <span className="text-gray-200">{song.last_modified_by_username}</span>
          </p>
          <LikeButton songId={id} tour />
          {!song.validated && !song.validation_error && (
            <span className="flex items-center gap-1 text-xs text-yellow-400">
              <RefreshCw className="w-3 h-3 animate-spin" /> Validazione in corso...
            </span>
          )}
          {song.studio_project_id && (
            <Link to={`/studio/${song.studio_project_id}`} className="flex items-center gap-1 text-xs text-purple-300 hover:text-purple-200">
              <AudioLines className="w-3 h-3" /> Inedito · Materiale delle prove
            </Link>
          )}
          {song.validation_error && song.unverified && (
            <span className="text-xs text-amber-400">
              Non verificato: non trovato online (forse un brano inedito). Inserito a mano.
            </span>
          )}
          {song.validation_error && !song.unverified && (
            <span className="text-xs text-red-400">{song.validation_error}</span>
          )}
        </div>
      </div>

      {/* Links */}
      {(song.youtube_url || song.chords_url) && (
        <div className="px-4 flex gap-3 mb-4">
          {song.youtube_url && (
            <a
              href={song.youtube_url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-900/30 border border-red-800/50 text-red-300 text-sm"
            >
              <Youtube className="w-4 h-4" />
              YouTube Music
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
          {chordsEnabled && song.chords_url && (
            <a
              href={song.chords_url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-900/30 border border-blue-800/50 text-blue-300 text-sm"
            >
              <Guitar className="w-4 h-4" />
              Tablatura
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}

      {/* Video e registrazioni delle prove */}
      <SongMedia songId={id} title={song.title} shareCtx={shareCtx} onLoaded={() => setMediaReady(true)} />

      {/* Re-enrich */}
      <div className="px-4 mb-4">
        <button
          onClick={handleEnrich}
          disabled={enriching}
          className="flex items-center gap-2 text-sm text-brand-400 hover:text-brand-300 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${enriching ? 'animate-spin' : ''}`} />
          {enriching ? 'Aggiornamento...' : chordsEnabled ? 'Ricarica testi e accordi' : 'Ricarica testi'}
        </button>
      </div>

      {/* Chords */}
      {chordsEnabled && song.chords_text ? (
        <div className="px-4 mb-6">
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-gray-300">Accordi</h2>
            <span className="text-[10px] text-gray-600 italic">generati da AI</span>
          </div>
          <pre className="whitespace-pre-wrap text-sm text-blue-200 font-mono leading-relaxed overflow-x-auto">
            {song.chords_text}
          </pre>
        </div>
      ) : chordsEnabled && song.validated ? (
        <p className="px-4 mb-4 text-sm text-gray-500 italic">Accordi non disponibili</p>
      ) : null}

      {/* Lyrics */}
      {song.lyrics ? (
        <div className="px-4 rounded-xl" data-share-id="lyrics">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-gray-300 flex items-center gap-1">
              Testo
              <button
              type="button"
              onClick={() => sharePart('testo', 'lyrics')}
              className="p-1 text-gray-500 hover:text-brand-300"
              aria-label="Condividi il testo"
              data-testid="share-section"
            >
              <Share2 className="w-3.5 h-3.5" />
            </button>
            </h2>
            <div className="flex items-center gap-2">
              <button
                onClick={() => navigate(`/songs/${id}/lyrics`)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-xs font-medium"
              >
                <FileText className="w-4 h-4" />
                Modifica testo
              </button>
              <button
                data-tour="fullscreen-btn"
                onClick={() => { setFullscreen(true); trackStep('prompter') }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-on-accent text-xs font-semibold"
              >
                <Maximize2 className="w-4 h-4" />
                Schermo intero
              </button>
            </div>
          </div>
          <TimingLink to={`/songs/${id}/timing`} timing={song.lyrics_timing} />
          <LyricsView text={song.lyrics} fontSize={15} className="text-gray-300 font-sans" />
        </div>
      ) : (
        <div className="px-4 rounded-xl" data-share-id="lyrics">
          <h2 className="text-sm font-semibold text-gray-300 mb-2">Testo</h2>
          <p className="text-sm text-gray-500 italic mb-3">Testo non disponibile</p>
          <button
            onClick={() => navigate(`/songs/${id}/lyrics`)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm font-medium"
          >
            <FileText className="w-4 h-4" />
            Aggiungi testo
          </button>
          <p className="text-xs text-gray-500 mt-2">Puoi scriverlo, incollarlo o leggerlo da una foto.</p>
        </div>
      )}

      {pickingCover && (
        <CoverPicker
          song={song}
          onChanged={setSong}
          onClose={() => setPickingCover(false)}
        />
      )}

      {moving && (
        <ConfirmDialog
          title="Sposta in Prove"
          message={moving.error ? `${moving.message} — ${moving.error}` : moving.message}
          confirmLabel={moving.busy ? 'Un attimo…' : 'Sposta'}
          onConfirm={() => !moving.busy && doMove()}
          onCancel={() => !moving.busy && setMoving(null)}
        />
      )}

      {fullscreen && song.lyrics && (
        <Teleprompter
          song={song}
          onClose={() => setFullscreen(false)}
          onSpeedSave={(speed) => client.put(`/songs/${id}/tp-speed`, { speed }).catch(() => {})}
        />
      )}

      <div className="mt-8 border-t border-gray-800 pt-4 pb-4" data-share-id="comments">
        <CommentSection
          songId={id}
          onCount={() => setCommentsReady(true)}
          shareCtx={shareCtx}
          sectionShare={{ kind: 'songPart', ctx: { ...shareCtx, label: 'commenti' }, path: shareCtx.path, params: { focus: 'comments' } }}
        />
      </div>
    </div>
  )
}
