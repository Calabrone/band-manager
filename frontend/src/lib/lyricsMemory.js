// Modalità «Memoria» del teleprompter: testo che svanisce (Studio) e attacchi delle righe (Suggeritore).
// Logica pura, testata con node --test. Le righe sono quelle di parse() (chordpro.js); una maschera è
// parole → parti → pezzi { text, hidden }, e i pezzi di una parte ridanno sempre il suo testo.

import { parse } from './chordpro.js'
import { lineAt, sungLines } from './lyricsTiming.js'

export const LEVELS = [
  { name: 'Intero', hint: 'Tutto il testo' },
  { name: 'Parole mancanti', hint: 'Manca qualche parola, diversa a ogni apertura' },
  { name: 'Iniziali', hint: "Solo l'iniziale di ogni parola" },
  { name: 'Prima parola', hint: 'Solo la prima parola di ogni riga' },
  { name: 'Vuoto', hint: 'Tutto a memoria' },
]
export const HIDDEN_RATIO = 0.4
export const PAUSE_MS = 8000 // oltre questo vuoto si mostra il conto alla rovescia
export const WORDS = { min: 1, max: 4, step: 1, def: 3 }
export const LEAD = { min: 1000, max: 4000, step: 500, def: 2000 }
export const CUE_FONT = { min: 24, max: 96, step: 4, def: 44 }
export const CUE_CHORD_FONT = { min: 16, max: 72, step: 2, def: 28 }

// ── Maschere ─────────────────────────────────────────────────────────────────

const wordText = (word) => word.parts.map((p) => p.text).join('')
const letterCount = (s) => (s.match(/[\p{L}\p{N}]/gu) || []).length

function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Applica alla riga una funzione (parola, indice fra le parole con testo) → visibilità di ogni carattere. */
function buildMask(line, visibility) {
  let n = -1
  return line.words.map((word) => {
    const text = wordText(word)
    const vis = text === '' ? [] : visibility(text, ++n)
    let at = 0
    return word.parts.map((part) => {
      const pieces = []
      for (let i = 0; i < part.text.length; i++, at++) {
        const hidden = !vis[at]
        const last = pieces[pieces.length - 1]
        if (last && last.hidden === hidden) last.text += part.text[i]
        else pieces.push({ text: part.text[i], hidden })
      }
      return pieces
    })
  })
}

const all = (text, value) => new Array(text.length).fill(value)

