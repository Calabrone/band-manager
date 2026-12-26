// Catena di sovraincisioni: allineamento a più livelli, mix e WAV (spec overdub-download)
import test from 'node:test'
import assert from 'node:assert/strict'
import { baseTimeFor, chainSegments, chainTimeFor, levelParams } from '../../frontend/src/lib/sync.js'
import { encodeWav, levelLabel, mixChannels, mixRange, normalize, wavFileName } from '../../frontend/src/lib/mixdown.js'

const P = (o = {}) => levelParams(o)

// ── levelParams / chainTimeFor ──

test('levelParams: campi di allineamento, override dell\'offset, valori mancanti a null', () => {
  assert.deepEqual(levelParams({ sync_ms: 800, offset_ms: 30, base_start_ms: 0, title: 'x' }), {
    sync_ms: 800, offset_ms: 30, base_start_ms: 0, base_loop_start_ms: null, base_loop_end_ms: null,
  })
  assert.equal(levelParams({ offset_ms: 30 }, -15).offset_ms, -15)
  assert.equal(levelParams({ offset_ms: 30 }, undefined).offset_ms, 30)
  assert.equal(levelParams(null).sync_ms, null)
})

test('chainTimeFor: livello 0 = identità, livello 1 = baseTimeFor', () => {
  const p = [P({ sync_ms: 500, offset_ms: 20, base_start_ms: 1000 })]
  assert.equal(chainTimeFor(1234, p, 0), 1234)
  for (const t of [0, 400, 520, 521, 3000]) assert.equal(chainTimeFor(t, p, 1), baseTimeFor(t, p[0]))
})

test('chainTimeFor: tre livelli con partenze ritardate e null intermedio', () => {
  const p = [P({ sync_ms: 1000 }), P({ sync_ms: 500, base_start_ms: 200 })]
  assert.equal(chainTimeFor(900, p, 2), null) // il livello 1 non è partito
  assert.equal(chainTimeFor(1200, p, 2), null) // livello 1 a 200 < 500: il 2 non è partito
  assert.equal(chainTimeFor(1500, p, 1), 500)
  assert.equal(chainTimeFor(1500, p, 2), 200)
  assert.equal(chainTimeFor(2500, p, 2), 1200)
})

test('chainTimeFor: loop al livello 1 e al livello 2', () => {
  const p = [
    P({ sync_ms: 0, base_start_ms: 0, base_loop_start_ms: 1000, base_loop_end_ms: 3000 }),
    P({ sync_ms: 0, base_start_ms: 0, base_loop_start_ms: 0, base_loop_end_ms: 500 }),
  ]
  assert.equal(chainTimeFor(3500, p, 1), 1500)
  assert.equal(chainTimeFor(3500, p, 2), 0) // 1500 nel loop 0–500 → 0
  assert.equal(chainTimeFor(3700, p, 2), 200)
})

// ── chainSegments ──

const sum = (segs) => segs.reduce((s, x) => s + x.dur, 0)

/** Verifica che i segmenti di ogni livello coincidano con chainTimeFor campionato ogni `step` ms. */
function checkAgainstSampling(start, end, params, step = 7) {
  const levels = chainSegments(start, end, params)
  assert.equal(levels.length, params.length + 1)
  for (let k = 0; k <= params.length; k++) {
    for (let t = start; t < end; t += step) {
      const want = chainTimeFor(t, params, k)
      const seg = levels[k].find((s) => t >= s.at && t < s.at + s.dur)
      if (want === null) assert.equal(seg, undefined, `livello ${k} a ${t}: atteso silenzio`)
      else {
        assert.ok(seg, `livello ${k} a ${t}: manca il segmento (atteso ${want})`)
        assert.ok(Math.abs(seg.from + (t - seg.at) - want) < 1e-6, `livello ${k} a ${t}`)
      }
    }
    // i segmenti non si sovrappongono e sono in ordine
    for (let i = 1; i < levels[k].length; i++) {
      assert.ok(levels[k][i].at >= levels[k][i - 1].at + levels[k][i - 1].dur - 1e-9)
    }
  }
  return levels
}

