import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Circle, Globe, Pause, Play, Save, Trash2, Undo2, X } from 'lucide-react'
import client from '../api/client'
import ConfirmDialog from '../components/ConfirmDialog'
import { parse } from '../lib/chordpro'
import {
  createClock,
  editorReducer,
  fillTimes,
  formatMs,
  fromLrc,
  initEditor,
  lineAt,
  remap,
  sungLines,
  toTiming,
} from '../lib/lyricsTiming'

const COUNTDOWN_S = 3
const RESUME_BACK_MS = 5000
const DURATION_WARN_S = 5

/**
 * Riproduttore del riferimento: un audio/video dell'app oppure un semplice cronometro.
 * Stessa interfaccia per entrambi: time(), play(), pause(), seek(ms), playing.
 */
function makePlayer(media) {
  if (!media) {
    const c = createClock()
    return {
      time: () => c.time(),
      play: () => c.play(),
      pause: () => c.pause(),
      seek: (ms) => c.seek(ms),
      get playing() {
        return c.playing
      },
      duration: () => null,
    }
  }
  return {
    time: () => media.currentTime * 1000,
    play: () => media.play().catch(() => {}),
    pause: () => media.pause(),
    seek: (ms) => {
      media.currentTime = Math.max(0, ms / 1000)
    },
    get playing() {
      return !media.paused
    },
    duration: () => (Number.isFinite(media.duration) ? media.duration : null),
  }
}

