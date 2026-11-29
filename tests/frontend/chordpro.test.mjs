// Test del formato accordi del frontend. Esecuzione: node --test tests/frontend/chordpro.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALTERATIONS,
  EXTENSIONS,
  TRIADS,
  buildChord,
  decomposeChord,
  needsHyphen,
  setChordAt,
  setWordChords,
  syllabify,
  wordSlots,
  fromChordSheet,
  hasChordSheetLines,
  hasChords,
  isChord,
  normalizeChord,
  normalizeText,
  parse,
  setChord,
  stripChords,
  usedChords,
} from '../../frontend/src/lib/chordpro.js'

const wordsOf = (line) => line.words.map((w) => w.parts.map((p) => [p.chord, p.text]))

test('isChord riconosce gli accordi in notazione anglosassone', () => {
  for (const c of ['A', 'Am', 'F#m7', 'Bb', 'Cadd9', 'G7sus4', 'D/F#', 'Cmaj7', 'Cm7b5', 'Edim', 'Gaug', 'C7#9', 'Asus', 'E5', 'G+']) {
    assert.equal(isChord(c), true, c)
  }
})

test('isChord rifiuta le sezioni e il testo', () => {
  for (const c of ['Coro', 'Bridge', 'Chorus', 'Strofa 1', 'Intro', 'Do', 'H', 'am', '', 'A B', 'Ritornello']) {
    assert.equal(isChord(c), false, c)
  }
})

test('normalizeChord converte dalla notazione italiana', () => {
  const cases = {
    Lam: 'Am', 'La-': 'Am', Do7: 'C7', Sol: 'G', 'Sol/Si': 'G/B', Mim7: 'Em7', Sib: 'Bb', 'Fa#m': 'F#m',
    Rem: 'Dm', 'DO': 'C', 'A-7': 'Am7', 'Re♯': 'D#', 'Mi♭': 'Eb', Fa: 'F', Fadd9: 'Fadd9', ' Am ': 'Am', c: 'C',
  }
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(normalizeChord(input), expected, input)
  }
})

test('normalizeChord restituisce null per ciò che non è un accordo', () => {
  for (const c of ['Coro', 'ciao', '', 'Sol/Si/Re', 'Xm']) assert.equal(normalizeChord(c), null, c)
})

test('parse: accordo a inizio parola', () => {
  const [line] = parse('[Am]Quando sei [G]qui')
  assert.equal(line.type, 'line')
  assert.equal(line.hasChords, true)
  assert.deepEqual(wordsOf(line), [[['Am', 'Quando']], [[null, 'sei']], [['G', 'qui']]])
})

test('parse: accordo a metà parola divide la parola in due parti', () => {
  const [line] = parse('pa[E]reti')
  assert.deepEqual(wordsOf(line), [[[null, 'pa'], ['E', 'reti']]])
})

test('parse: sezione, riga vuota, riga di soli accordi', () => {
  const lines = parse('[Ritornello]\n\n[Am] [G] [F]\ntesto')
  assert.deepEqual(lines[0], { type: 'section', label: 'Ritornello' })
  assert.deepEqual(lines[1], { type: 'empty' })
  assert.equal(lines[2].hasText, false)
  assert.deepEqual(wordsOf(lines[2]), [[['Am', '']], [['G', '']], [['F', '']]])
  assert.equal(lines[3].hasChords, false)
})

test('parse: una riga con un solo accordo tra quadre non è una sezione', () => {
  const [line] = parse('[Am]')
  assert.equal(line.type, 'line')
  assert.deepEqual(wordsOf(line), [[['Am', '']]])
})

test('parse: quadre che non sono accordi restano testo', () => {
  const [line] = parse('canta [x2] ancora')
  assert.equal(line.hasChords, false)
  assert.deepEqual(wordsOf(line), [[[null, 'canta']], [[null, '[x2]']], [[null, 'ancora']]])
})

test('parse: accordo a fine riga e accordi consecutivi', () => {
  assert.deepEqual(wordsOf(parse('fine [G]')[0]), [[[null, 'fine']], [['G', '']]])
  assert.deepEqual(wordsOf(parse('[Am][G]via')[0]), [[['Am', '']], [['G', 'via']]])
})

test('setChord aggiunge, sostituisce e toglie', () => {
  const text = 'prima riga\nQuando sei qui'
  const added = setChord(text, 1, 1, 'Am')
  assert.equal(added, 'prima riga\nQuando [Am]sei qui')
  const replaced = setChord(added, 1, 1, 'F#m')
  assert.equal(replaced, 'prima riga\nQuando [F#m]sei qui')
  assert.equal(setChord(replaced, 1, 1, null), text)
})

