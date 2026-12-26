// Traccia completa di una sovraincisione: scarica e decodifica tutti i livelli, li mixa e salva un WAV
// (spec overdub-download, design §4). Tutto nel browser: nessun upload.
import { BUFFER_MAX_BYTES, getAudioContext, loadBuffer } from './engines'
import { chainSegments, levelParams } from './sync'
import { encodeWav, mixChannels, mixRange, normalize, wavFileName } from './mixdown'

function aborted(signal) {
  if (signal?.aborted) throw new DOMException('Annullato', 'AbortError')
}

const channelsOf = (buf) => Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c))

/**
 * Prepara il WAV della catena di `take` (contenuto aperto + take.chain).
 *  offsetMs = allineamento attuale del player per il contenuto aperto; gains = volumi per livello (0…1).
 *  onProgress({ phase: 'load', done, total } | { phase: 'mix' }). Ritorna { blob, name }.
 */
export async function buildMix({ take, offsetMs, gains, signal, onProgress = () => {} }) {
  const levels = [take, ...(take.chain || [])]
  const active = levels.map((_, k) => (gains[k] ?? 1) > 0)
  for (const [k, l] of levels.entries()) {
    if (active[k] && l.size > BUFFER_MAX_BYTES) {
      throw new Error(`«${l.title}» è troppo grande per creare il mix su questo dispositivo: scarica le tracce singole.`)
    }
  }
  const ctx = getAudioContext()
  const total = active.filter(Boolean).length
  let done = 0
  onProgress({ phase: 'load', done, total })
  const buffers = await Promise.all(levels.map(async (l, k) => {
    if (!active[k]) return null
    let buf
    try {
      buf = await loadBuffer(ctx, l.file_url, { signal })
    } catch (err) {
      if (err?.name === 'AbortError') throw err
      throw new Error(`Non riesco a leggere «${l.title}» su questo dispositivo: scarica le tracce singole.`)
    }
    onProgress({ phase: 'load', done: ++done, total })
    return buf
  }))
  aborted(signal)
  onProgress({ phase: 'mix' })
  // lascia ridisegnare l'avanzamento prima del calcolo
  await new Promise((r) => setTimeout(r, 0))
  aborted(signal)

  const range = mixRange(take)
  const start = range.start
  const end = range.end ?? (buffers[0] ? Math.round(buffers[0].duration * 1000) : 0)
  const params = [levelParams(take, offsetMs), ...(take.chain || []).map((c) => levelParams(c))].slice(0, levels.length - 1)
  const segments = chainSegments(start, end, params)
  const sampleRate = buffers.find(Boolean)?.sampleRate || ctx.sampleRate
  const { channels, peak } = mixChannels({
    tracks: buffers.map((b) => (b ? channelsOf(b) : null)),
    segments,
    gains,
    sampleRate,
    startMs: start,
    endMs: end,
  })
  normalize(channels, peak)
  aborted(signal)
  const wav = encodeWav(channels, sampleRate)
  return { blob: new Blob([wav], { type: 'audio/wav' }), name: wavFileName(take.title) }
}

/** Fa scaricare un Blob con il nome indicato. */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
