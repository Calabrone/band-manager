// Test della sincronizzazione del testo. Esecuzione: node --test tests/frontend/lyricsTiming.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  align,
  clampFactor,
  createClock,
  editorReducer,
  fillTimes,
  formatMs,
  fromLrc,
  initEditor,
  keyMap,
  lineAt,
  lineKey,
  pickSpeed,
  readSpeedPref,
  remap,
  scrollAt,
  similarity,
  sungLines,
  timeAtY,
  toTiming,
} from '../../frontend/src/lib/lyricsTiming.js'

const LYRICS = `[Strofa]
[Am]Quando sei [G]qui con me
questa stanza non ha più pareti

[C] [G] [Am]
[Ritornello]
Il cielo in una stanza
Il cielo in una stanza`

test('lineKey toglie accordi, accenti, punteggiatura e maiuscole', () => {
  assert.equal(lineKey('[Am]Quando sei [G]qui, con ME!'), 'quando sei qui con me')
  assert.equal(lineKey('Più   pareti… già'), 'piu pareti gia')
  assert.equal(lineKey(''), '')
})

test('sungLines: solo righe cantate, indici del parse completo', () => {
  const l = sungLines(LYRICS)
  assert.deepEqual(
    l.map((x) => [x.li, x.key]),
    [
      [1, 'quando sei qui con me'],
      [2, 'questa stanza non ha piu pareti'],
      [6, 'il cielo in una stanza'],
      [7, 'il cielo in una stanza'],
    ]
  )
})

test('similarity: uguali 1, refusi alti, diverse basse', () => {
  assert.equal(similarity('a b c', 'a b c'), 1)
  assert.ok(similarity('quando sei qui con me', 'quando sei qui conme') > 0.55)
  assert.ok(similarity('quando sei qui con me', 'il cielo in una stanza') < 0.3)
  assert.equal(similarity('', 'x'), 0)
})

test('align: identità, righe in più e in meno, ritornelli ripetuti nell ordine', () => {
  assert.deepEqual(align(['a', 'b'], ['a', 'b']), [0, 1])
  const src = ['intro parlata qui', 'quando sei qui con me', 'il cielo in una stanza', 'il cielo in una stanza']
  const dst = ['quando sei qui con me', 'questa stanza non ha piu pareti', 'il cielo in una stanza', 'il cielo in una stanza']
  assert.deepEqual(align(src, dst), [1, null, 2, 3])
  assert.deepEqual(align([], ['a']), [null])
  assert.deepEqual(align(['a'], []), [])
})

test('fromLrc abbina anche con testo diverso', () => {
  const lrc = '[00:10.00]Quando sei qui con me\n[00:14.00]Questa stanza non ha piu\' pareti\n[00:30.00]Il cielo in una stanza\n[00:35.00]Il cielo in una stanza'
  const r = fromLrc(lrc, LYRICS)
  assert.deepEqual(r.times, [10000, 14000, 30000, 35000])
  assert.equal(r.matched, 4)
  assert.equal(r.total, 4)
})

test('toTiming + remap: identità; dopo una modifica le righe uguali tengono il tempo', () => {
  const timing = toTiming(LYRICS, [10000, 14000, 30000, 35000], 'tap')
  assert.equal(timing.lines.length, 4)
  assert.deepEqual(remap(timing, LYRICS), { times: [10000, 14000, 30000, 35000], missing: 0 })
  const edited = LYRICS.replace('questa stanza non ha più pareti', 'una riga del tutto nuova inventata\nun altra riga aggiunta adesso')
  const r = remap(timing, edited)
  assert.deepEqual(r.times, [10000, null, null, 30000, 35000])
  assert.equal(r.missing, 2)
})

test('toTiming: tempi fuori ordine diventano null', () => {
  const t = toTiming(LYRICS, [10000, 5000, 30000, null], 'tap')
  assert.deepEqual(t.lines.map((l) => l.t), [10000, null, 30000, null])
})

test('fillTimes: interpolazione, bordi, nessun tempo', () => {
  assert.deepEqual(fillTimes([null, 10000, null, null, 16000, null]), [7000, 10000, 12000, 14000, 16000, 19000])
  assert.deepEqual(fillTimes([null, 1000]), [0, 1000])
  assert.equal(fillTimes([null, null]), null)
})

test('lineAt e scrollAt: fermo durante la riga, scivola nell ultimo secondo', () => {
  const times = [0, 4000, 10000]
  const tops = [0, 40, 100]
  assert.equal(lineAt(-1, times), -1)
  assert.equal(lineAt(4000, times), 1)
  assert.equal(scrollAt(-500, times, tops), 0)
  assert.equal(scrollAt(2000, times, tops), 0)
  assert.equal(scrollAt(3000, times, tops), 0)
  assert.equal(scrollAt(3500, times, tops), 20)
  assert.equal(scrollAt(4000, times, tops), 40)
  assert.equal(scrollAt(8000, times, tops), 40)
  assert.equal(scrollAt(20000, times, tops), 100)
})

