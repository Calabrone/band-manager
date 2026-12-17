// Sincronizzazione del testo (teleprompter a tempo). Logica pura, testata con node --test.
//
// Formato salvato sul server: { v: 1, src: 'lrclib'|'tap'|'mixed', lines: [{ k, t }] } con una voce per
// riga cantata (k = chiave del testo, t = ms o null). Il numero di riga non si salva: l'abbinamento
// riga <-> tempo si ricalcola sempre dal testo corrente (remap), così una modifica del testo non
// sposta i tempi in silenzio.

import { parse } from './chordpro.js'
import { parseLrc } from './lrc.js'

export const GAP_MS = 3000 // passo stimato prima della prima / dopo l'ultima riga con tempo
export const GLIDE_MS = 1000 // il testo scivola alla riga dopo nell'ultimo secondo prima di essa
export const MATCH_MIN = 0.55
export const FACTOR = { min: 0.8, max: 1.2, step: 0.02 }
export const NUDGE_MS = 1000

/** Chiave di confronto di una riga: senza accordi, minuscola, senza accenti né punteggiatura. */
export function lineKey(text) {
  return String(text ?? '')
    .replace(/\[[^\]]*\]/g, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 200)
}

function lineText(line) {
  return line.words
    .map((w) => w.parts.map((p) => p.text).join(''))
    .filter((w) => w !== '')
    .join(' ')
}

/** Righe cantate del testo, con li = indice nel parse() completo (lo stesso di data-li in LyricsView). */
export function sungLines(lyrics) {
  const out = []
  parse(lyrics).forEach((l, li) => {
    if (l.type === 'line' && l.hasText) {
      const text = lineText(l)
      out.push({ li, text, key: lineKey(text) })
    }
  })
  return out
}

function levenshtein(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** Somiglianza fra due chiavi in [0, 1]: media di Jaccard sulle parole e distanza di modifica. */
export function similarity(a, b) {
  if (a === b) return a ? 1 : 0
  if (!a || !b) return 0
  const wa = new Set(a.split(' '))
  const wb = new Set(b.split(' '))
  let inter = 0
  for (const w of wa) if (wb.has(w)) inter++
  const jac = inter / (wa.size + wb.size - inter)
  if (jac < 0.25) return jac // troppo diverse: inutile calcolare la distanza
  const x = a.slice(0, 120)
  const y = b.slice(0, 120)
  const lev = 1 - levenshtein(x, y) / Math.max(x.length, y.length)
  return (jac + lev) / 2
}

/**
 * Allineamento monotono fra righe sorgente (chiavi) e righe di destinazione (chiavi): per ogni riga
 * di destinazione l'indice della sorgente abbinata o null. Le righe ripetute (ritornelli) si
 * abbinano nell'ordine giusto perché l'allineamento non torna mai indietro.
 */
export function align(sourceKeys, targetKeys) {
  const n = sourceKeys.length
  const m = targetKeys.length
  const result = new Array(m).fill(null)
  if (!n || !m) return result
  if (n === m && sourceKeys.every((k, i) => k === targetKeys[i])) return result.map((_, i) => i)

  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  const sim = Array.from({ length: n }, () => new Float64Array(m))
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = similarity(sourceKeys[i - 1], targetKeys[j - 1])
      sim[i - 1][j - 1] = s
      let best = Math.max(score[i - 1][j], score[i][j - 1])
      if (s >= MATCH_MIN) best = Math.max(best, score[i - 1][j - 1] + s)
      score[i][j] = best
    }
  }
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    const s = sim[i - 1][j - 1]
    if (s >= MATCH_MIN && score[i][j] === score[i - 1][j - 1] + s) {
      result[j - 1] = i - 1
      i--
      j--
    } else if (score[i][j] === score[i - 1][j]) i--
    else j--
  }
  return result
}

/** Tempi del testo LRC abbinati alle righe cantate del nostro testo. */
export function fromLrc(lrcText, lyrics) {
  const src = parseLrc(lrcText).filter((l) => l.text.trim() !== '')
  const target = sungLines(lyrics)
  const map = align(
    src.map((l) => lineKey(l.text)),
    target.map((l) => l.key)
  )
  const times = map.map((si) => (si === null ? null : src[si].t))
  return { times, matched: times.filter((t) => t !== null).length, total: target.length }
}

