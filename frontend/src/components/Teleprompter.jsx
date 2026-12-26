import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Brain, Eye, Guitar, Keyboard, Maximize2, Minus, Pause, Play, Plus, RotateCcw, ScanFace, SkipForward, X } from 'lucide-react'
import CuePrompter from './CuePrompter'
import LyricsView from './LyricsView'
import MemoryPanel from './MemoryPanel'
import { GestureIndicator, GesturePanel, useHeadGestures } from './HeadGestures'
import { hasChords, parse } from '../lib/chordpro'
import {
  CUE_CHORD_FONT,
  CUE_FONT,
  chordTail,
  cueAt,
  cueBlocks,
  cueKeyMap,
  cueLines,
  cueReducer,
  maskLine,
  readCuePref,
  readMemoryPref,
} from '../lib/lyricsMemory'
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
const CUE_KEY = 'band_tp_cue'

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

const newSeed = () => Math.floor(Math.random() * 2 ** 31)

const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n))

/**
 * Testo a tutto schermo. Due modalità: Tempi (segue i tempi delle righe salvati per il brano) e
 * Velocità (scorrimento costante in righe/min). Tocco sul testo = avvia/pausa.
 * Sopra lo scorrimento, tre viste (pannello «Memoria»): Testo, Studio (parole nascoste a livelli) e
 * Suggeritore (solo gli attacchi: a tempo sull'orologio della modalità Tempi, oppure a mano).
 */