test('chainSegments: livello 0 identità, intervallo vuoto', () => {
  assert.deepEqual(chainSegments(100, 900, []), [[{ at: 100, from: 100, dur: 800 }]])
  assert.deepEqual(chainSegments(500, 500, [P()]), [[], []])
})

test('chainSegments: base senza loop con partenza ritardata', () => {
  const lv = checkAgainstSampling(0, 5000, [P({ sync_ms: 1200, offset_ms: -200, base_start_ms: 300 })])
  assert.deepEqual(lv[1], [{ at: 1000, from: 300, dur: 4000 }])
})

test('chainSegments: taglio dopo la partenza della base', () => {
  const lv = chainSegments(2000, 3000, [P({ sync_ms: 1000 })])
  assert.deepEqual(lv[1], [{ at: 2000, from: 1000, dur: 1000 }])
})

test('chainSegments: loop della base (somma delle durate e ripetizioni)', () => {
  const p = [P({ sync_ms: 500, base_start_ms: 0, base_loop_start_ms: 1000, base_loop_end_ms: 2000 })]
  const lv = checkAgainstSampling(0, 6000, p)
  assert.equal(sum(lv[1]), 5500)
  assert.deepEqual(lv[1].slice(0, 3), [
    { at: 500, from: 0, dur: 2000 },
    { at: 2500, from: 1000, dur: 1000 },
    { at: 3500, from: 1000, dur: 1000 },
  ])
})

test('chainSegments: base partita da dentro il loop e da dopo la fine del loop', () => {
  checkAgainstSampling(0, 7000, [P({ base_start_ms: 1500, base_loop_start_ms: 1000, base_loop_end_ms: 2000 })])
  checkAgainstSampling(0, 7000, [P({ base_start_ms: 2600, base_loop_start_ms: 1000, base_loop_end_ms: 2000 })])
})

test('chainSegments: tre livelli con loop annidati e offset negativo', () => {
  const params = [
    P({ sync_ms: 300, offset_ms: -40, base_start_ms: 100, base_loop_start_ms: 500, base_loop_end_ms: 2300 }),
    P({ sync_ms: 700, offset_ms: 25, base_start_ms: 0, base_loop_start_ms: 200, base_loop_end_ms: 900 }),
    P({ sync_ms: 150, base_start_ms: 50 }),
  ]
  const lv = checkAgainstSampling(0, 12000, params, 3)
  assert.ok(lv[3].length > 1)
})

// ── mixChannels / normalize ──

const f32 = (arr) => Float32Array.from(arr)

test('mixChannels: somma due livelli allineati con i guadagni (sr 1000: 1 campione = 1 ms)', () => {
  const tracks = [[f32([1, 1, 1, 1, 1, 1])], [f32([0.5, 0.5, 0.5, 0.5])]]
  const segments = chainSegments(0, 6, [P({ sync_ms: 2 })])
  const { channels, peak } = mixChannels({ tracks, segments, gains: [0.5, 1], sampleRate: 1000, startMs: 0, endMs: 6 })
  assert.equal(channels.length, 1)
  assert.deepEqual([...channels[0]], [0.5, 0.5, 1, 1, 1, 1])
  assert.equal(peak, 1)
})

test('mixChannels: taglio iniziale, fine del file della base, guadagno 0', () => {
  const tracks = [[f32([0, 0, 0, 0, 0, 0, 0, 0])], [f32([0.25, 0.25])], [f32([9, 9, 9, 9, 9, 9, 9, 9])]]
  const params = [P({ sync_ms: 0 }), P({ sync_ms: 0 })]
  const segments = chainSegments(2, 8, params)
  const { channels } = mixChannels({ tracks, segments, gains: [1, 1, 0], sampleRate: 1000, startMs: 2, endMs: 8 })
  // la base dura 2 ms: dal ms 2 del contenuto è già finita; il livello 2 a volume 0 non entra
  assert.deepEqual([...channels[0]], [0, 0, 0, 0, 0, 0])
})

test('mixChannels: un livello mono finisce su entrambi i canali di un mix stereo', () => {
  const tracks = [[f32([0.1, 0.1]), f32([0.2, 0.2])], [f32([0.5, 0.5])]]
  const segments = chainSegments(0, 2, [P()])
  const { channels } = mixChannels({ tracks, segments, gains: [1, 1], sampleRate: 1000, startMs: 0, endMs: 2 })
  assert.equal(channels.length, 2)
  assert.ok(Math.abs(channels[0][0] - 0.6) < 1e-6 && Math.abs(channels[1][1] - 0.7) < 1e-6)
})

