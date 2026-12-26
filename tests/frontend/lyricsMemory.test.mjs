// Test della modalità «Memoria». Esecuzione: node --test tests/frontend/lyricsMemory.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../../frontend/src/lib/chordpro.js'
import { sungLines } from '../../frontend/src/lib/lyricsTiming.js'
import {
  chordTail, cueAt, cueBlocks, cueKeyMap, cueLines, cueMask, cueReducer, cueText, maskLine, readCuePref, readMemoryPref,
} from '../../frontend/src/lib/lyricsMemory.js'

const line = (s) => parse(s)[0]
const show = (mask) =>
  mask.map((w) => w.flat().map((p) => (p.hidden ? '_'.repeat(p.text.length) : p.text)).join('')).filter(Boolean).join(' ')
const TEXT = 'Quando sei qui con me'

test('livelli 0, 2, 3, 4', () => {
  const l = line(TEXT)
  assert.equal(show(maskLine(l, 0)), TEXT)
  assert.equal(show(maskLine(l, 2)), 'Q_____ s__ q__ c__ m_')
  assert.equal(show(maskLine(l, 3)), 'Quando ___ ___ ___ __')
  assert.equal(show(maskLine(l, 4)), '______ ___ ___ ___ __')
})

test('livello 1: ~40% delle parole, stabile a parità di seed, diverso cambiandolo', () => {
  const l = line('Quando sento questa musica penso sempre alle nostre serate insieme')
  const a = show(maskLine(l, 1, 7, 3))
  assert.equal(a.split(' ').filter((w) => /^_+$/.test(w)).length, 4)
  assert.equal(show(maskLine(l, 1, 7, 3)), a)
  const others = new Set(Array.from({ length: 10 }, (_, s) => show(maskLine(l, 1, s, 3))))
  assert.ok(others.size > 3)
})

test('livello 1: almeno una parola con due, nessuna con una; prima le parole lunghe', () => {
  assert.match(show(maskLine(line('Ciao bella'), 1, 1)), /_/)
  assert.equal(show(maskLine(line('Ciao'), 1, 1)), 'Ciao')
  for (let s = 0; s < 20; s++) assert.equal(show(maskLine(line('e tu ridevi'), 1, s)), 'e tu ______')
})

test('accordi a metà parola e isolati: la maschera segue le parti', () => {
  const l = line('[G] a[C]mo[G]re mio')
  for (let level = 0; level <= 4; level++) {
    const m = maskLine(l, level, 5)
    l.words.forEach((w, wi) => w.parts.forEach((p, pi) => assert.equal(m[wi][pi].map((x) => x.text).join(''), p.text)))
  }
  assert.equal(show(maskLine(l, 2)), 'a____ m__')
  assert.equal(show(maskLine(l, 3)), 'amore ___')
})

test('apostrofi, accenti e punteggiatura', () => {
  assert.equal(show(maskLine(line("L'amore, è così!"), 2)), "L'a_____ è c____")
  assert.equal(show(maskLine(line('(Ehi) dimmi'), 2)), '_E___ d____')
})

test('cueMask e cueText: prime parole', () => {
  assert.equal(show(cueMask(line('[Am]Quando sei [G]qui con me'), 3)), 'Quando sei qui ___ __')
  assert.deepEqual(cueText(TEXT, 3), { head: 'Quando sei qui', more: true })
  assert.deepEqual(cueText('Ciao', 3), { head: 'Ciao', more: false })
})

const SONG = `[Intro]
[Am] [G]
[Strofa]
[Am]Prima riga
Seconda riga

[Assolo]
[C] [G]
[F]
[Ritornello]
Terza riga`

test('cueLines: stessi indici di sungLines, con la sezione', () => {
  const c = cueLines(SONG)
  assert.deepEqual(c.map((x) => x.li), sungLines(SONG).map((x) => x.li))
  assert.deepEqual(c.map((x) => x.section), ['Strofa', 'Strofa', 'Ritornello'])
  assert.equal(cueLines('Solo testo')[0].section, null)
})

test('chordTail: introduzione e righe di soli accordi, col loro titolo', () => {
  assert.deepEqual(chordTail(SONG), { intro: [0, 1], after: [[], [6, 7, 8], []] })
  assert.deepEqual(chordTail('Solo testo'), { intro: [], after: [[]] })
})

test('cueAt: anticipo, righe ravvicinate, fine', () => {
  const t = [5000, 10000, 11000, 15000]
  assert.deepEqual(cueAt(0, t, 2000), { index: -1, singing: -1, waitMs: null })
  assert.equal(cueAt(2999, t, 2000).index, -1)
  assert.equal(cueAt(3000, t, 2000).index, 0)
  assert.equal(cueAt(7999, t, 2000).index, 0)
  assert.equal(cueAt(8000, t, 2000).index, 1)
  assert.equal(cueAt(9999, t, 2000).index, 1)
  assert.deepEqual(cueAt(10000, t, 2000), { index: 2, singing: 1, waitMs: null })
  assert.equal(cueAt(99999, t, 2000).index, 3)
  // Nessuna riga saltata
  const seen = new Set()
  for (let ms = 0; ms < 16000; ms += 16) seen.add(cueAt(ms, t, 4000).index)
  assert.deepEqual([...seen], [-1, 0, 1, 2, 3])
})