test('setChord su un accordo a metà parola e su uno isolato', () => {
  assert.equal(setChord('pa[E]reti', 0, 0, 'A', 1), 'pa[A]reti')
  assert.equal(setChord('pa[E]reti', 0, 0, null, 1), 'pareti')
  assert.equal(setChord('pa[E]reti', 0, 0, 'C'), '[C]pa[E]reti')
  assert.equal(setChord('[Am] [G] [F]', 0, 1, null), '[Am] [F]')
  assert.equal(setChord('fine [G]', 0, 1, null), 'fine')
})

test('setChord ignora indici inesistenti e sezioni', () => {
  assert.equal(setChord('ciao', 5, 0, 'A'), 'ciao')
  assert.equal(setChord('ciao', 0, 9, 'A'), 'ciao')
  assert.equal(setChord('[Ritornello]', 0, 0, 'A'), '[Ritornello]')
})

test('stripChords toglie accordi e righe di soli accordi, tiene le sezioni', () => {
  const text = '[Intro]\n[Am] [G]\n\n[Strofa 1]\n[Am]Quando sei [G]qui\npa[E]reti'
  assert.equal(stripChords(text), '[Intro]\n\n[Strofa 1]\nQuando sei qui\npareti')
})

test('hasChords e usedChords', () => {
  assert.equal(hasChords('solo testo\n[Ritornello]'), false)
  assert.equal(hasChords('un [C]accordo'), true)
  assert.deepEqual(usedChords('[Am]a [G]b\n[Am]c [F]d'), ['Am', 'G', 'F'])
})

test('normalizeText converte gli accordi italiani tra quadre senza toccare le sezioni', () => {
  assert.equal(normalizeText('[Lam]Quando [Sol7]sei\n[Ritornello]\n[la la la]'), '[Am]Quando [G7]sei\n[Ritornello]\n[la la la]')
})

test('fromChordSheet porta in linea gli accordi scritti sulla riga sopra', () => {
  const sheet = ['Am      G', 'Quando sei qui', '', 'Lam  Sol', '', 'C', 'ok'].join('\n')
  assert.equal(hasChordSheetLines(sheet), true)
  assert.equal(fromChordSheet(sheet), ['[Am]Quando s[G]ei qui', '', '[Am] [G]', '', '[C]ok'].join('\n'))
})

test('fromChordSheet: accordo oltre la fine della riga, testo normale intatto', () => {
  assert.equal(fromChordSheet('C         G\nciao'), '[C]ciao      [G]')
  const plain = 'la la la\nQuando sei qui\n[Am]già in linea'
  assert.equal(hasChordSheetLines(plain), false)
  assert.equal(fromChordSheet(plain), plain)
})

// ── Più accordi per parola, sillabe, accordi composti (spec chord-syllables) ──

test('parse: srcEnd della parola (testo, accordo in coda, punteggiatura, accordo isolato)', () => {
  const raw = 'Quan[G]do qui,[Am] [F]'
  const [line] = parse(raw)
  assert.deepEqual(
    line.words.map((w) => raw.slice(w.srcStart, w.srcEnd)),
    ['Quan[G]do', 'qui,[Am]', '[F]']
  )
})

test('syllabify: parole italiane comuni', () => {
  const table = {
    amore: 'a|mo|re',
    Quando: 'Quan|do',
    sempre: 'sem|pre',
    pasta: 'pa|sta',
    parte: 'par|te',
    cielo: 'cie|lo',
    pieno: 'pie|no',
    acqua: 'ac|qua',
    bello: 'bel|lo',
    ragno: 'ra|gno',
    figlio: 'fi|glio',
    lascia: 'la|scia',
    poeta: 'po|e|ta',
    strada: 'stra|da',
    aprire: 'a|pri|re',
    canzone: 'can|zo|ne',
    notte: 'not|te',
    cuore: 'cuo|re',
    perché: 'per|ché',
    più: 'più',
    nostalgia: 'no|stal|gia',
    pensiero: 'pen|sie|ro',
    mio: 'mi|o',
    con: 'con',
  }
  for (const [word, expected] of Object.entries(table)) assert.equal(syllabify(word).join('|'), expected, word)
})

