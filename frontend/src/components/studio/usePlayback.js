import { useEffect, useMemo, useRef, useState } from 'react'
import client from '../../api/client'
import { createBufferEngine, createMediaEngine, engineKindFor, getAudioContext, loadBuffer } from '../../lib/engines'
import { computePeaks } from '../../lib/peaks'
import { chainSegments, chainTimeFor, levelParams } from '../../lib/sync'

const NO_LOOP = { a: 0, b: 0, active: false }
const DRIFT_MS = 40
const CHECK_EVERY_MS = 250
// Per un audio si prova prima lo streaming con <audio> (pronto in un attimo); se i metadati non arrivano entro questo tempo
// si aspetta il download completo, come prima.
const STREAM_WAIT_MS = 8000
// Fin dove si cerca l'ingresso di un livello che non è ancora partito
const ENTRY_HORIZON_MS = 30 * 60 * 1000
// Lo streaming parte da solo con i metadati; il download completo comincia appena arrivano (o dopo questo tempo),
// così le due richieste non si contendono la banda proprio all'inizio.
const BUFFER_START_MS = 1500
const UNPLAYABLE = 'Questo dispositivo non riesce a riprodurre il formato: scarica il file per ascoltarlo.'

/**
 * Motori di riproduzione di un contenuto della Sala prove e di tutta la catena delle sue basi (sovraincisioni).
 *  • Video: <video> (elemento passato in `videoRef`). Audio: Web Audio (decodificato) o <audio> se enorme/non decodificabile.
 *  • Con delle basi: un motore Web Audio per livello (take.chain: base, base della base…), allineato col modello di
 *    lib/sync.js composto livello per livello (chainTimeFor), ricontrollato ogni 250 ms e a ogni giro di un loop.
 * Ritorna lo stato e un oggetto `api` stabile (play, pause, seek, setLoop, setOffset, setVolume, getVolumes, getPosition…).
 */