test('timeAtY è l inverso di scrollAt', () => {
  const times = [0, 4000, 10000]
  const tops = [0, 40, 100]
  for (const ms of [3200, 3500, 3900, 9300, 9700]) {
    assert.ok(Math.abs(timeAtY(scrollAt(ms, times, tops), times, tops) - ms) <= 2, String(ms))
  }
  assert.equal(timeAtY(-10, times, tops), 0)
  assert.equal(timeAtY(40, times, tops), 4000)
  assert.equal(timeAtY(500, times, tops), 10000)
})

test('createClock: play, pausa, seek, nudge, fattore senza salti', () => {
  let now = 0
  const c = createClock(() => now)
  assert.equal(c.time(), 0)
  c.play()
  now = 1000
  assert.equal(c.time(), 1000)
  c.nudge(1000)
  assert.equal(c.time(), 2000)
  c.setFactor(1.1)
  assert.equal(c.time(), 2000)
  now = 2000
  assert.equal(Math.round(c.time()), 3100)
  c.pause()
  now = 5000
  assert.equal(Math.round(c.time()), 3100)
  c.seek(-50)
  assert.equal(c.time(), 0)
  assert.equal(clampFactor(1.27), 1.2)
  assert.equal(clampFactor(1.0400000001), 1.04)
})

test('editorReducer: segna, annulla, correggi, sposta tutto', () => {
  let s = initEditor([null, 5000, null])
  s = editorReducer(s, { type: 'mark', t: 1234.4 })
  s = editorReducer(s, { type: 'mark', t: 4000 })
  assert.deepEqual(s.times, [1234, 4000, null])
  assert.equal(s.cursor, 2)
  assert.ok(s.dirty)
  s = editorReducer(s, { type: 'undo' })
  assert.deepEqual(s.times, [1234, 5000, null])
  assert.equal(s.cursor, 1)
  s = editorReducer(s, { type: 'nudge', i: 0, d: -2000 })
  assert.equal(s.times[0], 0)
  s = editorReducer(s, { type: 'nudge', i: 2, d: 100 })
  assert.equal(s.times[2], null)
  s = editorReducer(s, { type: 'shiftAll', d: 100 })
  assert.deepEqual(s.times, [100, 5100, null])
  s = editorReducer(s, { type: 'set', i: 2, t: 9000 })
  assert.deepEqual(s.times, [100, 5100, 9000])
  s = editorReducer({ ...s, cursor: 3 }, { type: 'mark', t: 1 })
  assert.equal(s.cursor, 3)
  s = editorReducer(s, { type: 'clearAll' })
  assert.deepEqual(s.times, [null, null, null])
})

test('keyMap: pedale nelle due modalità', () => {
  assert.equal(keyMap('timed', 'PageDown'), 'fwd')
  assert.equal(keyMap('timed', 'ArrowLeft'), 'back')
  assert.equal(keyMap('timed', 'ArrowUp'), 'faster')
  assert.equal(keyMap('speed', 'PageDown'), 'faster')
  assert.equal(keyMap('speed', 'PageUp'), 'slower')
  assert.equal(keyMap('speed', ' '), 'toggle')
  assert.equal(keyMap('timed', 'Enter'), 'toggle')
  assert.equal(keyMap('timed', 'x'), null)
})

test('velocità condivisa: vecchio formato, più recente vince', () => {
  assert.deepEqual(readSpeedPref('14'), { v: 14, at: 0 })
  assert.deepEqual(readSpeedPref('{"v":20,"at":"2026-01-02T00:00:00Z"}'), { v: 20, at: Date.parse('2026-01-02T00:00:00Z') })
  assert.equal(readSpeedPref('rotto{'), null)
  assert.equal(readSpeedPref(null), null)
  const local = { v: 20, at: Date.parse('2026-01-02T00:00:00Z') }
  assert.equal(pickSpeed(local, 30, '2026-01-01T00:00:00', 14), 20)
  assert.equal(pickSpeed(local, 30, '2026-01-03T00:00:00', 14), 30)
  assert.equal(pickSpeed({ v: 8, at: 0 }, 30, '2026-01-01T00:00:00', 14), 30)
  assert.equal(pickSpeed({ v: 8, at: 0 }, null, null, 14), 8)
  assert.equal(pickSpeed(null, null, null, 14), 14)
})

test('formatMs', () => {
  assert.equal(formatMs(75300), '1:15.3')
  assert.equal(formatMs(0), '0:00.0')
  assert.equal(formatMs(null), '—')
})
