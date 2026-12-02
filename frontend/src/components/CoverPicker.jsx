import { useEffect, useRef, useState } from 'react'
import { Camera, Check, Images, Loader2, Music, Trash2, Video, X } from 'lucide-react'
import client from '../api/client'
import { resizeImage } from '../lib/imageResize'

const COVER_MAX_SIDE = 1000
const COVER_MAX_BYTES = 1.9 * 1024 * 1024

const SOURCES = [
  { value: 'auto', label: 'Automatica', hint: 'Immagine caricata, poi copertina ufficiale, poi video', available: () => true },
  { value: 'upload', label: 'Immagine caricata', hint: null, available: (s) => s.cover_uploaded },
  { value: 'official', label: 'Copertina ufficiale', hint: null, available: (s) => s.has_official_cover },
  { value: 'video', label: 'Miniatura di un video', hint: null, available: (s) => s.has_video_cover },
]

function formatDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' })
}

/**
 * Copertina di una cover (`song`) o di un brano di prova (`project`): carica un'immagine da file o fotocamera
 * e, per le cover, sceglie quale sorgente mostrare (automatica, immagine caricata, ufficiale, miniatura di un video).
 */
export default function CoverPicker({ song, project, onChanged, onClose }) {
  const item = song || project
  const base = song ? `/songs/${song.id}` : `/studio/projects/${project.id}`
  const [videos, setVideos] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)
  const showVideos = song && song.cover_pref === 'video'

  useEffect(() => {
    if (!showVideos) return undefined
    let cancelled = false
    client.get(`/songs/${song.id}/videos`)
      .then(({ data }) => { if (!cancelled) setVideos(data.filter((v) => v.cover_thumb)) })
      .catch(() => { if (!cancelled) setVideos([]) })
    return () => { cancelled = true }
  }, [showVideos, song?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn) {
    setBusy(true)
    setError('')
    try {
      const { data } = await fn()
      onChanged(data)
    } catch (err) {
      const detail = err.response?.data?.detail
      setError(typeof detail === 'string' ? detail : err.message || 'Operazione non riuscita')
    } finally {
      setBusy(false)
    }
  }

  async function handleFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    await run(async () => {
      const blob = await resizeImage(file, { maxSide: COVER_MAX_SIDE, maxBytes: COVER_MAX_BYTES })
      const form = new FormData()
      form.append('image', blob, 'cover.jpg')
      return client.post(`${base}/cover/image`, form, { timeout: 60000 })
    })
  }

  const chooseSource = (source, videoId) => run(() => client.put(`${base}/cover`, { source, video_id: videoId ?? null }))
  const removeImage = () => run(() => client.delete(`${base}/cover/image`))

  const hasUpload = song ? song.cover_uploaded : Boolean(project.cover_url)
  // Quale video è in uso adesso: quello scelto, altrimenti il primo (il più recente)
  const activeVideoId = song?.cover_video_id ?? videos?.[0]?.id

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/60">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-2xl">
        <div className="flex items-center justify-between px-5 pt-4">
          <h3 className="text-white font-semibold text-base">Copertina</h3>
          <button onClick={onClose} aria-label="Chiudi" className="p-1 text-gray-400 hover:text-gray-200">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-24 h-24 rounded-xl overflow-hidden bg-gray-800 flex items-center justify-center flex-shrink-0">
              {item.cover_url
                ? <img src={item.cover_url} alt="" className="w-full h-full object-cover" data-testid="cover-preview" />
                : <Music className="w-8 h-8 text-gray-600" />}
            </div>
            <div className="flex-1 space-y-2">
              <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={handleFile} className="hidden" />
              <input ref={galleryRef} type="file" accept="image/*" onChange={handleFile} className="hidden" data-testid="cover-file" />
              <button
                onClick={() => galleryRef.current?.click()}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Images className="w-4 h-4" />}
                Carica immagine
              </button>
              <button
                onClick={() => cameraRef.current?.click()}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm disabled:opacity-50"
              >
                <Camera className="w-4 h-4" />
                Scatta foto
              </button>
            </div>
          </div>

          {hasUpload && (
            <button
              type="button"
              disabled={busy}
              onClick={removeImage}
              className="flex items-center gap-1.5 text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Rimuovi immagine caricata
            </button>
          )}

          {song && (
            <div className="space-y-1.5">
              <p className="text-xs text-gray-500">Quale mostrare</p>
              {SOURCES.map((o) => {
                const ok = o.available(song)
                const active = song.cover_pref === o.value
                return (
                  <button
                    key={o.value}
                    type="button"
                    disabled={busy || !ok}
                    onClick={() => chooseSource(o.value, o.value === 'video' ? song.cover_video_id : null)}
                    className={`w-full text-left flex items-center gap-3 px-3 py-2 rounded-xl border disabled:opacity-40 ${
                      active ? 'border-brand-500 bg-brand-500/10' : 'border-gray-700 hover:border-gray-500'
                    }`}
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-white">{o.label}</span>
                      {o.hint && <span className="block text-[11px] text-gray-500">{o.hint}</span>}
                      {!ok && o.value !== 'auto' && <span className="block text-[11px] text-gray-500">Non disponibile</span>}
                    </span>
                    {active && <Check className="w-4 h-4 text-brand-400 flex-shrink-0" />}
                  </button>
                )
              })}
            </div>
          )}

          {showVideos && (
            <div className="space-y-2">
              {videos === null && <Loader2 className="w-5 h-5 text-gray-500 animate-spin" />}
              {videos?.length === 0 && <p className="text-sm text-gray-400">Nessun video con una miniatura.</p>}
              {videos?.length > 0 && (
                <>
                  <p className="text-xs text-gray-500">Scegli da quale video prendere la miniatura.</p>
                  <div className="grid grid-cols-2 gap-3">
                    {videos.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        disabled={busy}
                        onClick={() => chooseSource('video', v.id)}
                        className={`text-left rounded-xl overflow-hidden border disabled:opacity-50 ${
                          v.id === activeVideoId ? 'border-brand-500' : 'border-gray-700 hover:border-gray-500'
                        }`}
                      >
                        <div className="relative aspect-video bg-gray-800 flex items-center justify-center">
                          <img
                            src={v.cover_thumb}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                            onError={(e) => { e.currentTarget.style.display = 'none' }}
                          />
                          <Video className="absolute w-6 h-6 text-gray-600 -z-0" />
                          {v.id === activeVideoId && (
                            <span className="absolute top-1 right-1 p-0.5 rounded-full bg-brand-600">
                              <Check className="w-3 h-3 text-on-accent" />
                            </span>
                          )}
                        </div>
                        <div className="px-2 py-1.5">
                          <p className="text-xs text-white truncate">{v.title}</p>
                          <p className="text-[10px] text-gray-500">{formatDate(v.recorded_on)}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
      </div>
    </div>
  )
}
