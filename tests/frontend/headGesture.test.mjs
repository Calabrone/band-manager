// Test dei gesti con la testa. Esecuzione: node --test tests/frontend/headGesture.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { SENSITIVITY, createGestureDetector, rollFromEyes } from '../../frontend/src/lib/headGesture.js'

/** Fa scorrere un roll costante per `ms` a 15 fps; restituisce i comandi e l'ultimo stato. */
function feed(det, roll, ms, t0, fps = 15) {
  const step = 1000 / fps
  const commands = []
  let last
  let t = t0
  for (; t < t0 + ms; t += step) {
    last = det.update(typeof roll === 'function' ? roll(t) : roll, t)
    if (last.command) commands.push({ t: Math.round(t - t0), c: last.command, repeat: last.repeat === true })
  }
  return { commands, last, t }
}

function calibrated(neutral = 0, opts) {
  const det = createGestureDetector(opts)
  const { t, last } = feed(det, neutral, 1100, 0)
  assert.equal(last.phase, 'idle')
  return { det, t }
}

test('rollFromEyes: orizzontale 0°, inclinata, ordine dei punti indifferente', () => {
  assert.equal(rollFromEyes({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }), 0)
  const r = rollFromEyes({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.6 })
  assert.ok(Math.abs(r - 26.565) < 0.01)
  assert.equal(rollFromEyes({ x: 0.6, y: 0.6 }, { x: 0.4, y: 0.5 }), r)
  assert.equal(rollFromEyes(null, { x: 0, y: 0 }), null)
})

test('calibrazione: nel primo secondo nessun comando, poi la testa storta abituale è il neutro', () => {
  const det = createGestureDetector()
  const a = feed(det, 30, 900, 0)
  assert.equal(a.last.phase, 'calibrating')
  assert.equal(a.commands.length, 0)
  const { t } = feed(det, 30, 300, a.t)
  // 30° è il neutro: restarci non dà comandi
  assert.equal(feed(det, 30, 2000, t).commands.length, 0)
})

test('inclinazione oltre soglia tenuta 0,4 s: un comando; prima della tenuta nessuno', () => {
  const { det, t } = calibrated()
  const short = feed(det, 25, 300, t)
  assert.equal(short.commands.length, 0)
  assert.equal(short.last.phase, 'charging')
  assert.ok(short.last.progress > 0 && short.last.progress < 1)
  const back = feed(det, 0, 500, short.t)
  assert.equal(back.commands.length, 0)
  // la media mobile supera la soglia in ~2 fotogrammi, poi servono 0,4 s di tenuta
  const ok = feed(det, 25, 650, back.t)
  assert.equal(ok.commands.length, 1)
  assert.equal(ok.commands[0].c, 'fwd')
  assert.ok(ok.commands[0].t >= 400 && ok.commands[0].t < 600, String(ok.commands[0].t))
})

test('sinistra = indietro; sign -1 inverte', () => {
  const { det, t } = calibrated()
  assert.deepEqual(feed(det, -25, 650, t).commands.map((c) => c.c), ['back'])
  const inv = calibrated(0, { sign: -1 })
  assert.deepEqual(feed(inv.det, -25, 650, inv.t).commands.map((c) => c.c), ['fwd'])
})

test('tenendo l\'inclinazione il comando si ripete ogni 0,6 s', () => {
  const { det, t } = calibrated()
  const r = feed(det, 25, 2000, t)
  // primo a ~0,4-0,5 s (media mobile + tenuta), poi ogni 0,6 s
  assert.equal(r.commands.length, 3, JSON.stringify(r.commands))
  assert.deepEqual(r.commands.map((c) => c.repeat), [false, true, true])
  assert.ok(r.commands[1].t - r.commands[0].t >= 600)
})

test('nuovo gesto solo dopo il ritorno al neutro', () => {
  const { det, t } = calibrated()
  const a = feed(det, 25, 700, t)
  assert.equal(a.commands.length, 1)
  // scende sotto soglia ma non a metà: niente riarmo, niente comandi
  const b = feed(det, 12, 600, a.t)
  assert.equal(b.commands.length, 0)
  assert.equal(b.last.phase, 'fired')
  const c = feed(det, 25, 300, b.t)
  assert.equal(c.commands.length, 0)
  // torna al neutro, poi nuovo gesto
  const d = feed(det, 0, 400, c.t)
  assert.equal(d.last.phase, 'idle')
  assert.equal(feed(det, 25, 650, d.t).commands.length, 1)
})

test('movimenti a tempo sotto soglia o troppo brevi non danno comandi', () => {
  const { det, t } = calibrated()
  // testa che ondeggia ±12° a 2 Hz per 10 s (sotto la soglia media di 16°)
  const sway = feed(det, (ms) => 12 * Math.sin((2 * Math.PI * 2 * ms) / 1000), 10000, t)
  assert.equal(sway.commands.length, 0)
  // colpi rapidi oltre soglia (0,2 s) a ritmo di 1 al secondo
  const jerks = feed(det, (ms) => (Math.floor(ms / 200) % 5 === 0 ? 30 : 0), 10000, sway.t)
  assert.equal(jerks.commands.length, 0)
})

test('sensibilità: con soglia alta lo stesso angolo non basta', () => {
  const { det, t } = calibrated(0, { thresholdDeg: SENSITIVITY.bassa })
  assert.equal(feed(det, 18, 1000, t).commands.length, 0)
  det.setThreshold(SENSITIVITY.alta)
  const r = feed(det, 18, 1000, t + 1000)
  assert.ok(r.commands.length >= 1)
})

test('faccia persa: stato noface e carica azzerata', () => {
  const { det, t } = calibrated()
  const a = feed(det, 25, 300, t)
  assert.equal(a.last.phase, 'charging')
  const lost = feed(det, null, 700, a.t)
  assert.equal(lost.last.phase, 'noface')
  // ritorna oltre soglia: la tenuta riparte da zero
  const b = feed(det, 25, 300, lost.t)
  assert.equal(b.commands.length, 0)
})

test('ricalibra: nuovo neutro', () => {
  const { det, t } = calibrated()
  det.recalibrate()
  const c = feed(det, 25, 1100, t)
  assert.equal(c.commands.length, 0)
  assert.equal(feed(det, 25, 2000, c.t).commands.length, 0)
  assert.equal(feed(det, 0, 1000, c.t + 2000).commands.map((x) => x.c)[0], 'back')
})