export default function Teleprompter({ song, onClose, storageId = song.id, onSpeedSave }) {
  const speedKey = `band_tp_speed_${storageId}`
  const modeKey = `band_tp_mode_${storageId}`
  const factorKey = `band_tp_factor_${storageId}`
  const memoryKey = `band_tp_memory_${storageId}`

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

  // Memoria: vista e livello per brano, opzioni del suggeritore per dispositivo
  const [memory, setMemory] = useState(() => readMemoryPref(readRaw(memoryKey)))
  const [cuePref, setCuePref] = useState(() => readCuePref(readRaw(CUE_KEY)))
  const [seed, setSeed] = useState(newSeed)
  const [revealed, setRevealed] = useState(() => new Set())
  const [manualCue, setManualCue] = useState({ index: 0, rescue: false })
  const [autoCue, setAutoCue] = useState({ index: -1, singing: -1, waitS: null, ended: false })
  const [rescueTo, setRescueTo] = useState(-1) // a tempo: ultima riga da mostrare intera
  const cues = useMemo(() => cueLines(song.lyrics), [song.lyrics])
  const tail = useMemo(() => chordTail(song.lyrics), [song.lyrics])
  const parsed = useMemo(() => parse(song.lyrics), [song.lyrics])
  const cueView = memory.view === 'cue' && cues.length > 0
  const cueAuto = cueView && !!sync && memory.advance === 'auto'
  const cueManual = cueView && !cueAuto
  const studying = memory.view === 'study' && memory.level > 0

  const mode = cueAuto ? 'timed' : cueManual || !sync ? 'speed' : modePref
  const [factor, setFactor] = useState(() => {
    const f = Number(readRaw(factorKey))
    return Number.isFinite(f) && f > 0 ? clampFactor(f) : 1
  })
  const [playing, setPlaying] = useState(false)
  const [uiVisible, setUiVisible] = useState(true)
  const [activeLi, setActiveLi] = useState(-1)
  const [flash, setFlash] = useState(null)
  const [panel, setPanel] = useState(null) // null | 'memory' | 'keys' | 'gestures'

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
  const cueChords = withChords && (cuePref.chords ?? showChords)

  // Gesti con la testa: stessi comandi di ←/→ (Tempi: ±1 s; Velocità: più lento/veloce)
  const gestureRef = useRef(null)
  const gestures = useHeadGestures((dir, info) => gestureRef.current?.(dir, info))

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
    if (!el) return
    topsRef.current = cues.map(({ li }) => {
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
    if (cueAuto) updateCue(ms)
  }

  /** Suggerimento dell'istante ms; ridisegna solo quando cambia qualcosa di visibile. */
  function updateCue(ms) {
    const f = clockRef.current.factor
    const c = cueAt(ms, sync.times, cuePref.lead * f) // l'anticipo è in secondi reali
    const next = {
      index: c.index,
      singing: c.singing,
      waitS: c.waitMs === null ? null : Math.ceil(c.waitMs / f / 1000),
      ended: ms >= sync.times[sync.times.length - 1] + END_PAD_MS,
    }
    setAutoCue((o) => (Object.keys(next).every((k) => o[k] === next[k]) ? o : next))
  }

  useEffect(() => {
    if (cueAuto) updateCue(clockRef.current.time())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cueAuto, cuePref.lead, factor, sync])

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
            if (cueAuto) updateCue(clock.time())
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
  }, [playing, mode, cueAuto, cuePref.lead])

  // I comandi spariscono mentre scorre; nel suggeritore a mano sempre, tranne con un pannello aperto
  const autoHide = playing || (cueManual && !panel)
  function armHide() {
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setUiVisible(false), HIDE_AFTER_MS)
  }
  useEffect(() => {
    clearTimeout(hideTimer.current)
    if (autoHide) armHide()
    else setUiVisible(true)
    return () => clearTimeout(hideTimer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHide])

  useEffect(() => () => clearTimeout(flashTimer.current), [])

  function touchUi() {
    setUiVisible(true)
    if (autoHide) armHide()
  }

  function showFlash(text, ms = 800) {
    clearTimeout(flashTimer.current)
    setFlash({ text, key: Date.now() })
    flashTimer.current = setTimeout(() => setFlash(null), ms)
  }

  // All'apertura si dice se il testo non è quello intero
  useEffect(() => {
    if (cueView) showFlash('Suggeritore', 2500)
    else if (studying) showFlash(`Studio · livello ${memory.level}`, 2500)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
    setSeed(newSeed())
    setRevealed(new Set())
    setRescueTo(-1)
    setManualCue({ index: 0, rescue: false })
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
    setRescueTo(-1)
    seekTo(Math.max(0, sync.times[0] - LEAD_IN_MS))
    showFlash('Attacco')
    touchUi()
  }

  function changeFactor(delta, quiet = false) {
    const next = clampFactor(factor + delta)
    clockRef.current.setFactor(next)
    setFactor(next)
    store(factorKey, next)
    showFlash(`Tempo ${Math.round(next * 100)}%`)
    if (!quiet) touchUi()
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

  // ── Memoria ───────────────────────────────────────────────────────────────

  /** Indice della riga cantata a cui si è arrivati (−1 = prima della prima). */
  function currentLine() {
    if (cueManual) return Math.min(manualCue.index, cues.length - 1)
    if (mode === 'timed') {
      if (movedByHand()) seekFromScroll()
      return lineAt(clockRef.current.time(), sync.times)
    }
    measure()
    const y = (scrollRef.current?.scrollTop || 0) + readLine()
    let i = -1
    topsRef.current.forEach((top, k) => {
      if (top <= y + 1) i = k
    })
    return i
  }

  /** Porta testo e orologio sulla riga i; dalla prima si riparte dall'inizio, introduzione compresa. */
  function goToLine(i) {
    const el = scrollRef.current
    if (!el) return
    measure()
    if (sync) clockRef.current.seek(i <= 0 ? 0 : sync.times[i])
    el.scrollTop = i <= 0 ? 0 : topsRef.current[i] - readLine()
    posRef.current = el.scrollTop
    writtenRef.current = el.scrollTop
  }

  function changeMemory(patch) {
    const next = { ...memory, ...patch }
    store(memoryKey, JSON.stringify(next))
    if (patch.level !== undefined) setRevealed(new Set())
    const nextAuto = next.view === 'cue' && !!sync && next.advance === 'auto'
    const nextManual = next.view === 'cue' && !nextAuto && cues.length > 0
    const nextTimed = nextAuto || (!nextManual && !!sync && modePref === 'timed')
    // Se cambia chi guida l'avanzamento ci si ferma e si riparte dalla stessa riga
    if (nextManual !== cueManual || nextTimed !== (mode === 'timed')) {
      const i = currentLine()
      clockRef.current.pause()
      setPlaying(false)
      goToLine(i)
      setManualCue({ index: Math.max(0, i), rescue: false })
    }
    if (nextAuto !== cueAuto) setRescueTo(-1)
    setMemory(next)
  }

  function changeCuePref(patch) {
    const next = { ...cuePref, ...patch }
    setCuePref(next)
    store(CUE_KEY, JSON.stringify(next))
  }

  const cueIndex = cueAuto ? autoCue.index : manualCue.index
  const cueEnded = cueAuto ? autoCue.ended : manualCue.index >= cues.length
  const rescueActive = cueAuto ? rescueTo >= Math.max(0, autoCue.index) : manualCue.rescue

  const moveCue = (type, i) => setManualCue((s) => cueReducer(s, { type, i }, cues.length))

  function toggleRescue() {
    if (cueManual) moveCue('toggleRescue')
    else setRescueTo(rescueActive ? -1 : Math.max(0, autoCue.index))
  }

  /** Comandi del suggeritore da tocco, tasti e gesti: la barra dei comandi non si riapre. */
  function cueCommand(action) {
    if (action === 'main') {
      if (cueManual) moveCue('next')
      else {
        if (cueEnded) setRescueTo(-1)
        toggle()
      }
    } else if (action === 'fwd') {
      if (cueManual) moveCue('next')
      else nudge(NUDGE_MS, true)
    } else if (action === 'back') {
      if (cueManual) moveCue('back')
      else if (rescueActive) nudge(-NUDGE_MS, true)
      else toggleRescue()
    } else if (action === 'faster') changeFactor(FACTOR.step, true)
    else if (action === 'slower') changeFactor(-FACTOR.step, true)
  }

  // Studio: null = riga intera (scoperta col tocco o, a tempo, già cantata)
  function maskFor(li, line) {
    if (revealed.has(li) || (mode === 'timed' && li < activeLi)) return null
    return maskLine(line, memory.level, seed, li)
  }

  function revealLine(li) {
    setRevealed((s) => {
      const next = new Set(s)
      if (!next.delete(li)) next.add(li)
      return next
    })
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
    if (cueView) {
      const [k, range] = cueChords ? ['chordFont', CUE_CHORD_FONT] : ['font', CUE_FONT]
      changeCuePref({ [k]: clamp(cuePref[k] + Math.sign(delta) * range.step, range) })
      touchUi()
      return
    }
    keepPlace()
    setFontSize((f) => {
      const next = clamp(f + delta, FONT)
      store('band_tp_font', next)
      return next
    })
    touchUi()
  }

  function toggleChords() {
    if (cueView) {
      changeCuePref({ chords: !cueChords })
      touchUi()
      return
    }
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
      const action = cueView ? cueKeyMap(cueAuto, e.key) : keyMap(mode, e.key)
      if (!action) return
      e.preventDefault()
      if (cueView && !['fontUp', 'fontDown', 'close'].includes(action)) {
        if (!e.repeat) cueCommand(action) // tasto tenuto premuto = un solo comando
        return
      }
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

  gestureRef.current = (dir, info) => {
    if (cueView) {
      if (!info?.repeat) cueCommand(dir)
      return
    }
    const sign = dir === 'fwd' ? 1 : -1
    if (mode === 'timed') nudge(sign * NUDGE_MS, true)
    else {
      changeSpeed(sign * SPEED.step, true)
      showFlash(`${clamp(speed + sign * SPEED.step, SPEED)} righe/min`)
    }
  }

  const btn = 'flex items-center justify-center w-11 h-11 rounded-xl bg-gray-800 active:bg-gray-700 text-gray-100'
  const timed = mode === 'timed'
  const shownFont = !cueView ? fontSize : cueChords ? cuePref.chordFont : cuePref.font
  const chordsOn = cueView ? cueChords : showChords
  const togglePanel = (name) => setPanel((p) => (p === name ? null : name))
  const panelLink = (name) =>
    `flex items-center gap-1 text-[11px] underline-offset-2 hover:underline ${panel === name ? 'text-gray-100' : 'text-gray-400'}`
  const hint = cueView
    ? cueAuto
      ? 'Tocca la riga per vederla intera · altrove per avviare o fermare'
      : 'Tocca la riga per vederla intera · altrove per andare avanti'
    : studying
      ? 'Tocca una riga per scoprirla · fuori dal testo per avviare o fermare'
      : timed
        ? 'Tocca una riga per riallinearti · fuori dal testo per fermare'
        : 'Tocca il testo per avviare o fermare'

  return (
    <div ref={rootRef} className="fixed inset-0 z-50 bg-gray-950 text-gray-100 select-none" data-testid="teleprompter" data-mode={mode} data-view={cueView ? 'cue' : memory.view}>
      <div
        ref={scrollRef}
        onClick={toggle}
        onTouchStart={() => { touchingRef.current = true }}
        onTouchEnd={() => { touchingRef.current = false }}
        onTouchCancel={() => { touchingRef.current = false }}
        className="absolute inset-0 overflow-y-auto overscroll-contain"
        style={cueView ? { visibility: 'hidden' } : undefined}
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
            onLineClick={studying ? revealLine : timed ? onLineClick : undefined}
            maskFor={studying ? maskFor : undefined}
            className="px-5 mx-auto max-w-4xl font-sans"
          />
          <div style={{ height: '65vh' }} />
        </div>
      </div>

      {cueView && (
        <CuePrompter
          title={song.title}
          lines={parsed}
          cues={cues}
          blocks={cueBlocks({
            auto: cueAuto,
            index: cueIndex,
            singing: autoCue.singing,
            rescue: cueAuto ? rescueTo : manualCue.rescue ? manualCue.index : -1,
            ended: cueEnded,
            chords: cueChords,
            count: cues.length,
          })}
          tail={tail}
          auto={cueAuto}
          index={cueIndex}
          words={cuePref.words}
          chords={cueChords}
          intro={cueAuto ? autoCue.singing < 0 : manualCue.index === 0}
          ended={cueEnded}
          waitS={cueAuto ? autoCue.waitS : null}
          rescue={rescueActive}
          fontSize={shownFont}
          onRescue={toggleRescue}
          onMain={() => cueCommand('main')}
          onShowControls={() => (uiVisible && autoHide ? setUiVisible(false) : touchUi())}
        />
      )}

      {/* Linea di lettura e riscontro dei comandi */}
      {timed && !cueView && (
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
          // Nel suggeritore l'etichetta sta in alto, per non coprire la riga
          style={{ top: cueView ? 'calc(max(0.75rem, env(safe-area-inset-top)) + 0.5rem)' : `calc(${READ_LINE * 100}% - 3rem)` }}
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
        <p className="text-center text-[11px] text-gray-500 mb-1">{hint}</p>
        <div className="flex items-center justify-center gap-4 mb-2">
          <button
            className={`${panelLink('memory')} py-1 ${memory.view !== 'text' ? '!text-brand-300' : ''}`}
            onClick={() => togglePanel('memory')}
            aria-expanded={panel === 'memory'}
            data-testid="memory-open"
          >
            <Brain className="w-3.5 h-3.5" /> Memoria
            {cueView ? ' · Suggeritore' : memory.view === 'study' ? ` · Studio ${memory.level}` : ''}
          </button>
          <button className={`${panelLink('keys')} py-1`} onClick={() => togglePanel('keys')} aria-expanded={panel === 'keys'}>
            <Keyboard className="w-3.5 h-3.5" /> Comandi
          </button>
          <button
            className={`${panelLink('gestures')} py-1 ${gestures.pref.on ? '!text-green-400' : ''}`}
            onClick={() => togglePanel('gestures')}
            aria-expanded={panel === 'gestures'}
            data-testid="gesture-open"
          >
            <ScanFace className="w-3.5 h-3.5" /> Gesti
          </button>
        </div>
        {panel === 'memory' && (
          <MemoryPanel
            memory={memory}
            cuePref={cuePref}
            auto={cueAuto}
            canAuto={!!sync}
            onMemory={changeMemory}
            onCuePref={changeCuePref}
          />
        )}
        {panel === 'gestures' && (
          <GesturePanel
            g={gestures}
            right={cueManual ? 'riga seguente' : timed ? 'avanti di 1 s' : 'più veloce'}
            left={
              cueView
                ? `mostra la riga intera, e se lo è già ${cueManual ? 'riga precedente' : 'indietro di 1 s'}`
                : timed
                  ? 'indietro di 1 s'
                  : 'più lento'
            }
            repeats={!cueView}
          />
        )}
        {panel === 'keys' && (
          <div className="mx-auto max-w-xl mb-3 rounded-xl bg-gray-900 border border-gray-800 p-3 text-xs text-gray-300 space-y-1" data-testid="tp-keys">
            <p className="font-semibold text-gray-200">Tastiera e pedale</p>
            <p>Spazio / Invio: {cueManual ? 'riga seguente' : 'avvia o ferma'}</p>
            {cueView ? (
              <>
                <p>→ / PagGiù: {cueManual ? 'riga seguente' : 'avanti 1 s'}</p>
                <p>← / PagSu: mostra la riga intera; di nuovo: {cueManual ? 'riga precedente' : 'indietro 1 s'}</p>
                {cueAuto && <p>↑ / ↓: tempo della band più veloce / più lento</p>}
              </>
            ) : timed ? (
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
          {cueManual ? (
            <div className="flex items-center gap-2">
              <button
                className={btn}
                onClick={() => { moveCue('goto', manualCue.index - 1); touchUi() }}
                aria-label="Riga precedente"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <button
                className={`${btn} ${rescueActive ? '!bg-brand-600 !text-on-accent' : ''}`}
                onClick={() => { toggleRescue(); touchUi() }}
                aria-label="Mostra la riga intera"
                aria-pressed={rescueActive}
              >
                <Eye className="w-5 h-5" />
              </button>
            </div>
          ) : timed ? (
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
              <p className="text-base font-semibold tabular-nums">{shownFont}</p>
              <p className="text-[10px] text-gray-500">px</p>
            </div>
            <button className={`${btn} text-lg font-semibold`} onClick={() => changeFont(FONT.step)} aria-label="Caratteri più grandi">
              A+
            </button>
          </div>

          {sync && !cueView && (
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
                className={`${btn} ${chordsOn ? '!bg-amber-500/20 !text-amber-400' : 'text-gray-500'}`}
                onClick={toggleChords}
                aria-label={chordsOn ? 'Nascondi accordi' : 'Mostra accordi'}
                aria-pressed={chordsOn}
              >
                <Guitar className="w-5 h-5" />
              </button>
            )}
            <button
              className="flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-brand-600 active:bg-brand-700 text-on-accent font-semibold text-sm"
              onClick={() => { cueView ? cueCommand('main') : toggle(); touchUi() }}
              data-testid="tp-play"
            >
              {cueManual ? <ArrowRight className="w-5 h-5" /> : playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
              {cueManual ? 'Avanti' : playing ? 'Pausa' : 'Avvia'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
