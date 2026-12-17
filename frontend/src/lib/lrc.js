// Formato LRC (testi sincronizzati): righe "[mm:ss.xx] testo". Logica pura, testata con node --test.

const TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const META = /^\[([a-z#]+):([^\]]*)\]\s*$/i

function tagMs(min, sec, frac) {
  let ms = 0
  if (frac) ms = frac.length === 1 ? Number(frac) * 100 : frac.length === 2 ? Number(frac) * 10 : Number(frac)
  return Number(min) * 60000 + Number(sec) * 1000 + ms
}

/**
 * Righe con tempo, in ordine: [{ t, text }]. Più tag sulla stessa riga la ripetono; [offset:±ms]
 * sposta tutto (positivo = prima, come da formato); gli altri metadati ([ar:], [ti:]…) si ignorano.
 * Le righe vuote con tempo restano (text '') e indicano una pausa.
 */
export function parseLrc(text) {
  let offset = 0
  const out = []
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const times = []
    TAG.lastIndex = 0
    let m
    let end = 0
    while ((m = TAG.exec(line)) && m.index === end) {
      times.push(tagMs(m[1], m[2], m[3]))
      end = TAG.lastIndex
    }
    if (times.length === 0) {
      const meta = META.exec(line)
      if (meta && meta[1].toLowerCase() === 'offset') {
        const n = Number(meta[2].trim())
        if (Number.isFinite(n)) offset = n
      }
      continue
    }
    const body = line.slice(end).trim()
    for (const t of times) out.push({ t, text: body })
  }
  return out
    .map((l) => ({ t: Math.max(0, l.t - offset), text: l.text }))
    .sort((a, b) => a.t - b.t)
}
