// Allineamento di una sovraincisione al contenuto base (spec rehearsal-studio, design §5.2).
//
// Per un contenuto T registrato ascoltando la base B, a ogni istante t del file di T corrisponde
// l'istante della base:  b(t) = t − sync − offset + base_start
//   sync       = istante nel file di T in cui la base è partita (deterministico)
//   offset     = latenza uscita+ingresso, regolabile dall'utente (positivo = registrazione in ritardo)
//   base_start = da che punto della base si è partiti
// Se la base suonava in loop, oltre B finale si riparte da A (modulo della lunghezza del loop).
// Funzioni pure (millisecondi): testate con node --test.

export const MAX_OFFSET_MS = 2000

export function clampOffset(ms, range = MAX_OFFSET_MS) {
  if (!Number.isFinite(ms)) return 0
  return Math.max(-range, Math.min(range, Math.round(ms)))
}

/** Istante della base che suona a `tMs` del contenuto sovrainciso; null finché la base non è ancora partita. */
export function baseTimeFor(tMs, p) {
  const elapsed = tMs - (p.sync_ms || 0) - (p.offset_ms || 0)
  if (elapsed < 0) return null
  const pos = (p.base_start_ms || 0) + elapsed
  const a = p.base_loop_start_ms
  const b = p.base_loop_end_ms
  if (Number.isInteger(a) && Number.isInteger(b) && b > a && pos >= b) {
    return a + ((pos - b) % (b - a))
  }
  return pos
}

// ── Catena di sovraincisioni (spec overdub-download) ──
// Livello 0 = contenuto aperto, livello k = k-esima base (take.chain[k-1]). paramsList[i] sono i parametri del livello i
// verso il livello i+1 (cioè quelli del contenuto del livello i), così ogni livello si ricava dal precedente.

const LOOP_KEYS = ['sync_ms', 'offset_ms', 'base_start_ms', 'base_loop_start_ms', 'base_loop_end_ms']

/** Parametri di allineamento di un contenuto (o di una voce di `chain`) verso la sua base; `offsetMs` sostituisce quello salvato. */
export function levelParams(take, offsetMs) {
  const p = {}
  for (const k of LOOP_KEYS) p[k] = Number.isInteger(take?.[k]) ? take[k] : null
  if (Number.isFinite(offsetMs)) p.offset_ms = offsetMs
  return p
}

/** Istante del livello `k` (1…n) a `tMs` del contenuto aperto; null se un livello intermedio non è ancora partito. */
export function chainTimeFor(tMs, paramsList, k) {
  let x = tMs
  for (let i = 0; i < k; i++) {
    x = baseTimeFor(x, paramsList[i])
    if (x === null) return null
  }
  return x
}

function loopOf(p) {
  const a = p.base_loop_start_ms
  const b = p.base_loop_end_ms
  return Number.isInteger(a) && Number.isInteger(b) && b > a ? { a, b, len: b - a } : null
}

/** Trasforma i segmenti di un livello in quelli del livello successivo (mappa lineare a tratti di baseTimeFor). */
function nextLevel(segs, p) {
  const s0 = (p.sync_ms || 0) + (p.offset_ms || 0)
  const start = p.base_start_ms || 0
  const loop = loopOf(p)
  const out = []
  for (const seg of segs) {
    const end = seg.from + seg.dur
    let x = Math.max(seg.from, s0)
    while (x < end) {
      const pos = start + (x - s0)
      let from = pos
      let room = Infinity
      if (loop) {
        from = pos >= loop.b ? loop.a + ((pos - loop.b) % loop.len) : pos
        room = loop.b - from
        if (!(room > 0)) {
          from = loop.a
          room = loop.len
        }
      }
      const dur = Math.min(room, end - x)
      out.push({ at: seg.at + (x - seg.from), from, dur })
      x += dur
    }
  }
  return out
}

/**
 * Per ogni livello (0…n) i segmenti suonati nell'intervallo [startMs, endMs) del contenuto aperto:
 * `{ at, from, dur }` = dal ms `at` del contenuto aperto il livello suona dal suo ms `from` per `dur` ms.
 * Il livello 0 è l'identità; la fine dei file non è considerata (la applica chi suona o mixa).
 */
export function chainSegments(startMs, endMs, paramsList) {
  const levels = [endMs > startMs ? [{ at: startMs, from: startMs, dur: endMs - startMs }] : []]
  for (const p of paramsList) levels.push(nextLevel(levels[levels.length - 1], p))
  return levels
}

/** sync_ms da due istanti dell'AudioContext (secondi): avvio della registrazione e avvio della base. */
export function computeSync(tRecStartSec, tBaseStartSec) {
  return Math.max(0, Math.round((tBaseStartSec - tRecStartSec) * 1000))
}

/** Latenza stimata (ms) da quanto dichiarano il browser e il microfono, in secondi; limitata a [0, 2000]. */
export function estimateLatencyMs({ outputLatency, baseLatency, inputLatency } = {}) {
  const out = Number.isFinite(outputLatency) && outputLatency > 0 ? outputLatency : Number.isFinite(baseLatency) ? baseLatency : 0
  const inp = Number.isFinite(inputLatency) && inputLatency > 0 ? inputLatency : 0
  return Math.max(0, Math.min(MAX_OFFSET_MS, Math.round((out + inp) * 1000)))
}