/** Tempi della sincronizzazione salvata riportati sulle righe cantate del testo attuale. */
export function remap(timing, lyrics) {
  const target = sungLines(lyrics)
  const lines = Array.isArray(timing?.lines) ? timing.lines : []
  const map = align(
    lines.map((l) => String(l.k ?? '')),
    target.map((l) => l.key)
  )
  const times = map.map((si) => (si === null ? null : Number.isFinite(lines[si].t) ? lines[si].t : null))
  return { times, missing: times.filter((t) => t === null).length }
}

/** Riempie i tempi mancanti: interpolazione fra le righe note, passo fisso ai bordi. null se nessuno è noto. */
export function fillTimes(times) {
  const known = []
  times.forEach((t, i) => {
    if (t !== null && t !== undefined) known.push(i)
  })
  if (!known.length) return null
  const out = times.slice()
  const first = known[0]
  const last = known[known.length - 1]
  for (let i = 0; i < first; i++) out[i] = Math.max(0, times[first] - GAP_MS * (first - i))
  for (let i = last + 1; i < out.length; i++) out[i] = times[last] + GAP_MS * (i - last)
  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k]
    const b = known[k + 1]
    for (let i = a + 1; i < b; i++) out[i] = times[a] + ((times[b] - times[a]) * (i - a)) / (b - a)
  }
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1]
  return out.map((t) => Math.round(t))
}

/**
 * JSON da salvare. I tempi fuori ordine (minori di uno precedente) diventano null: il server
 * vuole tempi non decrescenti e la riga verrà stimata fra le vicine.
 */
export function toTiming(lyrics, times, src = 'tap') {
  const lines = sungLines(lyrics)
  let max = -1
  return {
    v: 1,
    src,
    lines: lines.map((l, i) => {
      let t = times[i]
      t = Number.isFinite(t) ? Math.max(0, Math.round(t)) : null
      if (t !== null && t < max) t = null
      if (t !== null) max = t
      return { k: l.key, t }
    }),
  }
}

// ── Scorrimento ──────────────────────────────────────────────────────────────

const smooth = (f) => f * f * (3 - 2 * f)

