import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Guitar, Keyboard, Maximize2, Minus, Pause, Play, Plus, RotateCcw, ScanFace, SkipForward, X } from 'lucide-react'
import LyricsView from './LyricsView'
import { GestureIndicator, GesturePanel, useHeadGestures } from './HeadGestures'
import { hasChords } from '../lib/chordpro'
import {
  FACTOR,
  NUDGE_MS,
  clampFactor,
  createClock,
  fillTimes,
  keyMap,
  lineAt,
  pickSpeed,
  readSpeedPref,
  remap,
  scrollAt,
  sungLines,
  timeAtY,
} from '../lib/lyricsTiming'

const FONT = { min: 16, max: 72, step: 2, def: 26 }
const SPEED = { min: 4, max: 60, step: 2, def: 14 } // righe al minuto
const LINE_HEIGHT = 1.5
const HIDE_AFTER_MS = 3000
const READ_LINE = 0.35 // linea di lettura: frazione dell'altezza dall'alto
const END_PAD_MS = 4000
const LEAD_IN_MS = 3000
const SPEED_SAVE_MS = 2000

function readNumber(key, { min, max, def }) {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n >= min && n <= max ? n : def
  } catch {
    return def
  }
}

function readRaw(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // archivio non disponibile (navigazione privata): le preferenze valgono solo per questa apertura
  }
}

const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n))

/**
 * Testo a tutto schermo. Due modalità: Tempi (segue i tempi delle righe salvati per il brano) e
 * Velocità (scorrimento costante in righe/min). Tocco sul testo = avvia/pausa.
 */