export default function LyricsTiming() {
  // Stessa pagina per le cover (/songs/:id/timing) e per i brani di prova (/studio/:pid/timing)
  const { id, pid } = useParams()
  const inStudio = !!pid
  const apiBase = inStudio ? `/studio/projects/${pid}` : `/songs/${id}`
  const backPath = inStudio ? `/studio/${pid}` : `/songs/${id}`
  const navigate = useNavigate()

  const [song, setSong] = useState(null)
  const [loading, setLoading] = useState(true)
  const [sources, setSources] = useState([]) // [{ key, title, url }]
  const [sourceKey, setSourceKey] = useState('')
  const [ed, dispatch] = useReducer(editorReducer, initEditor([]))
  const [selected, setSelected] = useState(null) // riga con i comandi di correzione aperti
  const [now, setNow] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [recording, setRecording] = useState(null) // null | { countdown }
  const [lrc, setLrc] = useState(null) // null | { loading } | { results } | { error }
  const [src, setSrc] = useState({ lrclib: false, tap: false })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const mediaRef = useRef(null)
  const playerRef = useRef(makePlayer(null))
  const rowRefs = useRef({})

  useEffect(() => {
    let cancelled = false
    const reqs = [client.get(apiBase)]
    if (!inStudio) reqs.push(client.get(`/songs/${id}/takes`).catch(() => ({ data: [] })))
    Promise.all(reqs)
      .then(([songRes, audioRes]) => {
        if (cancelled) return
        const data = songRes.data
        setSong(data)
        const lines = sungLines(data.lyrics || '')
        const times = data.lyrics_timing ? remap(data.lyrics_timing, data.lyrics).times : lines.map(() => null)
        dispatch({ type: 'load', times })
        const saved = data.lyrics_timing?.src
        setSrc({ lrclib: saved === 'lrclib' || saved === 'mixed', tap: saved === 'tap' || saved === 'mixed' })
        // Riferimenti: i contenuti del brano di prova o del brano (stessa forma)
        const takes = inStudio ? (data.takes || []) : (audioRes?.data || [])
        const list = takes.map((t) => ({ key: `t${t.id}`, title: t.title, url: t.file_url, kind: t.kind }))
        setSources(list)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [apiBase, id, inStudio])

  const lyrics = song?.lyrics || ''
  const lines = useMemo(() => sungLines(lyrics), [lyrics])
  const parsed = useMemo(() => parse(lyrics), [lyrics])
  const filled = useMemo(() => fillTimes(ed.times), [ed.times])
  const current = filled && playing ? lineAt(now, filled) : -1
  const marked = ed.times.filter((t) => t !== null).length
  const dirty = ed.dirty
  const source = sources.find((s) => s.key === sourceKey) || null

  // Riferimento cambiato: si ferma tutto e si riparte da zero
  useEffect(() => {
    playerRef.current.pause()
    playerRef.current = makePlayer(source ? mediaRef.current : null)
    setPlaying(false)
    setNow(0)
  }, [source])

  // Orologio a schermo (10 volte al secondo bastano)
  useEffect(() => {
    if (!playing) return undefined
    const t = setInterval(() => {
      const p = playerRef.current
      setNow(p.time())
      if (!p.playing) setPlaying(false)
    }, 100)
    return () => clearInterval(t)
  }, [playing])

  // In anteprima la riga corrente resta in vista
  useEffect(() => {
    if (current < 0 || recording) return
    rowRefs.current[current]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [current, recording])

  // Chiusura della scheda o ricarica con modifiche non salvate
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => () => playerRef.current.pause(), [])

  function play() {
    playerRef.current.play()
    setPlaying(true)
  }

  function pause() {
    playerRef.current.pause()
    setPlaying(false)
    setNow(playerRef.current.time())
  }

  function seek(ms) {
    playerRef.current.seek(Math.max(0, ms))
    setNow(Math.max(0, ms))
  }

  function leave() {
    if (dirty) setConfirmLeave(true)
    else navigate(-1)
  }

  // ── Registrazione a tocco ─────────────────────────────────────────────────

  function startRecording(fromStart) {
    setSelected(null)
    pause()
    if (fromStart) {
      dispatch({ type: 'cursor', i: 0 })
      seek(0)
    } else {
      const ref = filled?.[ed.cursor]
      seek(ref !== undefined ? ref - RESUME_BACK_MS : 0)
    }
    setRecording({ countdown: COUNTDOWN_S })
  }

  // Conteggio prima di partire (un tocco lo salta)
  useEffect(() => {
    if (!recording || recording.countdown <= 0) return undefined
    const t = setTimeout(() => {
      const next = recording.countdown - 1
      if (next <= 0) play()
      setRecording({ countdown: next })
    }, 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording])

  const mark = useCallback(() => {
    if (!recording) return
    if (recording.countdown > 0) {
      setRecording({ countdown: 0 })
      play()
      return
    }
    dispatch({ type: 'mark', t: playerRef.current.time() })
    setSrc((s) => ({ ...s, tap: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording])

  function stopRecording() {
    pause()
    setRecording(null)
  }

  // Ultima riga segnata: la registrazione finisce da sola
  useEffect(() => {
    if (recording && recording.countdown <= 0 && ed.cursor >= lines.length) {
      pause()
      setRecording(null)
      setNotice('Tempi registrati: controllali con l’anteprima e salva.')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ed.cursor, recording, lines.length])

  // Tastiera e pedale durante la registrazione
  useEffect(() => {
    if (!recording) return undefined
    function onKey(e) {
      if ([' ', 'Enter', 'PageDown', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        mark()
      } else if (['ArrowLeft', 'PageUp', 'ArrowUp', 'Backspace'].includes(e.key)) {
        e.preventDefault()
        dispatch({ type: 'undo' })
      } else if (e.key === 'Escape') {
        stopRecording()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ── Ricerca online ────────────────────────────────────────────────────────

  async function searchLrc() {
    setError('')
    setLrc({ loading: true })
    try {
      const { data } = await client.get(`/songs/${id}/timing/lrclib`)
      setLrc({ results: data.results || [] })
    } catch (err) {
      setLrc({ error: err.response?.data?.detail || 'Ricerca non riuscita' })
    }
  }

  function applyLrc(r) {
    const res = fromLrc(r.lrc, lyrics)
    setLrc(null)
    if (res.matched === 0) {
      setError('Nessuna riga del testo corrisponde a quella trovata online.')
      return
    }
    dispatch({ type: 'load', times: res.times, dirty: true })
    setSrc({ lrclib: true, tap: false }) // i tempi trovati sostituiscono tutti quelli di prima
    let msg = `Abbinate ${res.matched} righe su ${res.total}: controlla i tempi con l’anteprima prima di salvare.`
    const dur = playerRef.current.duration()
    if (dur && r.duration_s && Math.abs(dur - r.duration_s) > DURATION_WARN_S) {
      msg += ` Attenzione: la versione online dura ${formatMs(r.duration_s * 1000).slice(0, -2)}, il vostro audio ${formatMs(dur * 1000).slice(0, -2)}.`
    }
    setNotice(msg)
  }

  // ── Salvataggio ───────────────────────────────────────────────────────────

  async function handleSave() {
    setError('')
    setSaving(true)
    try {
      const kind = src.lrclib && src.tap ? 'mixed' : src.lrclib ? 'lrclib' : 'tap'
      const timing = ed.times.some((t) => t !== null) ? toTiming(lyrics, ed.times, kind) : null
      await client.put(`${apiBase}/timing`, { timing })
      dispatch({ type: 'saved' })
      navigate(backPath, { replace: true })
    } catch (err) {
      setError(err.response?.data?.detail || 'Errore durante il salvataggio')
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <div className="w-6 h-6 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }
  if (!song) return <div className="p-6 text-center text-gray-400">Brano non trovato</div>

  const small = 'px-2.5 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-xs font-medium text-gray-200 active:bg-gray-700'
  const idxOfLi = new Map(lines.map((l, i) => [l.li, i]))

  return (
    <div className="min-h-screen pb-28">
      <header className="sticky top-0 z-10 bg-gray-950 border-b border-gray-800 px-4 py-3 flex items-center gap-3">
        <button onClick={leave} className="p-1 -ml-1 text-gray-400 hover:text-gray-200" aria-label="Indietro">
          <ArrowLeft className="w-6 h-6" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-white truncate">Tempi del testo</h1>
          <p className="text-xs text-gray-400 truncate">{song.artist ? `${song.title} — ${song.artist}` : song.title}</p>
        </div>
      </header>

      {/* Il media resta nella pagina (nascosto): così suona anche il video di un contenuto */}
      <video ref={mediaRef} src={source?.url} preload="auto" playsInline className="hidden" />

      <div className="p-4 space-y-3">
        {error && <p className="text-red-400 text-sm">{error}</p>}
        {notice && <p className="text-amber-300 text-sm">{notice}</p>}

        {lines.length === 0 ? (
          <p className="text-sm text-gray-500 italic">Il brano non ha righe di testo da sincronizzare.</p>
        ) : (
          <>
            <div className="space-y-1">
              <label className="text-xs text-gray-400" htmlFor="timing-source">Ascolta mentre segni i tempi</label>
              <select
                id="timing-source"
                data-testid="timing-source"
                value={sourceKey}
                onChange={(e) => setSourceKey(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-100 text-sm"
              >
                <option value="">Nessun audio (cronometro: ascolta da un'altra fonte)</option>
                {sources.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.kind === 'video' ? 'Video' : 'Audio'}: {s.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => startRecording(true)}
                data-testid="timing-record"
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-red-600/90 text-on-solid text-sm font-semibold"
              >
                <Circle className="w-4 h-4 fill-current" />
                Registra i tempi
              </button>
              {ed.cursor > 0 && ed.cursor < lines.length && (
                <button onClick={() => startRecording(false)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm font-medium">
                  Riprendi dalla riga {ed.cursor + 1}
                </button>
              )}
              {!inStudio && (
                <button
                  onClick={searchLrc}
                  data-testid="timing-lrclib"
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm font-medium"
                >
                  <Globe className="w-4 h-4" />
                  Cerca tempi online
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              <span>Sposta tutto:</span>
              {[-1000, -100, 100, 1000].map((d) => (
                <button key={d} className={small} onClick={() => dispatch({ type: 'shiftAll', d })}>
                  {d > 0 ? '+' : '−'}{Math.abs(d) / 1000}s
                </button>
              ))}
              <span className="ml-auto" data-testid="timing-count">{marked}/{lines.length} righe</span>
              {marked > 0 && (
                <button className={`${small} text-red-300`} onClick={() => setConfirmClear(true)} aria-label="Cancella tutti i tempi">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <p className="text-xs text-gray-500">
              Tocca il tempo di una riga per correggerlo; tocca il testo per ascoltare da lì. Le righe senza tempo si stimano fra le vicine.
            </p>

            <div className="rounded-xl border border-gray-800 divide-y divide-gray-800/70" data-testid="timing-list">
              {parsed.map((l, li) => {
                if (l.type === 'section') {
                  return (
                    <div key={li} className="px-3 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      {l.label}
                    </div>
                  )
                }
                const i = idxOfLi.get(li)
                if (i === undefined) return null
                const t = ed.times[i]
                const isCur = i === current
                const isSel = i === selected
                return (
                  <div
                    key={li}
                    ref={(el) => { rowRefs.current[i] = el }}
                    data-row={i}
                    className={`px-3 py-2 ${isCur ? 'bg-brand-600/15' : ''}`}
                  >
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => setSelected(isSel ? null : i)}
                        className={`shrink-0 w-16 text-left tabular-nums text-sm ${
                          t === null ? 'text-gray-600' : isSel ? 'text-brand-300 font-semibold' : 'text-gray-300'
                        }`}
                        aria-label={`Correggi il tempo della riga ${i + 1}`}
                        data-testid="row-time"
                      >
                        {t === null ? (filled ? <span className="italic">~{formatMs(filled[i])}</span> : '—') : formatMs(t)}
                      </button>
                      <button
                        onClick={() => filled && seek(filled[i])}
                        className={`flex-1 min-w-0 text-left text-sm truncate ${isCur ? 'text-white font-medium' : 'text-gray-300'}`}
                      >
                        {lines[i].text}
                      </button>
                    </div>
                    {isSel && (
                      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="row-tools">
                        {[-1000, -100, 100, 1000].map((d) => (
                          <button key={d} className={small} disabled={t === null} onClick={() => dispatch({ type: 'nudge', i, d })}>
                            {d > 0 ? '+' : '−'}{Math.abs(d) / 1000}s
                          </button>
                        ))}
                        <button className={small} onClick={() => dispatch({ type: 'set', i, t: playerRef.current.time() })}>
                          Ora ({formatMs(now)})
                        </button>
                        {t === null && filled && (
                          <button className={small} onClick={() => dispatch({ type: 'set', i, t: filled[i] })}>
                            Usa la stima
                          </button>
                        )}
                        {t !== null && (
                          <button className={`${small} text-gray-400`} onClick={() => dispatch({ type: 'set', i, t: null })}>
                            Togli
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>

      <div className="fixed bottom-0 inset-x-0 z-10 bg-gray-950/95 backdrop-blur border-t border-gray-800 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="max-w-2xl mx-auto flex items-center gap-2">
          <button
            onClick={() => (playing ? pause() : play())}
            disabled={lines.length === 0}
            data-testid="timing-preview"
            className="flex items-center justify-center w-12 h-12 rounded-xl bg-gray-800 border border-gray-700 text-gray-100 disabled:opacity-50"
            aria-label={playing ? 'Pausa anteprima' : 'Anteprima'}
          >
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
          </button>
          <span className="w-16 text-sm tabular-nums text-gray-300" data-testid="timing-now">{formatMs(now)}</span>
          <button
            onClick={handleSave}
            disabled={saving || !dirty}
            data-testid="timing-save"
            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-on-accent font-semibold text-base transition disabled:opacity-50"
          >
            <Save className="w-5 h-5" />
            {saving ? 'Salvataggio…' : dirty ? 'Salva' : 'Nessuna modifica'}
          </button>
        </div>
      </div>

      {recording && (
        <div className="fixed inset-0 z-50 bg-gray-950 flex flex-col select-none" data-testid="timing-recorder">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800">
            <span className="text-sm tabular-nums text-gray-300">{formatMs(now)}</span>
            <span className="text-xs text-gray-500">Riga {Math.min(ed.cursor + 1, lines.length)} di {lines.length}</span>
          </div>
          <button
            onClick={mark}
            data-testid="timing-tap"
            className="flex-1 flex flex-col items-center justify-center gap-6 px-6 text-center active:bg-gray-900"
          >
            {recording.countdown > 0 ? (
              <>
                <span className="text-7xl font-bold text-brand-400 tabular-nums">{recording.countdown}</span>
                <span className="text-sm text-gray-500">Tocca per partire subito</span>
              </>
            ) : (
              <>
                <span className="text-base text-gray-600 line-clamp-1">{lines[ed.cursor - 1]?.text || ' '}</span>
                <span className="text-3xl font-semibold text-white leading-snug">{lines[ed.cursor]?.text || 'Fine'}</span>
                <span className="text-lg text-gray-500 line-clamp-2">{lines[ed.cursor + 1]?.text || ' '}</span>
                <span className="text-xs text-gray-500">Tocca (o premi il pedale) quando inizia la riga</span>
              </>
            )}
          </button>
          <div className="flex gap-2 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-gray-800">
            <button
              onClick={() => dispatch({ type: 'undo' })}
              disabled={!ed.history.length}
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-gray-800 text-gray-200 font-medium disabled:opacity-40"
            >
              <Undo2 className="w-5 h-5" /> Annulla riga
            </button>
            <button
              onClick={stopRecording}
              data-testid="timing-stop"
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-600 text-on-accent font-semibold"
            >
              <X className="w-5 h-5" /> Fine
            </button>
          </div>
        </div>
      )}

      {lrc && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setLrc(null)}>
          <div
            className="w-full sm:max-w-md max-h-[80vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-gray-900 border border-gray-800 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
            data-testid="lrclib-sheet"
          >
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold text-white">Tempi trovati online</h2>
              <button onClick={() => setLrc(null)} className="p-1 text-gray-400" aria-label="Chiudi">
                <X className="w-5 h-5" />
              </button>
            </div>
            {lrc.loading && <p className="text-sm text-gray-400">Ricerca su LRCLIB…</p>}
            {lrc.error && <p className="text-sm text-red-400">{lrc.error}</p>}
            {lrc.results && lrc.results.length === 0 && (
              <p className="text-sm text-gray-400">Nessun risultato per questo brano. Puoi registrare i tempi a tocco.</p>
            )}
            {lrc.results && lrc.results.length > 0 && (
              <ul className="space-y-2">
                {lrc.results.map((r) => (
                  <li key={r.id}>
                    <button
                      disabled={!r.synced}
                      onClick={() => applyLrc(r)}
                      data-testid="lrclib-result"
                      className="w-full text-left px-3 py-2.5 rounded-xl bg-gray-800 border border-gray-700 disabled:opacity-40"
                    >
                      <p className="text-sm text-gray-100 truncate">{r.title} — {r.artist}</p>
                      <p className="text-xs text-gray-500 truncate">
                        {r.album || 'Album sconosciuto'}
                        {r.duration_s ? ` · ${Math.floor(r.duration_s / 60)}:${String(r.duration_s % 60).padStart(2, '0')}` : ''}
                        {r.synced ? '' : ' · senza tempi'}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-[11px] text-gray-500">Fonte: lrclib.net. Si inviano solo artista e titolo.</p>
          </div>
        </div>
      )}

      {confirmClear && (
        <ConfirmDialog
          title="Cancellare tutti i tempi?"
          message="Le righe torneranno senza tempo. La modifica vale dopo Salva."
          cancelLabel="Annulla"
          confirmLabel="Cancella"
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            dispatch({ type: 'clearAll' })
            setConfirmClear(false)
          }}
        />
      )}

      {confirmLeave && (
        <ConfirmDialog
          title="Modifiche non salvate"
          message="Uscendo perdi i tempi modificati."
          cancelLabel="Resta"
          confirmLabel="Esci senza salvare"
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => navigate(-1)}
        />
      )}
    </div>
  )
}
