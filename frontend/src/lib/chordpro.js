// Testo dei brani con accordi in linea (formato ChordPro): "[Am]Quando sei [G]qui".
// L'accordo tra quadre precede la sillaba su cui cade. Una riga fatta solo di "[testo]" che non è
// un accordo è un titolo di sezione ("[Ritornello]"). Nessuna dipendenza: testato con node --test.

const CHORD_RE =
  /^[A-G][#b]?(?:maj|min|m|M|dim|aug|sus|add|\+)?\d{0,2}(?:(?:sus|add|maj|b|#|\+|-)\d{1,2})*(?:\/[A-G][#b]?)?$/

const ITALIAN = { do: 'C', re: 'D', mi: 'E', fa: 'F', sol: 'G', la: 'A', si: 'B' }
const ITALIAN_RE = /^(sol|do|re|mi|fa|la|si)/i
const TAG_RE = /\[([^\[\]]*)\]/g

export function isChord(s) {
  return typeof s === 'string' && CHORD_RE.test(s)
}

function englishRoot(part) {
  const m = ITALIAN_RE.exec(part)
  return m ? ITALIAN[m[1].toLowerCase()] + part.slice(m[1].length) : part
}

/** Accordo in notazione anglosassone ("Lam" → "Am", "Sol/Si" → "G/B", "A-7" → "Am7"), o null se non lo è. */
export function normalizeChord(raw) {
  if (typeof raw !== 'string') return null
  let s = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b')
  if (s === '') return null
  // "-" subito dopo la nota (e l'alterazione) indica il minore: "A-7" → "Am7"
  s = s.replace(/^([A-G][#b]?)-/, '$1m')
  if (isChord(s)) return s
  let [main, bass] = s.split('/')
  if (s.split('/').length > 2) return null
  main = englishRoot(main)
  main = main.charAt(0).toUpperCase() + main.slice(1)
  main = main.replace(/^([A-G][#b]?)-/, '$1m')
  let out = main
  if (bass !== undefined) {
    bass = englishRoot(bass)
    out += '/' + bass.charAt(0).toUpperCase() + bass.slice(1)
  }
  return isChord(out) ? out : null
}

function parseLine(raw) {
  // Spezza la riga in testo e accordi, ricordando dove sta ogni accordo nel sorgente
  const tokens = []
  let last = 0
  for (const m of raw.matchAll(TAG_RE)) {
    if (!isChord(m[1])) continue
    if (m.index > last) tokens.push({ text: raw.slice(last, m.index), at: last })
    tokens.push({ chord: m[1], start: m.index, end: m.index + m[0].length })
    last = m.index + m[0].length
  }
  if (last < raw.length) tokens.push({ text: raw.slice(last), at: last })

  const words = []
  let word = null
  let pending = null
  const standalone = (c) => ({ srcStart: c.start, srcEnd: c.end, parts: [{ chord: c.chord, chordSrc: [c.start, c.end], text: '' }] })
  const closeWord = () => {
    if (word) words.push(word)
    word = null
  }
  const flushPending = () => {
    if (!pending) return
    if (word) {
      word.parts.push({ chord: pending.chord, chordSrc: [pending.start, pending.end], text: '' })
      word.srcEnd = pending.end
    }
    else words.push(standalone(pending))
    pending = null
  }

  for (const t of tokens) {
    if (t.chord) {
      flushPending()
      pending = t
      continue
    }
    for (let i = 0; i < t.text.length; i++) {
      const ch = t.text[i]
      if (/\s/.test(ch)) {
        flushPending()
        closeWord()
        continue
      }
      if (!word) {
        word = { srcStart: pending ? pending.start : t.at + i, srcEnd: t.at + i, parts: [] }
      }
      if (pending || word.parts.length === 0) {
        word.parts.push({
          chord: pending ? pending.chord : null,
          chordSrc: pending ? [pending.start, pending.end] : null,
          text: '',
        })
        pending = null
      }
      word.parts[word.parts.length - 1].text += ch
      word.srcEnd = t.at + i + 1
    }
  }
  flushPending()
  closeWord()
  return {
    type: 'line',
    words,
    hasChords: words.some((w) => w.parts.some((p) => p.chord)),
    hasText: words.some((w) => w.parts.some((p) => p.text !== '')),
  }
}

/** Righe del testo: { type: 'empty' } | { type: 'section', label } | { type: 'line', words, hasChords, hasText }. */
export function parse(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((raw) => {
      const t = raw.trim()
      if (t === '') return { type: 'empty' }
      const sec = /^\[([^\[\]]+)\]$/.exec(t)
      if (sec && !isChord(sec[1])) return { type: 'section', label: sec[1].trim() }
      return parseLine(raw)
    })
}

export function hasChords(text) {
  return parse(text).some((l) => l.type === 'line' && l.hasChords)
}

/** Solo le parole: via gli accordi e le righe di soli accordi; le sezioni restano. */
export function stripChords(text) {
  const out = []
  for (const l of parse(text)) {
    if (l.type === 'empty') out.push('')
    else if (l.type === 'section') out.push(`[${l.label}]`)
    else if (l.hasText) {
      out.push(
        l.words
          .map((w) => w.parts.map((p) => p.text).join(''))
          .filter((w) => w !== '')
          .join(' ')
      )
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Accordi distinti nell'ordine in cui compaiono. */
export function usedChords(text) {
  const seen = []
  for (const l of parse(text)) {
    if (l.type !== 'line') continue
    for (const w of l.words) for (const p of w.parts) if (p.chord && !seen.includes(p.chord)) seen.push(p.chord)
  }
  return seen
}

/**
 * Mette, cambia o toglie (chord = null) l'accordo su una parola. wordIndex/partIndex sono gli indici
 * restituiti da parse() per quella riga. Ritorna il nuovo testo.
 */
export function setChord(text, lineIndex, wordIndex, chord, partIndex = 0) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const raw = lines[lineIndex]
  if (raw === undefined) return text
  const parsed = parse(raw)[0]
  if (parsed.type !== 'line') return text
  const word = parsed.words[wordIndex]
  const part = word?.parts[partIndex]
  if (!part) return text
  const tag = chord ? `[${chord}]` : ''
  let next
  if (part.chordSrc) {
    next = raw.slice(0, part.chordSrc[0]) + tag + raw.slice(part.chordSrc[1])
    // Tolto un accordo isolato: non lasciare spazi doppi o in coda
    if (!chord && part.text === '') next = next.replace(/ {2,}/g, ' ').replace(/\s+$/, '')
  } else {
    next = raw.slice(0, word.srcStart) + tag + raw.slice(word.srcStart)
  }
  lines[lineIndex] = next
  return lines.join('\n')
}

/** Porta in notazione anglosassone gli accordi tra quadre scritti all'italiana ("[Lam]" → "[Am]"). */
export function normalizeText(text) {
  return String(text ?? '').replace(TAG_RE, (all, inner) => {
    if (isChord(inner)) return all
    // Solo ciò che ha l'aspetto di un accordo: "[La]" maiuscolo sì, "[la la la]" o "[Ritornello]" no
    if (!/^[A-Z]/.test(inner.trim()) || /\s/.test(inner.trim())) return all
    const c = normalizeChord(inner)
    return c ? `[${c}]` : all
  })
}

// Riga di soli accordi senza quadre ("Am      G    F"), come nei fogli con gli accordi sopra il testo
function chordSheetLine(raw) {
  if (/[\[\]]/.test(raw)) return null
  const found = []
  for (const m of raw.matchAll(/\S+/g)) {
    if (!/^[A-Z]/.test(m[0])) return null
    const chord = normalizeChord(m[0])
    if (!chord) return null
    found.push({ chord, col: m.index })
  }
  return found.length ? found : null
}

export function hasChordSheetLines(text) {
  return String(text ?? '').split(/\r?\n/).some((l) => chordSheetLine(l) !== null)
}

/**
 * Converte il formato "accordi sulla riga sopra" in accordi in linea: ogni accordo finisce nella riga
 * di testo sottostante, alla stessa colonna. Le righe di soli accordi senza testo sotto diventano "[Am] [G]".
 */
export function fromChordSheet(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const chords = chordSheetLine(lines[i])
    if (!chords) {
      out.push(lines[i])
      continue
    }
    const below = lines[i + 1]
    const belowIsLyrics =
      below !== undefined && below.trim() !== '' && chordSheetLine(below) === null && !/^\s*\[[^\[\]]+\]\s*$/.test(below)
    if (!belowIsLyrics) {
      out.push(chords.map((c) => `[${c.chord}]`).join(' '))
      continue
    }
    let merged = below
    for (const c of [...chords].reverse()) {
      if (merged.length < c.col) merged = merged.padEnd(c.col, ' ')
      merged = merged.slice(0, c.col) + `[${c.chord}]` + merged.slice(c.col)
    }
    out.push(merged.replace(/\s+$/, ''))
    i++
  }
  return out.join('\n')
}

// ───────────────────────── Sillabe e accordi su più punti della stessa parola ─────────────────────────

const LETTER_RE = /\p{L}/u
const VOWEL_RE = /[aeiouàèéìíòóùúáâêîôû]/i
const STRONG_RE = /[aeoàèéòóáâêô]/i
const ONSET2 = new Set(['bl', 'br', 'cl', 'cr', 'dr', 'fl', 'fr', 'gl', 'gr', 'pl', 'pr', 'tr', 'vr', 'ch', 'gh', 'gn', 'qu'])
// Parole con iato su i/u tonica (due sillabe) che la regola dei dittonghi unirebbe
const HIATUS_WORDS = new Set(['mia', 'mie', 'mio', 'zia', 'zie', 'zio', 'via', 'vie', 'dio', 'io', 'tua', 'tue', 'sua', 'sue'])

function isHiatus(a, b) {
  return a.toLowerCase() === b.toLowerCase() || (STRONG_RE.test(a) && STRONG_RE.test(b))
}

// Una sequenza di consonanti può aprire una sillaba? (singola, s+consonante, gruppi con l/r, digrammi)
function isOnset(c) {
  if (c.length === 1) return true
  if (c.length === 2) return ONSET2.has(c) || c[0] === 's'
  return c[0] === 's' && isOnset(c.slice(1))
}

// Parola di sole lettere (e simboli interni) → sillabe; la loro unione è sempre la parola
function splitWord(w) {
  const n = w.length
  if (HIATUS_WORDS.has(w.toLowerCase())) {
    const cut = w.toLowerCase() === 'io' ? 1 : n - 1
    return [w.slice(0, cut), w.slice(cut)]
  }
  const v = Array.from(w, (ch, i) => VOWEL_RE.test(ch) && !(/u/i.test(ch) && i > 0 && /q/i.test(w[i - 1])))
  const nuclei = []
  for (let i = 0; i < n; ) {
    if (!v[i]) {
      i++
      continue
    }
    let j = i + 1
    while (j < n && v[j] && !isHiatus(w[j - 1], w[j])) j++
    nuclei.push([i, j])
    i = j
  }
  if (nuclei.length < 2) return [w]
  const cuts = []
  for (let k = 0; k < nuclei.length - 1; k++) {
    const from = nuclei[k][1]
    const low = w.slice(from, nuclei[k + 1][0]).toLowerCase()
    let keep
    if (low === '') keep = 0
    else if (low.length >= 2 && (low[0] === low[1] || low.startsWith('cq'))) keep = 1
    else {
      let onset = 1
      for (let len = low.length; len >= 1; len--) {
        if (isOnset(low.slice(low.length - len))) {
          onset = len
          break
        }
      }
      keep = low.length - onset
    }
    cuts.push(from + keep)
  }
  const out = []
  let last = 0
  for (const c of cuts) {
    out.push(w.slice(last, c))
    last = c
  }
  out.push(w.slice(last))
  return out
}

// Elisioni (l'amore, dell'altra): l'apostrofo e la prima sillaba che segue restano con ciò che precede
function splitCore(core) {
  const apo = core.search(/['’]/)
  if (apo > 0 && apo < core.length - 1) {
    const left = splitWord(core.slice(0, apo))
    const right = splitCore(core.slice(apo + 1))
    const out = left.slice(0, -1)
    out.push(left[left.length - 1] + core[apo] + right[0])
    return out.concat(right.slice(1))
  }
  return splitWord(core)
}

// { prefixLen, sylls }: punteggiatura iniziale (esclusa dalle sillabe) e sillabe, suffisso incluso nell'ultima
function syllabifyParts(word) {
  const s = String(word ?? '')
  let a = 0
  let b = s.length
  while (a < b && !LETTER_RE.test(s[a])) a++
  while (b > a && !LETTER_RE.test(s[b - 1])) b--
  if (a >= b) return { prefixLen: 0, sylls: s === '' ? [] : [s] }
  const sylls = splitCore(s.slice(a, b))
  sylls[sylls.length - 1] += s.slice(b)
  return { prefixLen: a, sylls }
}

/** Sillabe italiane della parola (euristica, senza dizionario). La punteggiatura iniziale va con la prima sillaba. */
export function syllabify(word) {
  const { prefixLen, sylls } = syllabifyParts(word)
  if (prefixLen > 0) sylls[0] = String(word).slice(0, prefixLen) + sylls[0]
  return sylls
}

function chordsByOffset(word) {
  const map = new Map()
  let off = 0
  for (const p of word.parts) {
    if (p.chord) map.set(off, [...(map.get(off) ?? []), p.chord])
    off += p.text.length
  }
  return map
}

/**
 * Punti di una parola (come da parse()) in cui si può mettere un accordo: inizio di ogni sillaba (o di ogni
 * lettera), ogni punto dove c'è già un accordo, e la fine della parola. [{ offset, label, chords, end }]
 */
export function wordSlots(word, { byLetter = false } = {}) {
  const text = word.parts.map((p) => p.text).join('')
  const existing = chordsByOffset(word)
  const starts = new Set()
  if (byLetter) {
    for (let i = 0; i < text.length; i++) if (LETTER_RE.test(text[i])) starts.add(i)
  } else {
    const { prefixLen, sylls } = syllabifyParts(text)
    let o = prefixLen
    for (const s of sylls) {
      starts.add(o)
      o += s.length
    }
  }
  for (const o of existing.keys()) starts.add(o)
  const offsets = [...starts].filter((o) => o < text.length).sort((a, b) => a - b)
  const slots = offsets.map((o, i) => ({
    offset: o,
    label: text.slice(o, offsets[i + 1] ?? text.length),
    chords: existing.get(o) ?? [],
    end: false,
  }))
  slots.push({ offset: text.length, label: '', chords: existing.get(text.length) ?? [], end: true })
  return slots
}

/**
 * Riscrive una sola parola con gli accordi indicati (Map: posizione nel testo della parola → accordi).
 * Il resto della riga resta identico.
 */
export function setWordChords(text, lineIndex, wordIndex, chordMap) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const raw = lines[lineIndex]
  if (raw === undefined) return text
  const parsed = parse(raw)[0]
  if (parsed.type !== 'line') return text
  const word = parsed.words[wordIndex]
  if (!word) return text
  const wt = word.parts.map((p) => p.text).join('')
  let out = ''
  for (let o = 0; o <= wt.length; o++) {
    const cs = chordMap.get(o)
    if (cs) out += cs.map((c) => `[${c}]`).join('')
    if (o < wt.length) out += wt[o]
  }
  lines[lineIndex] = raw.slice(0, word.srcStart) + out + raw.slice(word.srcEnd)
  return lines.join('\n')
}

/** Mette, cambia o toglie (chord = null) l'accordo di una parola nella posizione `offset` (gli altri restano). */
export function setChordAt(text, lineIndex, wordIndex, offset, chord) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')[lineIndex]
  if (raw === undefined) return text
  const parsed = parse(raw)[0]
  if (parsed.type !== 'line') return text
  const word = parsed.words[wordIndex]
  if (!word) return text
  const len = word.parts.reduce((n, p) => n + p.text.length, 0)
  if (len === 0 || offset < 0 || offset > len) return text
  const map = chordsByOffset(word)
  if (chord) map.set(offset, [chord])
  else map.delete(offset)
  return setWordChords(text, lineIndex, wordIndex, map)
}

/** Serve un trattino dopo questa parte? Sì se il suo accordo è più largo del testo e la parola continua. */
export function needsHyphen(part, nextPart) {
  return Boolean(part && part.chord && part.text && nextPart && nextPart.text && part.chord.length * 0.7 > part.text.length)
}

// ───────────────────────── Accordo composto da scelte indipendenti ─────────────────────────

export const TRIADS = ['', 'm', 'dim', 'aug', 'sus2', 'sus4']
export const EXTENSIONS = ['', '6', '7', 'maj7', '9', 'maj9', '11', '13']
export const ALTERATIONS = ['add9', 'add11', 'b5', '#5', 'b9', '#9', '#11', 'b13']

const SUS = ['sus2', 'sus4']

/** { root, acc, triad, ext, alts, bass, bassAcc } → "Fm7b5", "F7sus4"… (null senza fondamentale). */
export function buildChord({ root, acc = '', triad = '', ext = '', alts = [], bass = '', bassAcc = '' }) {
  if (!root) return null
  const sus = SUS.includes(triad)
  const ordered = ALTERATIONS.filter((a) => alts.includes(a))
  return root + acc + (sus ? '' : triad) + ext + (sus ? triad : '') + ordered.join('') + (bass ? '/' + bass + bassAcc : '')
}

const DECOMPOSE_RE =
  /^([A-G])([#b]?)(m(?!aj)|dim|aug)?(6|7|maj7|9|maj9|11|13)?(sus2|sus4)?((?:add9|add11|b5|#5|b9|#9|#11|b13)*)(?:\/([A-G])([#b]?))?$/

/** Inverso di buildChord; null se l'accordo non rientra nello schema (va nel campo libero). */
export function decomposeChord(chord) {
  const m = typeof chord === 'string' ? DECOMPOSE_RE.exec(chord) : null
  if (!m) return null
  if (m[3] && m[5]) return null
  const alts = m[6] ? m[6].match(/add9|add11|b5|#5|b9|#9|#11|b13/g) : []
  if (new Set(alts).size !== alts.length) return null
  return { root: m[1], acc: m[2], triad: m[3] || m[5] || '', ext: m[4] || '', alts, bass: m[7] || '', bassAcc: m[8] || '' }
}
