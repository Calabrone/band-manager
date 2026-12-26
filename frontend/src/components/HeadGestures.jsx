import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ScanFace } from 'lucide-react'
import { SENSITIVITY, createGestureDetector } from '../lib/headGesture'

const PREF_KEY = 'band_tp_gestures'
// Fotogramma non specchiato: inclinare la testa verso la propria destra dà un roll negativo
const HEAD_SIGN = -1
const ERRORS = {
  unsupported: 'Questo browser non dà accesso alla fotocamera.',
  denied: 'Permesso della fotocamera negato: concedilo nelle impostazioni del browser.',
  'no-camera': 'Nessuna fotocamera frontale disponibile.',
  'model-error': 'Il riconoscimento non si è avviato su questo dispositivo.',
}

function readPref() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}')
    return { on: p.on === true, sensitivity: SENSITIVITY[p.sensitivity] ? p.sensitivity : 'media' }
  } catch {
    return { on: false, sensitivity: 'media' }
  }
}

function writePref(p) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(p))
  } catch {
    // archivio non disponibile
  }
}

/**
 * Gesti con la testa: inclinazione a destra = 'fwd', a sinistra = 'back'. L'elaborazione resta nel browser.
 * status: off | starting | on | unsupported | denied | no-camera | model-error
 */