test('mixChannels: loop della base ripetuto senza buchi', () => {
  const tracks = [[new Float32Array(10)], [f32([1, 2, 3, 4])]]
  const segments = chainSegments(0, 10, [P({ base_loop_start_ms: 1, base_loop_end_ms: 3 })])
  const { channels } = mixChannels({ tracks, segments, gains: [1, 1], sampleRate: 1000, startMs: 0, endMs: 10 })
  assert.deepEqual([...channels[0]], [1, 2, 3, 2, 3, 2, 3, 2, 3, 2])
})

test('normalize: abbassa solo se il picco supera 1', () => {
  const a = [f32([0.5, -0.5])]
  assert.deepEqual([...normalize(a, 0.5)[0]], [0.5, -0.5])
  const b = [f32([2, -1])]
  normalize(b, 2)
  assert.ok(Math.abs(b[0][0] - 0.98) < 1e-6 && Math.abs(b[0][1] + 0.49) < 1e-6)
})

// ── encodeWav ──

test('encodeWav: intestazione RIFF/WAVE PCM 16 bit e campioni interlacciati', () => {
  const wav = encodeWav([f32([0, 1, -1]), f32([0.5, 2, -2])], 44100)
  const v = new DataView(wav.buffer)
  const s = (o, n) => String.fromCharCode(...wav.slice(o, o + n))
  assert.equal(s(0, 4), 'RIFF')
  assert.equal(s(8, 4), 'WAVE')
  assert.equal(s(12, 4), 'fmt ')
  assert.equal(s(36, 4), 'data')
  assert.equal(wav.length, 44 + 3 * 2 * 2)
  assert.equal(v.getUint32(4, true), wav.length - 8)
  assert.equal(v.getUint16(20, true), 1)
  assert.equal(v.getUint16(22, true), 2)
  assert.equal(v.getUint32(24, true), 44100)
  assert.equal(v.getUint32(28, true), 44100 * 4)
  assert.equal(v.getUint16(32, true), 4)
  assert.equal(v.getUint16(34, true), 16)
  assert.equal(v.getUint32(40, true), 12)
  const samples = [0, 1, 2, 3, 4, 5].map((i) => v.getInt16(44 + i * 2, true))
  assert.deepEqual(samples, [0, 16384, 32767, 32767, -32767, -32767])
})

test('encodeWav: mono vuoto', () => {
  const wav = encodeWav([new Float32Array(0)], 48000)
  assert.equal(wav.length, 44)
  assert.equal(new DataView(wav.buffer).getUint16(22, true), 1)
})

// ── mixRange / wavFileName / levelLabel ──

test('mixRange: taglio dell\'autore, altrimenti tutto il contenuto', () => {
  assert.deepEqual(mixRange({ trim_start_ms: 1000, trim_end_ms: 5000, duration_ms: 9000 }), { start: 1000, end: 5000 })
  assert.deepEqual(mixRange({ trim_start_ms: null, trim_end_ms: null, duration_ms: 9000 }), { start: 0, end: 9000 })
  assert.deepEqual(mixRange({ trim_start_ms: 5000, trim_end_ms: 1000, duration_ms: 9000 }), { start: 0, end: 9000 })
  assert.deepEqual(mixRange({ duration_ms: null }), { start: 0, end: null })
})

test('wavFileName: caratteri non validi sostituiti, titolo vuoto', () => {
  assert.equal(wavFileName('Basso: prova 2/3'), 'Basso_ prova 2_3 - completa.wav')
  assert.equal(wavFileName('  '), 'registrazione - completa.wav')
  assert.equal(wavFileName('a"b<c>|d?*\\'), 'a_b_c__d___ - completa.wav')
})

test('levelLabel', () => {
  assert.deepEqual([0, 1, 2, 3, 5].map(levelLabel), ['Questo contenuto', 'Base', 'Base della base', 'Base (livello 3)', 'Base (livello 5)'])
})
