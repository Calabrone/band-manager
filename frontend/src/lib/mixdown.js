// Mix di una catena di sovraincisioni e codifica WAV (spec overdub-download, design §3).
// Funzioni pure su Float32Array, senza Web Audio: testate con node --test.

/** Intervallo del mix (ms): il taglio dell'autore se valido, altrimenti tutto il contenuto (end null = durata ignota). */
export function mixRange(take) {
  const a = take?.trim_start_ms
  const b = take?.trim_end_ms
  if (Number.isInteger(a) && Number.isInteger(b) && b > a) return { start: a, end: b }
  return { start: 0, end: Number.isInteger(take?.duration_ms) && take.duration_ms > 0 ? take.duration_ms : null }
}

/** Etichetta di un livello della catena: 0 = contenuto aperto. */
export function levelLabel(k) {
  if (k === 0) return 'Questo contenuto'
  if (k === 1) return 'Base'
  if (k === 2) return 'Base della base'
  return `Base (livello ${k})`
}

const ms2s = (ms, sr) => Math.round((ms * sr) / 1000)

/**
 * Somma i livelli secondo i segmenti di `chainSegments`.
 *  tracks[k]   = canali (Float32Array[]) del livello k, o null se non entra nel mix
 *  segments[k] = [{ at, from, dur }] in ms; gains[k] = volume 0…1
 * Uscita stereo se almeno un livello usato è stereo (un mono finisce su entrambi i canali), altrimenti mono.
 * Ritorna { channels, peak }.
 */
export function mixChannels({ tracks, segments, gains, sampleRate, startMs, endMs }) {
  const used = tracks.map((t, k) => (t && t.length && (gains[k] ?? 1) > 0 ? k : -1)).filter((k) => k >= 0)
  const outCount = used.some((k) => tracks[k].length > 1) ? 2 : 1
  const length = Math.max(0, ms2s(endMs - startMs, sampleRate))
  const channels = Array.from({ length: outCount }, () => new Float32Array(length))
  for (const k of used) {
    const src = tracks[k]
    const gain = gains[k] ?? 1
    const srcLen = src[0].length
    for (const seg of segments[k] || []) {
      const d0 = ms2s(seg.at - startMs, sampleRate)
      const d1 = ms2s(seg.at + seg.dur - startMs, sampleRate)
      const s0 = ms2s(seg.from, sampleRate)
      const from = Math.max(d0, 0, d0 - s0) // niente campioni prima del file o prima del mix
      const to = Math.min(d1, length, d0 + (srcLen - s0))
      for (let c = 0; c < outCount; c++) {
        const s = src[Math.min(c, src.length - 1)]
        const dst = channels[c]
        for (let i = from; i < to; i++) dst[i] += gain * s[s0 + (i - d0)]
      }
    }
  }
  let peak = 0
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i])
      if (v > peak) peak = v
    }
  }
  return { channels, peak }
}

/** Se il picco supera il fondo scala abbassa tutto in proporzione (picco a 0,98); altrimenti lascia com'è. */
export function normalize(channels, peak) {
  if (!(peak > 1)) return channels
  const f = 0.98 / peak
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= f
  return channels
}

/** WAV PCM 16 bit little endian, canali interlacciati. */
export function encodeWav(channels, sampleRate) {
  const n = channels.length
  const frames = n ? channels[0].length : 0
  const dataBytes = frames * n * 2
  const buf = new ArrayBuffer(44 + dataBytes)
  const v = new DataView(buf)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF')
  v.setUint32(4, 36 + dataBytes, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, n, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * n * 2, true)
  v.setUint16(32, n * 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, dataBytes, true)
  let o = 44
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < n; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i]))
      v.setInt16(o, Math.round(x * 32767), true)
      o += 2
    }
  }
  return new Uint8Array(buf)
}

/** Nome del file del mix: «<titolo> - completa.wav», senza caratteri non validi nei nomi di file. */
export function wavFileName(title) {
  // eslint-disable-next-line no-control-regex
  const clean = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'registrazione'
  return `${clean} - completa.wav`
}