export function useHeadGestures(onCommand) {
  const [pref, setPref] = useState(readPref)
  const [status, setStatus] = useState('off')
  const [view, setView] = useState({ phase: 'off', dir: null, progress: 0 })
  const [fired, setFired] = useState(null) // { dir, key } per il lampo dell'indicatore
  const [count, setCount] = useState(0) // comandi eseguiti (riscontro e test)
  const trackerRef = useRef(null)
  const detRef = useRef(null)
  const cmdRef = useRef(onCommand)
  const viewRef = useRef(view)
  cmdRef.current = onCommand

  const stop = useCallback(() => {
    trackerRef.current?.stop()
    trackerRef.current = null
  }, [])

  const start = useCallback(async () => {
    if (trackerRef.current) return
    setStatus('starting')
    const det = createGestureDetector({ thresholdDeg: SENSITIVITY[readPref().sensitivity], sign: HEAD_SIGN })
    detRef.current = det
    try {
      const { startHeadTracker } = await import('../lib/headTracker')
      const tracker = await startHeadTracker({
        onRoll(roll, now) {
          const r = det.update(roll, now)
          if (r.command) {
            cmdRef.current?.(r.command, { repeat: r.repeat === true })
            setFired({ dir: r.command, key: now })
            setCount((c) => c + 1)
          }
          // Ridisegno solo quando cambia qualcosa di visibile (la barra di carica a scatti del 10%)
          const v = { phase: r.phase, dir: r.dir, progress: Math.round(r.progress * 10) / 10 }
          const o = viewRef.current
          if (v.phase !== o.phase || v.dir !== o.dir || v.progress !== o.progress) {
            viewRef.current = v
            setView(v)
          }
        },
      })
      if (detRef.current !== det) {
        tracker.stop() // spento mentre partiva
        return
      }
      trackerRef.current = tracker
      setStatus('on')
    } catch (err) {
      setStatus(err?.code && ERRORS[err.code] ? err.code : 'model-error')
    }
  }, [])

  // Acceso/spento e app in secondo piano: la fotocamera resta accesa solo con il teleprompter visibile
  useEffect(() => {
    if (!pref.on) {
      detRef.current = null
      stop()
      setStatus('off')
      return undefined
    }
    if (document.visibilityState === 'visible') start()
    const onVis = () => {
      if (document.visibilityState === 'visible') start()
      else {
        detRef.current = null
        stop()
        setStatus('starting')
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      detRef.current = null
      stop()
    }
  }, [pref.on, start, stop])

  useEffect(() => {
    if (!fired) return undefined
    const t = setTimeout(() => setFired(null), 700)
    return () => clearTimeout(t)
  }, [fired])

  function update(next) {
    const p = { ...pref, ...next }
    setPref(p)
    writePref(p)
    if (next.sensitivity) detRef.current?.setThreshold(SENSITIVITY[next.sensitivity])
  }

  return {
    pref,
    status,
    view,
    fired,
    count,
    video: () => trackerRef.current?.video ?? null,
    toggle: () => update({ on: !pref.on }),
    setSensitivity: (s) => update({ sensitivity: s }),
    recalibrate: () => detRef.current?.recalibrate(),
  }
}

/** Indicatore in alto a destra, visibile anche quando la barra dei comandi è nascosta. */
export function GestureIndicator({ g }) {
  if (!g.pref.on) return null
  const { phase, dir, progress } = g.view
  const found = g.status === 'on' && phase !== 'noface'
  const color = g.status !== 'on' ? 'bg-gray-500' : found ? 'bg-green-400' : 'bg-amber-400'
  const label =
    g.status === 'starting' ? 'Avvio…' : g.status !== 'on' ? 'Errore' : phase === 'calibrating' ? 'Calibro…' : found ? '' : 'Faccia?'
  return (
    <div
      className="pointer-events-none absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-gray-900/85 border border-gray-800"
      data-testid="gesture-indicator"
      data-phase={g.status === 'on' ? phase : g.status}
      data-count={g.count}
    >
      <span className={`w-2.5 h-2.5 rounded-full ${color}`} />
      {label && <span className="text-[11px] text-gray-300">{label}</span>}
      {found && phase !== 'calibrating' && (
        <span className="relative w-14 h-1.5 rounded-full bg-gray-700 overflow-hidden" aria-hidden>
          <span
            className="absolute top-0 bottom-0 bg-brand-400"
            style={{
              width: `${(phase === 'charging' ? progress : 0) * 50}%`,
              left: dir === 'fwd' ? '50%' : undefined,
              right: dir === 'back' ? '50%' : undefined,
            }}
          />
          <span className="absolute left-1/2 top-0 bottom-0 w-px bg-gray-500" />
        </span>
      )}
      {g.fired && (
        <span className="text-brand-300" data-testid="gesture-fired" data-dir={g.fired.dir}>
          {g.fired.dir === 'fwd' ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
        </span>
      )}
    </div>
  )
}

/** Pannello delle impostazioni dei gesti (dentro la barra dei comandi del teleprompter). */
export function GesturePanel({ g, right, left, repeats = true }) {
  const [preview, setPreview] = useState(false)
  const boxRef = useRef(null)

  useEffect(() => {
    const box = boxRef.current
    const video = g.video()
    if (!preview || !box || !video) return undefined
    video.className = 'w-24 h-[72px] rounded-lg object-cover -scale-x-100'
    box.appendChild(video)
    return () => {
      if (video.parentNode === box) box.removeChild(video)
    }
  }, [preview, g, g.status])

  const err = ERRORS[g.status]
  const chip = (active) =>
    `px-3 py-1.5 rounded-lg text-xs font-medium ${active ? 'bg-brand-600 text-on-accent' : 'bg-gray-800 text-gray-300'}`

  return (
    <div className="mx-auto max-w-xl mb-3 rounded-xl bg-gray-900 border border-gray-800 p-3 text-xs text-gray-300 space-y-2" data-testid="gesture-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-gray-200 flex items-center gap-1.5">
          <ScanFace className="w-4 h-4" /> Gesti con la testa
        </p>
        <button onClick={g.toggle} className={chip(g.pref.on)} aria-pressed={g.pref.on} data-testid="gesture-toggle">
          {g.pref.on ? 'Attivi' : 'Spenti'}
        </button>
      </div>
      <p className="text-gray-400">
        Inclina la testa verso destra e tienila un attimo: {right}; verso sinistra: {left}.{' '}
        {repeats ? 'Tenendola inclinata il comando si ripete.' : 'Ogni inclinazione vale un solo comando.'} La fotocamera resta sul
        dispositivo: nulla viene registrato o inviato.
      </p>
      {err && <p className="text-amber-300">{err}</p>}
      {g.pref.on && (
        <>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-gray-400 mr-1">Sensibilità</span>
            {Object.keys(SENSITIVITY).map((s) => (
              <button key={s} className={chip(g.pref.sensitivity === s)} onClick={() => g.setSensitivity(s)} data-sensitivity={s}>
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button className={chip(false)} onClick={g.recalibrate} data-testid="gesture-recalibrate">
              Ricalibra (testa dritta)
            </button>
            <button className={chip(preview)} onClick={() => setPreview((v) => !v)}>
              {preview ? 'Nascondi fotocamera' : 'Mostra fotocamera'}
            </button>
            <div ref={boxRef} />
          </div>
        </>
      )}
    </div>
  )
}
