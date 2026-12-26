// Riepiloghi testuali mostrati sulla riga dei pannelli richiusi.

/** Pannello "Ascolto" del player: volume, conteggio, volume base, latenza. */
export function summarizeListening({ volume, countIn, baseVolume = null, offsetMs = 0 }) {
  const parts = [`Volume ${Math.round(volume * 100)}%`]
  parts.push(countIn ? 'conteggio attivo' : 'conteggio spento')
  // baseVolume: un numero (una base) o i volumi di tutti i livelli della catena
  const bases = Array.isArray(baseVolume) ? baseVolume : baseVolume !== null && baseVolume !== undefined ? [baseVolume] : []
  if (bases.length === 1) parts.push(`base ${Math.round(bases[0] * 100)}%`)
  else if (bases.length > 1) parts.push(`basi ${bases.map((v) => `${Math.round(v * 100)}%`).join('/')}`)
  if (offsetMs) parts.push(`latenza ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`)
  return parts.join(' · ')
}

/** Pannello "Tempo" della registrazione. */
export function summarizeTempo({ bpm, countIn, metronome }) {
  return `${bpm} BPM · conteggio ${countIn ? 'sì' : 'no'} · metronomo ${metronome ? 'sì' : 'no'}`
}