export default function usePlayback(take, videoRef) {
  const [status, setStatus] = useState('loading') // loading | ready | error
  const [error, setError] = useState('')
  const [baseError, setBaseError] = useState('')
  const [duration, setDuration] = useState(take.duration_ms || 0)
  const [playing, setPlaying] = useState(false)
  const [localPeaks, setLocalPeaks] = useState(null)

  const main = useRef(null)
  const levels = useRef([]) // motori dei livelli 1…n (indice k-1), null se un livello non si può riprodurre
  const playingRef = useRef(false)
  const takeRef = useRef(take)
  const volumeRef = useRef(1)
  const levelVolumes = useRef([]) // volumi dei livelli 1…n (indice k-1)
  takeRef.current = take
  const offsetRef = useRef(take.offset_ms || 0)
  const loopRef = useRef(NO_LOOP)
  // L'URL firmato cambia a ogni richiesta (nuova scadenza): il contenuto si riconosce dal percorso, senza query
  const fileKey = take.file_url.split('?')[0]
  const chain = chainOf(take)
  const chainKey = chain.map((c) => c.file_url.split('?')[0]).join('|')

  // ── Caricamento ──
  useEffect(() => {
    let cancelled = false
    const ctrl = new AbortController()
    const cleanups = []
    const t = takeRef.current
    offsetRef.current = t.offset_ms || 0
    setStatus('loading')
    setError('')
    setBaseError('')
    setDuration(t.duration_ms || 0)
    setPlaying(false)
    playingRef.current = false
    setLocalPeaks(null)
    let setMainReady
    const mainReady = new Promise((r) => { setMainReady = r })

    function releaseElement(el) {
      el.pause()
      el.removeAttribute('src')
      el.load()
    }

    /** Collega gli eventi del motore principale allo stato del player. */
    function wireMain(m) {
      m.on('play', () => {
        playingRef.current = true
        setPlaying(true)
      })
      m.on('pause', () => {
        playingRef.current = false
        setPlaying(false)
        levels.current.forEach((e) => e?.pause())
      })
      m.on('ended', () => levels.current.forEach((e) => e?.pause()))
    }

    /** Forma d'onda e durata dal buffer decodificato; la forma d'onda mancante sul server si salva una volta sola. */
    function applyDecoded(buffer) {
      setDuration(Math.round(buffer.duration * 1000))
      if (!t.peaks) {
        const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
        const peaks = computePeaks(channels, buffer.sampleRate)
        setLocalPeaks(peaks)
        if (Number.isInteger(t.id) && peaks.length) {
          client.put(`/studio/takes/${t.id}/analysis`, { peaks, duration_ms: Math.round(buffer.duration * 1000) }).catch(() => {})
        }
      }
    }

    /** <audio> in streaming: risolve con l'elemento appena ci sono i metadati, con null se non arrivano o c'è un errore. */
    function openStreaming() {
      return new Promise((resolve) => {
        const el = new Audio()
        el.preload = 'metadata'
        let done = false
        let timer = null
        const finish = (ok) => {
          if (done) return
          done = true
          clearTimeout(timer)
          el.removeEventListener('loadedmetadata', onOk)
          el.removeEventListener('error', onBad)
          ctrl.signal.removeEventListener('abort', onBad)
          if (ok) resolve(el)
          else {
            releaseElement(el)
            resolve(null)
          }
        }
        const onOk = () => finish(true)
        const onBad = () => finish(false)
        el.addEventListener('loadedmetadata', onOk)
        el.addEventListener('error', onBad)
        ctrl.signal.addEventListener('abort', onBad)
        timer = setTimeout(onBad, STREAM_WAIT_MS)
        el.src = t.file_url
      })
    }

    /** Quando il file è decodificato passa dallo streaming al motore Web Audio (loop senza stacchi), senza interrompere l'ascolto. */
    function upgradeWhenReady(oldEngine, el, buffer) {
      const swap = () => {
        if (cancelled || main.current !== oldEngine) return
        const pos = oldEngine.position()
        const engine = createBufferEngine({ ctx: getAudioContext(), buffer })
        engine.setLoop(loopRef.current)
        engine.setVolume(volumeRef.current)
        engine.seek(pos)
        wireMain(engine)
        main.current = engine
        oldEngine.destroy()
        releaseElement(el)
        applyDecoded(buffer)
      }
      mainReady.then(() => {
        if (cancelled) return
        // se sta suonando si aspetta la prossima pausa: il cambio di motore non deve mai tagliare l'audio
        if (oldEngine.isPlaying()) {
          const off = oldEngine.on('pause', () => {
            off()
            swap()
          })
        } else swap()
      })
    }

    function watchElement(el) {
      const onMeta = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) setDuration(Math.round(el.duration * 1000))
      }
      const onErr = () => {
        if (cancelled) return
        setError(UNPLAYABLE)
        setStatus('error')
      }
      el.addEventListener('loadedmetadata', onMeta)
      el.addEventListener('durationchange', onMeta)
      el.addEventListener('error', onErr)
      cleanups.push(() => {
        el.removeEventListener('loadedmetadata', onMeta)
        el.removeEventListener('durationchange', onMeta)
        el.removeEventListener('error', onErr)
      })
      if (el.readyState >= 1) onMeta()
    }

    async function loadMain() {
      if (t.kind === 'video') {
        const el = videoRef.current
        if (!el) throw new Error('Elemento video non disponibile')
        watchElement(el)
        return createMediaEngine(el)
      }
      if (engineKindFor(t) === 'buffer') {
        const ctx = getAudioContext()
        // Prima lo streaming (metadati), poi download+decodifica: vince chi è pronto prima (di solito lo streaming)
        let startBuffer
        const bufferGo = new Promise((r) => { startBuffer = r })
        const bufferP = bufferGo
          .then(() => loadBuffer(ctx, t.file_url, { signal: ctrl.signal }))
          .catch((err) => (err?.name === 'AbortError' ? 'aborted' : null))
        const streamP = openStreaming()
        streamP.then(startBuffer)
        setTimeout(startBuffer, BUFFER_START_MS)
        const first = await Promise.race([bufferP.then((buffer) => ({ buffer })), streamP.then((streamEl) => ({ streamEl }))])
        if (cancelled) return null
        if (first.buffer === 'aborted') return null
        if (first.buffer) {
          streamP.then((streamEl) => streamEl && releaseElement(streamEl))
          applyDecoded(first.buffer)
          return createBufferEngine({ ctx, buffer: first.buffer })
        }
        const streamEl = first.streamEl ?? (await streamP)
        if (cancelled) return null
        if (streamEl) {
          watchElement(streamEl)
          cleanups.push(() => releaseElement(streamEl))
          const engine = createMediaEngine(streamEl)
          bufferP.then((buffer) => {
            if (buffer && buffer !== 'aborted' && !cancelled) upgradeWhenReady(engine, streamEl, buffer)
          })
          return engine
        }
        // niente streaming: si aspetta il download completo
        const buffer = await bufferP
        if (cancelled || buffer === 'aborted') return null
        if (buffer) {
          applyDecoded(buffer)
          return createBufferEngine({ ctx, buffer })
        }
        // formato non decodificabile: si prova con l'elemento <audio>
      }
      const el = new Audio()
      el.preload = 'auto'
      watchElement(el)
      el.src = t.file_url
      cleanups.push(() => {
        el.pause()
        el.removeAttribute('src')
        el.load()
      })
      return createMediaEngine(el)
    }

    /** Un motore per livello della catena; il loop di un livello è quello del contenuto che lo usa come base. */
    async function loadLevels() {
      const list = chainOf(t)
      const failed = []
      const engines = await Promise.all(list.map(async (lvl, i) => {
        try {
          const ctx = getAudioContext()
          const buffer = await loadBuffer(ctx, lvl.file_url, { signal: ctrl.signal })
          const engine = createBufferEngine({ ctx, buffer })
          const owner = i === 0 ? t : list[i - 1]
          const a = owner.base_loop_start_ms
          const b = owner.base_loop_end_ms
          engine.setLoop(Number.isInteger(a) && Number.isInteger(b) && b > a ? { a, b, active: true } : NO_LOOP)
          engine.setVolume(levelVolumes.current[i] ?? 1)
          return engine
        } catch (err) {
          if (err?.name !== 'AbortError') failed.push(lvl.title)
          return null
        }
      }))
      if (!cancelled && failed.length) {
        setBaseError(list.length === 1
          ? 'La base non si può riprodurre su questo dispositivo: si sente solo questo contenuto.'
          : `Non si può riprodurre su questo dispositivo: ${failed.map((x) => `«${x}»`).join(', ')}. Si sente il resto.`)
      }
      return engines
    }

    ;(async () => {
      try {
        const [m, ls] = await Promise.all([loadMain(), loadLevels()])
        if (cancelled || !m) {
          m?.destroy()
          ls.forEach((e) => e?.destroy())
          return
        }
        main.current = m
        levels.current = ls
        wireMain(m)
        m.setLoop(loopRef.current)
        setStatus('ready')
        setMainReady()
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || UNPLAYABLE)
          setStatus('error')
        }
      }
    })()

    return () => {
      cancelled = true
      ctrl.abort()
      main.current?.destroy()
      levels.current.forEach((e) => e?.destroy())
      main.current = null
      levels.current = []
      cleanups.forEach((fn) => fn())
    }
    // il contenuto cambia solo con un nuovo id o un nuovo file; videoRef è stabile
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take.id, fileKey, chainKey])

  // ── Allineamento dei livelli ──
  const api = useMemo(() => {
    /** Parametri di ogni livello verso il successivo: il contenuto aperto usa l'allineamento attuale del player. */
    const paramsList = () => {
      const t = takeRef.current
      const list = chainOf(t)
      return [levelParams(t, offsetRef.current), ...list.slice(0, -1).map((c) => levelParams(c))].slice(0, list.length)
    }
    const loopLenOf = (p) => {
      const a = p.base_loop_start_ms
      const b = p.base_loop_end_ms
      return Number.isInteger(a) && Number.isInteger(b) && b > a ? b - a : 0
    }

    /** Riallinea il livello k alla posizione del contenuto: lo riposiziona e, se serve, lo fa partire (anche in ritardo). */
    function syncLevel(k, shouldPlay, delaySec = 0, pl = paramsList()) {
      const e = levels.current[k - 1]
      const m = main.current
      if (!e || !m) return
      const mainPos = m.position()
      e.pause()
      const at = chainTimeFor(mainPos, pl, k)
      if (at === null) {
        // non è ancora partito: si cerca il suo ingresso e lo si programma
        const entry = chainSegments(mainPos, mainPos + ENTRY_HORIZON_MS, pl.slice(0, k))[k][0]
        if (!entry) return
        e.seek(entry.from)
        if (shouldPlay) e.play(delaySec + (entry.at - mainPos) / 1000)
      } else {
        e.seek(at)
        const ended = at >= e.duration() - 20 && !loopLenOf(pl[k - 1])
        if (shouldPlay && !ended) e.play(delaySec)
      }
    }

    /** Riallinea tutti i livelli da `from` in su. */
    function syncAll(shouldPlay, delaySec = 0, from = 1) {
      const pl = paramsList()
      for (let k = from; k <= levels.current.length; k++) syncLevel(k, shouldPlay, delaySec, pl)
    }

    /** Se un livello si è staccato di più di 40 ms dal punto atteso, lo riallinea. */
    function checkDrift(mainPos) {
      const pl = paramsList()
      levels.current.forEach((e, i) => {
        if (!e) return
        const k = i + 1
        const expected = chainTimeFor(mainPos, pl, k)
        if (expected === null) return
        const loopLen = loopLenOf(pl[k - 1])
        if (!e.isPlaying()) {
          if (expected < e.duration() - 20 || loopLen > 0) syncLevel(k, true, 0, pl)
          return
        }
        let diff = Math.abs(e.position() - expected)
        if (loopLen > 0) {
          diff %= loopLen
          diff = Math.min(diff, loopLen - diff)
        }
        if (diff > DRIFT_MS) syncLevel(k, true, 0, pl)
      })
    }

    return {
      async play(delaySec = 0) {
        const m = main.current
        if (!m) return
        syncAll(true, delaySec)
        try {
          await m.play(delaySec)
        } catch (err) {
          levels.current.forEach((e) => e?.pause())
          throw err
        }
      },
      pause() {
        main.current?.pause()
        levels.current.forEach((e) => e?.pause())
      },
      seek(ms) {
        main.current?.seek(ms)
        syncAll(playingRef.current)
      },
      setLoop(l) {
        loopRef.current = l
        main.current?.setLoop(l)
      },
      setOffset(ms) {
        offsetRef.current = ms
        syncAll(playingRef.current)
      },
      /** which = 'main', oppure il livello 1…n ('base' = livello 1). */
      setVolume(which, v) {
        const k = which === 'base' ? 1 : which
        if (Number.isInteger(k) && k >= 1) {
          levelVolumes.current[k - 1] = v
          levels.current[k - 1]?.setVolume(v)
        } else {
          volumeRef.current = v
          main.current?.setVolume(v)
        }
      },
      /** Volumi di tutti i livelli: [contenuto aperto, base, base della base, …]. */
      getVolumes: () => [volumeRef.current, ...chainOf(takeRef.current).map((_, i) => levelVolumes.current[i] ?? 1)],
      getOffset: () => offsetRef.current,
      getPosition: () => main.current?.position() ?? 0,
      isPlaying: () => playingRef.current,
      syncAll,
      checkDrift,
    }
  }, [])

  // Con delle basi: a ogni giro del loop del contenuto (o di un livello) e ogni 250 ms si riallinea
  useEffect(() => {
    if (!playing || !levels.current.some(Boolean)) return undefined
    let id
    let last = api.getPosition()
    let lastLevels = levels.current.map((e) => e?.position() ?? 0)
    let lastCheck = performance.now()
    const tick = (now) => {
      id = requestAnimationFrame(tick)
      const pos = api.getPosition()
      const lv = levels.current.map((e) => e?.position() ?? 0)
      if (pos < last - 150) api.syncAll(true)
      else {
        // un livello che torna indietro (giro del suo loop) trascina i livelli sopra di lui
        const wrapped = lv.findIndex((p, i) => i < lv.length - 1 && levels.current[i]?.isPlaying() && p < lastLevels[i] - 150)
        if (wrapped >= 0) api.syncAll(true, 0, wrapped + 2)
        else if (now - lastCheck > CHECK_EVERY_MS) {
          lastCheck = now
          api.checkDrift(pos)
        }
      }
      last = pos
      // posizioni rilette dopo un eventuale riallineamento: un salto voluto non conta come giro del loop
      lastLevels = levels.current.map((e) => e?.position() ?? 0)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing, status, api])

  const levelInfo = useMemo(() => chain.map((c) => ({ id: c.id, title: c.title, username: c.username })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chainKey])
  return { status, error, baseError, duration, playing, localPeaks, hasBase: chain.length > 0, levels: levelInfo, api }
}

/** Catena delle basi di un contenuto; senza `chain` (risposte vecchie) vale la sola base diretta. */
export function chainOf(take) {
  if (Array.isArray(take?.chain) && take.chain.length) return take.chain
  return take?.base ? [take.base] : []
}