export default function Teleprompter({ song, onClose, storageId = song.id, onSpeedSave }) {
  const speedKey = `band_tp_speed_${storageId}`
  const modeKey = `band_tp_mode_${storageId}`
  const factorKey = `band_tp_factor_${storageId}`

  // Tempi delle righe cantate, riportati sul testo attuale e completati dove mancano
  const sync = useMemo(() => {
    if (!song.lyrics_timing || !song.lyrics) return null
    const lines = sungLines(song.lyrics)
    const times = fillTimes(remap(song.lyrics_timing, song.lyrics).times)
    if (!times || !lines.length) return null
    return { lis: lines.map((l) => l.li), times }
  }, [song.lyrics, song.lyrics_timing])

  const [fontSize, setFontSize] = useState(() => readNumber('band_tp_font', FONT))
  const [speed, setSpeed] = useState(() =>
    clamp(pickSpeed(readSpeedPref(readRaw(speedKey)), song.tp_speed ?? NaN, song.tp_speed_at, SPEED.def), SPEED)
  )
  const [showChords, setShowChords] = useState(() => readRaw('band_tp_chords') !== '0')
  const [modePref, setModePref] = useState(() => (readRaw(modeKey) === 'speed' ? 'speed' : 'timed'))
  const mode = sync ? modePref : 'speed'
  const [factor, setFactor] = useState(() => {
    const f = Number(readRaw(factorKey))
    return Number.isFinite(f) && f > 0 ? clampFactor(f) : 1
  })
  const [playing, setPlaying] = useState(false)
  const [uiVisible, setUiVisible] = useState(true)
  const [activeLi, setActiveLi] = useState(-1)
  const [flash, setFlash] = useState(null)
  const [showKeys, setShowKeys] = useState(false)
  const [showGestures, setShowGestures] = useState(false)

  const rootRef = useRef(null)
  const scrollRef = useRef(null)
  const contentRef = useRef(null)
  const posRef = useRef(0) // posizione frazionaria: scrollTop da solo perde i decimali
  const touchingRef = useRef(false)
  const speedRef = useRef(speed)
  const fontRef = useRef(fontSize)
  const ratioRef = useRef(null)
  const hideTimer = useRef(null)
  const flashTimer = useRef(null)
  const clockRef = useRef(null)
  if (!clockRef.current) {
    clockRef.current = createClock()
    clockRef.current.setFactor(factor)
  }
  const topsRef = useRef([])
  const writtenRef = useRef(null) // ultimo scrollTop scritto dalla modalità Tempi
  const activeRef = useRef(-1)
  const speedSave = useRef({ timer: null, value: null })

  const withChords = useMemo(() => hasChords(song.lyrics), [song.lyrics])

  // Gesti con la testa: stessi comandi di ←/→ (Tempi: ±1 s; Velocità: più lento/veloce)
  const gestureRef = useRef(null)
  const gestures = useHeadGestures((dir) => gestureRef.current?.(dir))

  speedRef.current = speed
  fontRef.current = fontSize

  // Schermo acceso e pagina sotto ferma. Lo schermo intero nativo del browser NON parte da solo:
  // su telefono mostra un avviso che copre i comandi; resta a richiesta (pulsante), dove esiste.
  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    let lock = null
    let alive = true
    async function acquire() {
      try {
        if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return
        const l = await navigator.wakeLock.request('screen')
        if (alive) lock = l
        else l.release().catch(() => {})
      } catch {
        // rifiutato (batteria scarica, browser non compatibile)
      }
    }
    acquire()
    const onVisible = () => {
      if (document.visibilityState === 'visible') acquire()
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
      lock?.release().catch(() => {})
      document.body.style.overflow = prevOverflow
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
  }, [])

  // Velocità condivisa: si salva sul server dopo una pausa nei cambi e alla chiusura
  const onSpeedSaveRef = useRef(onSpeedSave)
  onSpeedSaveRef.current = onSpeedSave
  useEffect(() => {
    const s = speedSave.current
    return () => {
      clearTimeout(s.timer)
      if (s.value !== null) onSpeedSaveRef.current?.(s.value)
    }
  }, [])

  // ── Modalità Tempi ────────────────────────────────────────────────────────

  function readLine() {
    return (scrollRef.current?.clientHeight || 0) * READ_LINE
  }

  function measure() {
    const el = contentRef.current
    if (!el || !sync) return
    topsRef.current = sync.lis.map((li) => {
      const node = el.querySelector(`[data-li="${li}"]`)
      return node ? node.offsetTop : 0
    })
  }

  function setActive(i) {
    const li = i >= 0 ? sync.lis[i] : -1
    if (li !== activeRef.current) {
      activeRef.current = li
      setActiveLi(li)
    }
  }

  /** Porta il testo alla posizione dell'istante attuale dell'orologio. */
  function placeAt(ms) {
    const el = scrollRef.current
    if (!el || !sync || !topsRef.current.length) return
    const y = scrollAt(ms, sync.times, topsRef.current) - readLine()
    el.scrollTop = y
    writtenRef.current = el.scrollTop
    setActive(lineAt(ms, sync.times))
  }

  /** Il testo è stato spostato a mano: l'orologio si riallinea alla riga sulla linea di lettura. */
  function seekFromScroll() {
    const el = scrollRef.current
    if (!el || !sync || !topsRef.current.length) return
    clockRef.current.seek(timeAtY(el.scrollTop + readLine(), sync.times, topsRef.current))
    writtenRef.current = el.scrollTop
    setActive(lineAt(clockRef.current.time(), sync.times))
  }

  const movedByHand = () => {
    const el = scrollRef.current
    return el && writtenRef.current !== null && Math.abs(el.scrollTop - writtenRef.current) > 2
  }

  // Misure delle righe: all'avvio e a ogni cambio di caratteri, accordi o dimensioni
  useLayoutEffect(() => {
    if (mode !== 'timed') return undefined
    measure()
    if (!clockRef.current.playing) placeAt(clockRef.current.time())
    const ro = new ResizeObserver(() => {
      measure()
      if (!clockRef.current.playing) placeAt(clockRef.current.time())
    })
    if (contentRef.current) ro.observe(contentRef.current)
    if (scrollRef.current) ro.observe(scrollRef.current)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sync, fontSize, showChords])

  // ── Scorrimento ───────────────────────────────────────────────────────────

  useEffect(() => {
    if (!playing) return undefined
    const el = scrollRef.current
    let raf = 0

    if (mode === 'timed') {
      const clock = clockRef.current
      const end = sync.times[sync.times.length - 1] + END_PAD_MS
      const step = () => {
        if (!touchingRef.current) {
          // Dito, inerzia o rotella: il tempo segue il testo
          if (movedByHand()) seekFromScroll()
          else placeAt(clock.time())
          if (clock.time() >= end) {
            clock.pause()
            setPlaying(false)
            setUiVisible(true)
            return
          }
        }
        raf = requestAnimationFrame(step)
      }
      raf = requestAnimationFrame(step)
      return () => cancelAnimationFrame(raf)
    }

    posRef.current = el.scrollTop
    let last = performance.now()
    const step = (now) => {
      const dt = Math.min(now - last, 100) / 1000
      last = now
      if (touchingRef.current) {
        posRef.current = el.scrollTop // il dito comanda: si riparte da dove lascia
      } else {
        // Uno scorrimento non nostro (inerzia, rotella) sposta il punto di ripartenza
        if (Math.abs(el.scrollTop - posRef.current) > 2) posRef.current = el.scrollTop
        posRef.current += ((speedRef.current * fontRef.current * LINE_HEIGHT) / 60) * dt
        const max = el.scrollHeight - el.clientHeight
        if (posRef.current >= max) {
          el.scrollTop = max
          setPlaying(false)
          setUiVisible(true)
          return
        }
        el.scrollTop = posRef.current
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, mode])

  // I comandi spariscono mentre scorre
  function armHide() {
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setUiVisible(false), HIDE_AFTER_MS)
  }
  useEffect(() => {
    clearTimeout(hideTimer.current)
    if (playing) armHide()
    else setUiVisible(true)
    return () => clearTimeout(hideTimer.current)
  }, [playing])

  useEffect(() => () => clearTimeout(flashTimer.current), [])

  function touchUi() {
    setUiVisible(true)
    if (playing) armHide()
  }

  function showFlash(text) {
    clearTimeout(flashTimer.current)
    setFlash({ text, key: Date.now() })
    flashTimer.current = setTimeout(() => setFlash(null), 800)
  }

  function toggle() {
    const el = scrollRef.current
    if (mode === 'timed') {
      const clock = clockRef.current
      if (playing) {
        clock.pause()
        setPlaying(false)
        return
      }
      if (clock.time() >= sync.times[sync.times.length - 1] + END_PAD_MS) {
        clock.seek(0)
        placeAt(0)
      } else if (movedByHand()) {
        seekFromScroll()
      }
      clock.play()
      setPlaying(true)
      return
    }
    // In fondo: il tocco ricomincia da capo
    if (!playing && el && el.scrollTop >= el.scrollHeight - el.clientHeight - 2) {
      el.scrollTop = 0
      posRef.current = 0
    }
    setPlaying((p) => !p)
  }

  const canNativeFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true

  function toggleNativeFullscreen() {
    try {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
      else rootRef.current?.requestFullscreen?.()?.catch?.(() => {})
    } catch {
      // non disponibile
    }
    touchUi()
  }

  function seekTo(ms) {
    clockRef.current.seek(ms)
    if (!clockRef.current.playing) placeAt(clockRef.current.time())
  }

  function restart() {
    if (mode === 'timed') {
      seekTo(0)
    } else {
      const el = scrollRef.current
      if (el) el.scrollTop = 0
      posRef.current = 0
    }
    touchUi()
  }

  // quiet: comando a mani libere (gesto) — basta l'etichetta sul testo, la barra resta nascosta
  function nudge(delta, quiet = false) {
    if (movedByHand()) seekFromScroll()
    seekTo(clockRef.current.time() + delta)
    showFlash(`${delta > 0 ? '+' : '−'}${Math.abs(delta) / 1000} s`)
    if (!quiet) touchUi()
  }

  function toAttack() {
    seekTo(Math.max(0, sync.times[0] - LEAD_IN_MS))
    showFlash('Attacco')
    touchUi()
  }

  function changeFactor(delta) {
    const next = clampFactor(factor + delta)
    clockRef.current.setFactor(next)
    setFactor(next)
    store(factorKey, next)
    showFlash(`Tempo ${Math.round(next * 100)}%`)
    touchUi()
  }

  function changeSpeed(delta, quiet = false) {
    const next = clamp(speed + delta, SPEED)
    setSpeed(next)
    store(speedKey, JSON.stringify({ v: next, at: new Date().toISOString() }))
    const s = speedSave.current
    s.value = next
    clearTimeout(s.timer)
    s.timer = setTimeout(() => {
      if (s.value !== null) onSpeedSaveRef.current?.(s.value)
      s.value = null
    }, SPEED_SAVE_MS)
    if (!quiet) touchUi()
  }

  function changeMode(next) {
    if (next === mode) return
    clockRef.current.pause()
    setPlaying(false)
    setModePref(next)
    store(modeKey, next)
    if (next === 'timed') {
      // si riparte dalla riga che si sta leggendo
      requestAnimationFrame(() => {
        measure()
        seekFromScroll()
        placeAt(clockRef.current.time())
      })
    }
    touchUi()
  }

  function onLineClick(li) {
    if (mode !== 'timed') {
      toggle()
      return
    }
    if (!playing) {
      toggle()
      return
    }
    const i = sync.lis.indexOf(li)
    if (i >= 0) {
      clockRef.current.seek(sync.times[i])
      showFlash('Riallineato')
    }
  }

  // Cambiando i caratteri si resta sullo stesso punto del testo (la modalità Tempi rimisura da sé)
  function keepPlace() {
    const el = scrollRef.current
    if (mode === 'speed' && el && el.scrollHeight > 0) ratioRef.current = el.scrollTop / el.scrollHeight
  }

  function changeFont(delta) {
    keepPlace()
    setFontSize((f) => {
      const next = clamp(f + delta, FONT)
      store('band_tp_font', next)
      return next
    })
    touchUi()
  }

  function toggleChords() {
    keepPlace()
    setShowChords((v) => {
      store('band_tp_chords', v ? '0' : '1')
      return !v
    })
    touchUi()
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && ratioRef.current !== null) {
      el.scrollTop = ratioRef.current * el.scrollHeight
      posRef.current = el.scrollTop
      ratioRef.current = null
    }
  }, [fontSize, showChords])

  // Tastiera e pedali voltapagina (frecce, PagGiù/PagSu, spazio, Invio)
  useEffect(() => {
    function onKey(e) {
      const action = keyMap(mode, e.key)
      if (!action) return
      e.preventDefault()
      if (action === 'toggle') {
        toggle()
        touchUi()
      } else if (action === 'fontUp') changeFont(FONT.step)
      else if (action === 'fontDown') changeFont(-FONT.step)
      else if (action === 'close') onClose()
      else if (mode === 'timed') {
        if (action === 'fwd') nudge(NUDGE_MS)
        else if (action === 'back') nudge(-NUDGE_MS)
        else if (action === 'faster') changeFactor(FACTOR.step)
        else if (action === 'slower') changeFactor(-FACTOR.step)
      } else if (action === 'faster') changeSpeed(SPEED.step)
      else if (action === 'slower') changeSpeed(-SPEED.step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  gestureRef.current = (dir) => {
    const sign = dir === 'fwd' ? 1 : -1
    if (mode === 'timed') nudge(sign * NUDGE_MS, true)
    else {
      changeSpeed(sign * SPEED.step, true)
      showFlash(`${clamp(speed + sign * SPEED.step, SPEED)} righe/min`)
    }
  }

  const btn = 'flex items-center justify-center w-11 h-11 rounded-xl bg-gray-800 active:bg-gray-700 text-gray-100'
  const timed = mode === 'timed'

  return (
    <div ref={rootRef} className="fixed inset-0 z-50 bg-gray-950 text-gray-100 select-none" data-testid="teleprompter" data-mode={mode}>
      <div
        ref={scrollRef}
        onClick={toggle}
        onTouchStart={() => { touchingRef.current = true }}
        onTouchEnd={() => { touchingRef.current = false }}
        onTouchCancel={() => { touchingRef.current = false }}
        className="absolute inset-0 overflow-y-auto overscroll-contain"
      >
        <div ref={contentRef}>
          {/* Mezza schermata vuota prima e dopo: la prima riga parte a metà schermo, l'ultima ci arriva */}
          <div style={{ height: '40vh' }} className="flex items-end justify-center pb-6">
            <div className="text-center px-5">
              <p className="text-gray-400 text-lg font-semibold">{song.title}</p>
              {song.artist && <p className="text-gray-600 text-sm">{song.artist}</p>}
            </div>
          </div>
          <LyricsView
            text={song.lyrics}
            fontSize={fontSize}
            showChords={showChords}
            activeLi={timed ? activeLi : undefined}
            onLineClick={timed ? onLineClick : undefined}
            className="px-5 mx-auto max-w-4xl font-sans"
          />
          <div style={{ height: '65vh' }} />
        </div>
      </div>

      {/* Linea di lettura e riscontro dei comandi */}
      {timed && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 w-1.5 rounded-r bg-brand-500/70"
          style={{ top: `calc(${READ_LINE * 100}% - 2px)`, height: `${fontSize * LINE_HEIGHT}px` }}
        />
      )}
      <GestureIndicator g={gestures} />
      {flash && (
        <div
          key={flash.key}
          data-testid="tp-flash"
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-gray-800/90 text-sm font-semibold text-gray-100 animate-pulse"
          style={{ top: `calc(${READ_LINE * 100}% - 3rem)` }}
        >
          {flash.text}
        </div>
      )}

      <div
        className={`absolute inset-x-0 bottom-0 bg-gray-950/95 border-t border-gray-800 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-opacity duration-300 ${
          uiVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        onClick={(e) => e.stopPropagation()}
        data-testid="tp-controls"
        data-visible={uiVisible}
      >
        <div className="flex items-center justify-center gap-2 mb-2">
          <p className="text-center text-[11px] text-gray-500">
            {timed ? 'Tocca una riga per riallinearti · fuori dal testo per fermare' : 'Tocca il testo per avviare o fermare'}
          </p>
          <button
            className="flex items-center gap-1 text-[11px] text-gray-400 underline-offset-2 hover:underline"
            onClick={() => setShowKeys((v) => !v)}
            aria-expanded={showKeys}
          >
            <Keyboard className="w-3.5 h-3.5" /> Comandi
          </button>
          <button
            className={`flex items-center gap-1 text-[11px] underline-offset-2 hover:underline ${gestures.pref.on ? 'text-green-400' : 'text-gray-400'}`}
            onClick={() => setShowGestures((v) => !v)}
            aria-expanded={showGestures}
            data-testid="gesture-open"
          >
            <ScanFace className="w-3.5 h-3.5" /> Gesti
          </button>
        </div>
        {showGestures && <GesturePanel g={gestures} timed={timed} />}
        {showKeys && (
          <div className="mx-auto max-w-xl mb-3 rounded-xl bg-gray-900 border border-gray-800 p-3 text-xs text-gray-300 space-y-1" data-testid="tp-keys">
            <p className="font-semibold text-gray-200">Tastiera e pedale</p>
            <p>Spazio / Invio: avvia o ferma</p>
            {timed ? (
              <>
                <p>→ / PagGiù: avanti 1 s · ← / PagSu: indietro 1 s</p>
                <p>↑ / ↓: tempo della band più veloce / più lento</p>
              </>
            ) : (
              <p>↑ → PagGiù: più veloce · ↓ ← PagSu: più lento</p>
            )}
            <p>+ / −: caratteri · Esc: chiudi</p>
          </div>
        )}
        <div className="mx-auto max-w-xl flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {timed ? (
            <>
              <div className="flex items-center gap-2">
                <button className={`${btn} text-sm font-semibold`} onClick={() => nudge(-NUDGE_MS)} aria-label="Indietro di 1 secondo">
                  −1s
                </button>
                <button className={`${btn} text-sm font-semibold`} onClick={() => nudge(NUDGE_MS)} aria-label="Avanti di 1 secondo">
                  +1s
                </button>
                <button className={btn} onClick={toAttack} aria-label="Salta all'attacco">
                  <SkipForward className="w-5 h-5" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button className={btn} onClick={() => changeFactor(-FACTOR.step)} aria-label="Band più lenta">
                  <Minus className="w-5 h-5" />
                </button>
                <div className="w-12 text-center leading-tight">
                  <p className="text-base font-semibold tabular-nums" data-testid="tp-factor">{Math.round(factor * 100)}%</p>
                  <p className="text-[10px] text-gray-500">tempo</p>
                </div>
                <button className={btn} onClick={() => changeFactor(FACTOR.step)} aria-label="Band più veloce">
                  <Plus className="w-5 h-5" />
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <button className={btn} onClick={() => changeSpeed(-SPEED.step)} aria-label="Più lento">
                <Minus className="w-5 h-5" />
              </button>
              <div className="w-16 text-center leading-tight">
                <p className="text-base font-semibold tabular-nums" data-testid="tp-speed">{speed}</p>
                <p className="text-[10px] text-gray-500">righe/min</p>
              </div>
              <button className={btn} onClick={() => changeSpeed(SPEED.step)} aria-label="Più veloce">
                <Plus className="w-5 h-5" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button className={`${btn} text-sm font-semibold`} onClick={() => changeFont(-FONT.step)} aria-label="Caratteri più piccoli">
              A−
            </button>
            <div className="w-10 text-center leading-tight">
              <p className="text-base font-semibold tabular-nums">{fontSize}</p>
              <p className="text-[10px] text-gray-500">px</p>
            </div>
            <button className={`${btn} text-lg font-semibold`} onClick={() => changeFont(FONT.step)} aria-label="Caratteri più grandi">
              A+
            </button>
          </div>

          {sync && (
            <div className="flex p-1 rounded-xl bg-gray-800 text-sm font-medium" role="group" aria-label="Modalità di scorrimento">
              {[
                ['timed', 'Tempi'],
                ['speed', 'Velocità'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  data-tp-mode={key}
                  aria-pressed={mode === key}
                  onClick={() => changeMode(key)}
                  className={`px-3 py-2 rounded-lg ${mode === key ? 'bg-brand-600 text-on-accent' : 'text-gray-400'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2 w-full justify-between sm:w-auto">
            <button className={btn} onClick={onClose} aria-label="Chiudi">
              <X className="w-5 h-5" />
            </button>
            <button className={btn} onClick={restart} aria-label="Ricomincia">
              <RotateCcw className="w-5 h-5" />
            </button>
            {canNativeFullscreen && (
              <button className={btn} onClick={toggleNativeFullscreen} aria-label="Schermo intero del browser">
                <Maximize2 className="w-5 h-5" />
              </button>
            )}
            {withChords && (
              <button
                className={`${btn} ${showChords ? '!bg-amber-500/20 !text-amber-400' : 'text-gray-500'}`}
                onClick={toggleChords}
                aria-label={showChords ? 'Nascondi accordi' : 'Mostra accordi'}
                aria-pressed={showChords}
              >
                <Guitar className="w-5 h-5" />
              </button>
            )}
            <button
              className="flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-brand-600 active:bg-brand-700 text-on-accent font-semibold text-sm"
              onClick={() => { toggle(); touchUi() }}
              data-testid="tp-play"
            >
              {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
              {playing ? 'Pausa' : 'Avvia'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