/** Visibili l'iniziale di ogni tratto di lettere e gli apostrofi: "l'amore," → "l'a_____". */
function initials(text) {
  const vis = all(text, false)
  let inside = false
  let i = 0
  for (const ch of text) {
    const letter = /[\p{L}\p{N}\p{M}]/u.test(ch)
    if ((letter && !inside) || /['’]/.test(ch)) vis.fill(true, i, i + ch.length)
    inside = letter
    i += ch.length
  }
  return vis
}

/** Indici delle parole da togliere al livello 1: ~40%, prima quelle di almeno 4 lettere. */
function missingWords(texts, seed, li) {
  const n = texts.length
  if (n < 2) return new Set()
  const rnd = random((seed ^ Math.imul(li + 1, 0x9e3779b1)) >>> 0)
  const order = texts
    .map((t, i) => ({ i, r: rnd() + (letterCount(t) >= 4 ? 0 : 1) }))
    .sort((a, b) => a.r - b.r)
  return new Set(order.slice(0, Math.max(1, Math.round(n * HIDDEN_RATIO))).map((o) => o.i))
}

/** Maschera di una riga cantata per il livello 0–4; stesso seed e stessa riga = stessi buchi. */
export function maskLine(line, level, seed = 0, li = 0) {
  if (level <= 0) return buildMask(line, (t) => all(t, true))
  if (level === 1) {
    const missing = missingWords(line.words.map(wordText).filter((t) => t !== ''), seed, li)
    return buildMask(line, (t, i) => all(t, !missing.has(i)))
  }
  if (level === 2) return buildMask(line, initials)
  if (level === 3) return cueMask(line, 1)
  return buildMask(line, (t) => all(t, false))
}

/** Visibili solo le prime parole (suggeritore con accordi). */
export function cueMask(line, words) {
  return buildMask(line, (t, i) => all(t, i < words))
}

// ── Righe del suggeritore ────────────────────────────────────────────────────

/** Una voce per riga cantata, negli stessi indici di sungLines (e quindi dei tempi). */
export function cueLines(lyrics) {
  const lines = parse(lyrics)
  let section = null
  let from = 0
  return sungLines(lyrics).map(({ li, text }) => {
    for (; from <= li; from++) if (lines[from].type === 'section') section = lines[from].label
    return { li, text, section }
  })
}

/**
 * Righe di soli accordi (con il titolo di sezione che le introduce): prima della prima riga cantata
 * (intro) e dopo ciascuna riga cantata (after[i]).
 */
export function chordTail(lyrics) {
  const intro = []
  const after = []
  let target = intro
  let pending = []
  parse(lyrics).forEach((l, li) => {
    if (l.type === 'section') pending = [li]
    else if (l.type === 'line' && l.hasText) {
      pending = []
      target = []
      after.push(target)
    } else if (l.type === 'line' && l.hasChords) {
      target.push(...pending, li)
      pending = []
    }
  })
  return { intro, after }
}

export function cueText(text, words) {
  const w = text.split(/\s+/).filter(Boolean)
  return { head: w.slice(0, words).join(' '), more: w.length > words }
}

/**
 * Suggerimento all'istante ms: la riga seguente compare leadMs prima del suo attacco, o appena
 * comincia quella prima se sono più vicine. waitMs = attesa in una pausa lunga, altrimenti null.
 */
export function cueAt(ms, times, leadMs) {
  const singing = lineAt(ms, times)
  const next = singing + 1
  if (next >= times.length) return { index: singing, singing, waitMs: null }
  const gap = times[next] - (singing < 0 ? 0 : times[singing])
  return {
    index: ms >= times[next] - leadMs ? next : singing,
    singing,
    waitMs: gap > PAUSE_MS ? times[next] - ms : null,
  }
}

/**
 * Righe da mostrare: [{ i, role: 'current'|'next', full }]. rescue = ultima riga da scoprire per intero
 * (−1 = nessuna). A mano singing coincide con index.
 */
export function cueBlocks({ auto, index, singing, rescue = -1, ended = false, chords = false, count }) {
  if (ended || !count) return []
  const block = (i, role) => ({ i, role, full: i <= rescue })
  if (!auto) {
    if (index >= count) return []
    const out = [block(index, 'current')]
    if (chords && index + 1 < count) out.push(block(index + 1, 'next'))
    return out
  }
  if (index < 0) return rescue >= 0 ? [block(0, 'next')] : []
  if (index === singing) return [block(index, 'current')]
  // Senza accordi la riga in corso serve solo se la si è scoperta
  if (singing >= 0 && (chords || singing <= rescue)) return [block(singing, 'current'), block(index, 'next')]
  return [block(index, 'next')]
}

// ── Avanzamento a mano ───────────────────────────────────────────────────────

/** Stato { index, rescue }; index = n vuol dire «Fine». */
export function cueReducer(state, action, n) {
  const last = Math.max(0, n - 1)
  switch (action.type) {
    case 'next':
      return { index: Math.min(n, state.index + 1), rescue: false }
    case 'back':
      if (state.index >= n) return { index: last, rescue: false }
      if (!state.rescue) return { ...state, rescue: true }
      return { index: Math.max(0, state.index - 1), rescue: false }
    case 'toggleRescue':
      return state.index >= n ? state : { ...state, rescue: !state.rescue }
    case 'goto': {
      const index = Math.min(n, Math.max(0, action.i))
      return index === state.index ? state : { index, rescue: false }
    }
    default:
      return state
  }
}

/** Tasti e pedale nel suggeritore. 'none' = tasto preso ma senza effetto (non deve scorrere la pagina). */
export function cueKeyMap(auto, key) {
  switch (key) {
    case ' ':
    case 'Enter':
      return 'main'
    case 'ArrowRight':
    case 'PageDown':
      return 'fwd'
    case 'ArrowLeft':
    case 'PageUp':
      return 'back'
    case 'ArrowUp':
      return auto ? 'faster' : 'none'
    case 'ArrowDown':
      return auto ? 'slower' : 'none'
    case '+':
    case '=':
      return 'fontUp'
    case '-':
      return 'fontDown'
    case 'Escape':
      return 'close'
    default:
      return null
  }
}

// ── Preferenze ───────────────────────────────────────────────────────────────

function readObject(raw) {
  try {
    const o = JSON.parse(raw)
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

const inRange = (n, { min, max, def }) => (Number.isFinite(n) && n >= min && n <= max ? n : def)

export function readMemoryPref(raw) {
  const o = readObject(raw)
  return {
    view: ['text', 'study', 'cue'].includes(o.view) ? o.view : 'text',
    level: Number.isInteger(o.level) && o.level >= 0 && o.level < LEVELS.length ? o.level : 1,
    advance: o.advance === 'manual' ? 'manual' : 'auto',
  }
}

export function readCuePref(raw) {
  const o = readObject(raw)
  return {
    words: Math.round(inRange(o.words, WORDS)),
    lead: inRange(o.lead, LEAD),
    font: inRange(o.font, CUE_FONT),
    chords: typeof o.chords === 'boolean' ? o.chords : null, // null = mai scelto: vale quello del testo
    chordFont: inRange(o.chordFont, CUE_CHORD_FONT),
  }
}