test('syllabify: elisioni e punteggiatura restano attaccate', () => {
  assert.deepEqual(syllabify("l'amore"), ["l'a", 'mo', 're'])
  assert.deepEqual(syllabify("dell'altra"), ["dell'al", 'tra'])
  assert.deepEqual(syllabify('(amore,'), ['(a', 'mo', 're,'])
  assert.deepEqual(syllabify('qui,'), ['qui,'])
  assert.deepEqual(syllabify('x2'), ['x2'])
  assert.deepEqual(syllabify('...'), ['...'])
  assert.deepEqual(syllabify(''), [])
})

test('syllabify: la somma delle sillabe è sempre la parola', () => {
  const samples = ['amore', "l'altra", '(oh,', 'night', 'Fm7', 'ÀÈÌ', 'ciao—ciao', '«ciao»', 'a', '!!', 'sch\'a']
  let seed = 7
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const alphabet = "abcdefghilmnopqrstuvz àèìòù'.,-([]"
  for (let i = 0; i < 300; i++) {
    let s = ''
    for (let n = Math.floor(rnd() * 12); n > 0; n--) s += alphabet[Math.floor(rnd() * alphabet.length)]
    samples.push(s)
  }
  for (const w of samples) assert.equal(syllabify(w).join(''), w, JSON.stringify(w))
})

const firstWord = (raw) => parse(raw)[0].words[0]

test('wordSlots: sillabe e fine parola', () => {
  const slots = wordSlots(firstWord('amore'))
  assert.deepEqual(slots.map((s) => [s.offset, s.label, s.end]), [[0, 'a', false], [1, 'mo', false], [3, 're', false], [5, '', true]])
})

test('wordSlots: punteggiatura iniziale esclusa, accordi esistenti riportati', () => {
  assert.deepEqual(wordSlots(firstWord('(amore,')).map((s) => s.offset), [1, 2, 4, 7])
  const slots = wordSlots(firstWord('(a[C]more,'))
  assert.deepEqual(slots.map((s) => s.offset), [1, 2, 4, 7])
  assert.deepEqual(slots.find((s) => s.offset === 2).chords, ['C'])
})

test('wordSlots: un accordo fuori da un confine di sillaba resta un punto in più', () => {
  const slots = wordSlots(firstWord('amo[G]re'))
  assert.deepEqual(slots.map((s) => s.offset), [0, 1, 3, 5])
  assert.deepEqual(slots.find((s) => s.offset === 3).chords, ['G'])
  const odd = wordSlots(firstWord('am[G]ore'))
  assert.deepEqual(odd.map((s) => s.offset), [0, 1, 2, 3, 5])
  assert.deepEqual(odd.find((s) => s.offset === 2).chords, ['G'])
})