function unsmooth(y) {
  let lo = 0
  let hi = 1
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2
    if (smooth(mid) < y) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** Indice dell'ultima riga iniziata a ms, -1 prima della prima. */
export function lineAt(ms, times) {
  let lo = 0
  let hi = times.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= ms) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/**
 * Posizione (in px del contenuto) che deve stare sulla linea di lettura all'istante ms: la riga
 * resta ferma mentre la si canta (e nelle pause) e scivola alla seguente nell'ultimo GLIDE_MS.
 */
export function scrollAt(ms, times, tops) {
  const n = times.length
  if (!n) return 0
  const i = lineAt(ms, times)
  if (i < 0) return tops[0]
  if (i >= n - 1) return tops[n - 1]
  const gap = times[i + 1] - times[i]
  const glide = Math.min(gap, GLIDE_MS)
  if (glide <= 0) return tops[i + 1]
  const f = Math.min(1, Math.max(0, (ms - (times[i + 1] - glide)) / glide))
  return tops[i] + (tops[i + 1] - tops[i]) * smooth(f)
}

/** Inverso di scrollAt: l'istante in cui y si trova sulla linea di lettura. */
export function timeAtY(y, times, tops) {
  const n = times.length
  if (!n) return 0
  if (y <= tops[0]) return times[0]
  if (y >= tops[n - 1]) return times[n - 1]
  let i = 0
  while (i < n - 2 && tops[i + 1] <= y) i++
  const h = tops[i + 1] - tops[i]
  if (h <= 0) return times[i + 1]
  const f = (y - tops[i]) / h
  if (f <= 0) return times[i]
  const gap = times[i + 1] - times[i]
  const glide = Math.min(gap, GLIDE_MS)
  return Math.round(times[i + 1] - glide + glide * unsmooth(f))
}

/** Orologio del brano: tempo = base + tempo reale trascorso × fattore (tempo della band). */
export function createClock(now = () => performance.now()) {
  let base = 0
  let startedAt = 0
  let playing = false
  let factor = 1
  const time = () => (playing ? base + (now() - startedAt) * factor : base)
  return {
    time,
    get playing() {
      return playing
    },
    get factor() {
      return factor
    },
    play() {
      if (playing) return
      startedAt = now()
      playing = true
    },
    pause() {
      if (!playing) return
      base = time()
      playing = false
    },
    seek(ms) {
      base = Math.max(0, ms)
      startedAt = now()
    },
    nudge(delta) {
      this.seek(time() + delta)
    },
    setFactor(f) {
      base = time()
      startedAt = now()
      factor = f
    },
  }
}

export function clampFactor(f) {
  const r = Math.round(f * 100) / 100
  return Math.min(FACTOR.max, Math.max(FACTOR.min, r))
}

// ── Editor ───────────────────────────────────────────────────────────────────

export function initEditor(times) {
  return { times: times.slice(), cursor: 0, history: [], dirty: false }
}

/** Stato dell'editor dei tempi: registrazione a tocco, annulla, correzioni. */
export function editorReducer(state, a) {
  const times = state.times.slice()
  const n = times.length
  switch (a.type) {
    case 'load':
      return { times: a.times.slice(), cursor: 0, history: [], dirty: a.dirty ?? false }
    case 'cursor':
      return { ...state, cursor: Math.min(n, Math.max(0, a.i)) }
    case 'mark': {
      if (state.cursor >= n) return state
      const i = state.cursor
      times[i] = Math.max(0, Math.round(a.t))
      return { times, cursor: i + 1, history: [...state.history, { i, prev: state.times[i] }], dirty: true }
    }
    case 'undo': {
      if (!state.history.length) return state
      const h = state.history[state.history.length - 1]
      times[h.i] = h.prev
      return { times, cursor: h.i, history: state.history.slice(0, -1), dirty: true }
    }
    case 'nudge':
      if (times[a.i] === null || times[a.i] === undefined) return state
      times[a.i] = Math.max(0, Math.round(times[a.i] + a.d))
      return { ...state, times, dirty: true }
    case 'set':
      times[a.i] = a.t === null ? null : Math.max(0, Math.round(a.t))
      return { ...state, times, dirty: true }
    case 'shiftAll':
      return { ...state, times: times.map((t) => (t === null ? null : Math.max(0, Math.round(t + a.d)))), dirty: true }
    case 'clearAll':
      return { times: times.map(() => null), cursor: 0, history: [], dirty: true }
    case 'saved':
      return { ...state, dirty: false }
    default:
      return state
  }
}

// ── Comandi da tastiera / pedale ─────────────────────────────────────────────

/**
 * Azione per un tasto. I pedali voltapagina mandano frecce, PagGiù/PagSu, spazio o Invio.
 * Tempi: fwd/back = ±1 s, faster/slower = tempo della band. Velocità: faster/slower = righe/min.
 */
export function keyMap(mode, key) {
  switch (key) {
    case ' ':
    case 'Enter':
      return 'toggle'
    case '+':
    case '=':
      return 'fontUp'
    case '-':
      return 'fontDown'
    case 'Escape':
      return 'close'
    default:
  }
  if (mode === 'timed') {
    if (key === 'ArrowRight' || key === 'PageDown') return 'fwd'
    if (key === 'ArrowLeft' || key === 'PageUp') return 'back'
    if (key === 'ArrowUp') return 'faster'
    if (key === 'ArrowDown') return 'slower'
    return null
  }
  if (key === 'ArrowUp' || key === 'ArrowRight' || key === 'PageDown') return 'faster'
  if (key === 'ArrowDown' || key === 'ArrowLeft' || key === 'PageUp') return 'slower'
  return null
}

// ── Velocità condivisa ───────────────────────────────────────────────────────

/** Valore salvato sul dispositivo: vecchio formato (solo numero) o { v, at }. */
export function readSpeedPref(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (Number.isFinite(n)) return { v: n, at: 0 }
  try {
    const o = JSON.parse(raw)
    if (o && Number.isFinite(o.v)) return { v: o.v, at: Date.parse(o.at) || 0 }
  } catch {
    // valore rovinato: si ignora
  }
  return null
}

/** Velocità di partenza: la più recente fra dispositivo e server, altrimenti il predefinito. */
export function pickSpeed(local, serverSpeed, serverAt, def) {
  const sAt = serverAt ? Date.parse(serverAt) || 0 : 0
  if (local && (!Number.isFinite(serverSpeed) || local.at >= sAt)) return local.v
  if (Number.isFinite(serverSpeed)) return serverSpeed
  return def
}

/** 75300 -> "1:15.3" */
export function formatMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  const tenths = Math.max(0, Math.round(ms / 100))
  const m = Math.floor(tenths / 600)
  const s = Math.floor((tenths % 600) / 10)
  return `${m}:${String(s).padStart(2, '0')}.${tenths % 10}`
}