test('cueAt: conto alla rovescia solo nelle pause lunghe, intro compresa', () => {
  const t = [12000, 16000, 30000]
  assert.equal(cueAt(2000, t, 2000).waitMs, 10000)
  assert.equal(cueAt(13000, t, 2000).waitMs, null)
  assert.equal(cueAt(20000, t, 2000).waitMs, 10000)
})

test('cueBlocks: a tempo', () => {
  const b = (o) => cueBlocks({ auto: true, count: 5, ...o }).map((x) => `${x.i}${x.role[0]}${x.full ? '!' : ''}`).join(' ')
  assert.equal(b({ index: -1, singing: -1 }), '')
  assert.equal(b({ index: -1, singing: -1, rescue: 0 }), '0n!')
  assert.equal(b({ index: 1, singing: 1 }), '1c')
  assert.equal(b({ index: 2, singing: 1 }), '2n')
  assert.equal(b({ index: 2, singing: 1, chords: true }), '1c 2n')
  assert.equal(b({ index: 2, singing: 1, rescue: 2 }), '1c! 2n!')
  // Soccorso chiesto sulla riga 1: resta intera anche quando compare l'attacco della 2
  assert.equal(b({ index: 2, singing: 1, rescue: 1 }), '1c! 2n')
  assert.equal(b({ index: 4, singing: 4, ended: true }), '')
})

test('cueBlocks: a mano', () => {
  const b = (o) => cueBlocks({ auto: false, count: 2, ...o }).map((x) => `${x.i}${x.role[0]}${x.full ? '!' : ''}`).join(' ')
  assert.equal(b({ index: 0 }), '0c')
  assert.equal(b({ index: 0, chords: true, rescue: 0 }), '0c! 1n')
  assert.equal(b({ index: 1, chords: true }), '1c')
  assert.equal(b({ index: 2 }), '')
})

test('cueReducer: avanti, soccorso, indietro, fine', () => {
  const r = (s, type, i) => cueReducer(s, { type, i }, 3)
  let s = { index: 1, rescue: false }
  s = r(s, 'back')
  assert.deepEqual(s, { index: 1, rescue: true })
  assert.deepEqual(r(s, 'back'), { index: 0, rescue: false })
  assert.deepEqual(r(s, 'next'), { index: 2, rescue: false })
  assert.deepEqual(r(s, 'toggleRescue'), { index: 1, rescue: false })
  const end = r({ index: 2, rescue: true }, 'next')
  assert.deepEqual(end, { index: 3, rescue: false })
  assert.deepEqual(r(end, 'next'), end)
  assert.deepEqual(r(end, 'toggleRescue'), end)
  assert.deepEqual(r(end, 'back'), { index: 2, rescue: false })
  assert.deepEqual(r({ index: 0, rescue: true }, 'back'), { index: 0, rescue: false })
  assert.deepEqual(r({ index: 1, rescue: true }, 'goto', 1), { index: 1, rescue: true })
  assert.deepEqual(r({ index: 1, rescue: true }, 'goto', 2), { index: 2, rescue: false })
})

test('cueKeyMap', () => {
  assert.equal(cueKeyMap(true, 'PageDown'), 'fwd')
  assert.equal(cueKeyMap(false, 'ArrowLeft'), 'back')
  assert.equal(cueKeyMap(true, ' '), 'main')
  assert.equal(cueKeyMap(true, 'ArrowUp'), 'faster')
  assert.equal(cueKeyMap(false, 'ArrowUp'), 'none')
  assert.equal(cueKeyMap(true, 'a'), null)
})

test('preferenze: valori assenti, rovinati o fuori limite → predefiniti, campo per campo', () => {
  const def = { view: 'text', level: 1, advance: 'auto' }
  for (const raw of [null, '', 'xx', 'null', '3', '{"view":"boh","level":9}']) assert.deepEqual(readMemoryPref(raw), def)
  assert.deepEqual(readMemoryPref('{"view":"cue","level":-1,"advance":"manual"}'), { view: 'cue', level: 1, advance: 'manual' })
  const cue = { words: 3, lead: 2000, font: 44, chords: null, chordFont: 28 }
  for (const raw of [null, '[]', '{"words":99,"chords":"sì"}']) assert.deepEqual(readCuePref(raw), cue)
  assert.deepEqual(readCuePref('{"words":2,"chords":false}'), { ...cue, words: 2, chords: false })
})