test('wordSlots: per lettera, accordo in coda, accordi consecutivi nello stesso punto', () => {
  assert.deepEqual(wordSlots(firstWord('amore'), { byLetter: true }).map((s) => s.offset), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(wordSlots(firstWord('qui[G]')).find((s) => s.end).chords, ['G'])
  assert.deepEqual(wordSlots(firstWord('a[C][G]more')).find((s) => s.offset === 1).chords, ['C', 'G'])
})

test('setChordAt: due accordi su due sillabe, a fine parola, cambio e rimozione', () => {
  let t = 'Quando sei qui con me'
  t = setChordAt(t, 0, 0, 0, 'C')
  t = setChordAt(t, 0, 0, 4, 'G')
  assert.equal(t, '[C]Quan[G]do sei qui con me')
  t = setChordAt(t, 0, 2, 3, 'D')
  assert.equal(t, '[C]Quan[G]do sei qui[D] con me')
  t = setChordAt(t, 0, 0, 4, 'Em')
  assert.equal(t, '[C]Quan[Em]do sei qui[D] con me')
  t = setChordAt(t, 0, 0, 0, null)
  assert.equal(t, 'Quan[Em]do sei qui[D] con me')
  t = setChordAt(t, 0, 2, 3, null)
  assert.equal(t, 'Quan[Em]do sei qui con me')
})

test('setChordAt: il resto della riga non cambia (spazi, accordi isolati, [x2], altre righe)', () => {
  const t = 'prima\n[Am]  canta  [x2]   a[F]mo[G]re  [C] fine'
  assert.equal(setChordAt(t, 1, 3, 2, 'D'), 'prima\n[Am]  canta  [x2]   a[F]m[D]o[G]re  [C] fine')
  assert.equal(setChordAt(t, 1, 3, 3, 'D'), 'prima\n[Am]  canta  [x2]   a[F]mo[D]re  [C] fine')
  assert.equal(setChordAt(t, 1, 3, 1, null), 'prima\n[Am]  canta  [x2]   amo[G]re  [C] fine')
})

test('setChordAt: ignora indici e posizioni inesistenti e gli accordi isolati', () => {
  assert.equal(setChordAt('ciao', 3, 0, 0, 'A'), 'ciao')
  assert.equal(setChordAt('ciao', 0, 4, 0, 'A'), 'ciao')
  assert.equal(setChordAt('ciao', 0, 0, 9, 'A'), 'ciao')
  assert.equal(setChordAt('[Am] x', 0, 0, 0, 'G'), '[Am] x')
  assert.equal(setChordAt('[Ritornello]', 0, 0, 0, 'A'), '[Ritornello]')
})

test('setWordChords: più accordi nello stesso punto si sostituiscono con la mappa data', () => {
  assert.equal(setWordChords('a[C][G]more', 0, 0, new Map([[1, ['Am']]])), 'a[Am]more')
  assert.equal(setWordChords('a[C][G]more', 0, 0, new Map([[1, ['C', 'G']], [5, ['D']]])), 'a[C][G]more[D]')
})

test('needsHyphen: solo se l\'accordo è più largo del testo e la parola continua', () => {
  assert.equal(needsHyphen({ chord: 'Fm7', text: 'a' }, { chord: 'G', text: 'mo' }), true)
  assert.equal(needsHyphen({ chord: 'C', text: 'amo' }, { chord: 'G', text: 're' }), false)
  assert.equal(needsHyphen({ chord: 'Fm7', text: 'a' }, { chord: 'G', text: '' }), false)
  assert.equal(needsHyphen({ chord: 'Fm7', text: 'a' }, undefined), false)
  assert.equal(needsHyphen({ chord: null, text: 'a' }, { chord: 'G', text: 'mo' }), false)
})

test('buildChord: forma abituale del nome', () => {
  const b = (o) => buildChord({ root: 'F', ...o })
  assert.equal(b({ triad: 'm', ext: '7' }), 'Fm7')
  assert.equal(b({ triad: 'm', ext: '7', alts: ['b5'] }), 'Fm7b5')
  assert.equal(b({ triad: 'sus4', ext: '7' }), 'F7sus4')
  assert.equal(b({ triad: 'm', ext: 'maj7' }), 'Fmmaj7')
  assert.equal(b({ ext: '7', alts: ['#9', 'b13'] }), 'F7#9b13')
  assert.equal(b({ alts: ['add11', 'add9'] }), 'Fadd9add11')
  assert.equal(buildChord({ root: 'F', acc: '#', triad: 'm', ext: '7', alts: ['b5'], bass: 'E' }), 'F#m7b5/E')
  assert.equal(buildChord({ root: 'B', acc: 'b', bass: 'D', bassAcc: '#' }), 'Bb/D#')
  assert.equal(buildChord({ root: '' }), null)
})

test('decomposeChord: inverso di buildChord, null fuori schema', () => {
  assert.deepEqual(decomposeChord('Fm7b5'), { root: 'F', acc: '', triad: 'm', ext: '7', alts: ['b5'], bass: '', bassAcc: '' })
  assert.deepEqual(decomposeChord('Cmaj7'), { root: 'C', acc: '', triad: '', ext: 'maj7', alts: [], bass: '', bassAcc: '' })
  assert.equal(decomposeChord('F7sus4').triad, 'sus4')
  assert.equal(decomposeChord('Bb/D#').bassAcc, '#')
  for (const c of ['C6/9', 'Cmin7', 'CM7', 'C7b9b9', 'Csus4m', 'xyz', '', null]) assert.equal(decomposeChord(c), null, String(c))
})

test('buildChord / decomposeChord: ogni combinazione è un accordo valido e fa il giro completo', () => {
  const subsets = [[]]
  for (const a of ALTERATIONS) {
    subsets.push([a])
    for (const b of ALTERATIONS) if (a < b) subsets.push([a, b])
  }
  let n = 0
  for (const [root, acc] of [['C', ''], ['F', '#'], ['B', 'b']]) {
    for (const triad of TRIADS) {
      for (const ext of EXTENSIONS) {
        for (const alts of subsets) {
          const chord = buildChord({ root, acc, triad, ext, alts, bass: 'E', bassAcc: 'b' })
          assert.ok(isChord(chord), chord)
          assert.equal(buildChord(decomposeChord(chord)), chord, chord)
          n++
        }
      }
    }
  }
  assert.ok(n > 1000)
})
