import { useMemo } from 'react'
import { needsHyphen, parse } from '../lib/chordpro'

/** Pezzi visibili e nascosti di una parola: il testo nascosto resta, trasparente, e tiene il suo spazio. */
function Masked({ pieces }) {
  return pieces.map((p, i) =>
    p.hidden ? (
      <span key={i} data-masked aria-hidden className="text-transparent border-b-2 border-dashed border-gray-600">
        {p.text}
      </span>
    ) : (
      <span key={i}>{p.text}</span>
    )
  )
}

/**
 * Una riga di parse(): vuota, titolo di sezione o parole con gli accordi sopra. mask = maschera di
 * lyricsMemory.js (null = riga intera); state = active | past | next (teleprompter a tempo).
 */
export function LyricLine({ line, li, state = '', mask = null, revealed = false, onLineClick, onWordClick }) {
  const editable = typeof onWordClick === 'function'
  if (line.type === 'empty') {
    return <div data-li={li} style={{ height: '0.9em' }} />
  }
  if (line.type === 'section') {
    return (
      <div
        data-li={li}
        className="font-semibold uppercase tracking-wider text-gray-500"
        style={{ fontSize: '0.6em', marginTop: '0.8em', marginBottom: '0.2em' }}
      >
        {line.label}
      </div>
    )
  }
  const chordRow = line.hasChords
  return (
    <div
      data-li={li}
      data-state={state || undefined}
      data-revealed={revealed || undefined}
      onClick={onLineClick && line.hasText ? (e) => { e.stopPropagation(); onLineClick(li) } : undefined}
      className={`flex flex-wrap items-end ${state ? 'transition-opacity duration-300' : ''}`}
      style={{
        columnGap: '0.28em',
        lineHeight: chordRow ? 1.25 : 1.5,
        marginTop: chordRow ? '0.25em' : 0,
        opacity: state === 'past' ? 0.35 : state === 'next' ? 0.75 : undefined,
      }}
    >
      {line.words.map((word, wi) => (
        <span key={wi} className="inline-flex items-end">
          {word.parts.map((part, pi) => {
            const Tag = editable ? 'button' : 'span'
            return (
              <Tag
                key={pi}
                type={editable ? 'button' : undefined}
                onClick={editable ? () => onWordClick(li, wi, pi, part.chord) : undefined}
                className={`inline-flex flex-col items-start text-left ${
                  editable ? 'rounded border-b border-dashed border-gray-600 active:bg-gray-800' : ''
                }`}
              >
                {chordRow && (
                  <span
                    className="font-bold text-amber-400 whitespace-pre"
                    style={{ fontSize: '0.7em', lineHeight: 1.2, paddingRight: part.chord ? '0.35em' : 0 }}
                  >
                    {part.chord || ' '}
                  </span>
                )}
                <span className="whitespace-pre">
                  {mask && part.text ? <Masked pieces={mask[wi][pi]} /> : part.text || (editable ? '  ' : ' ')}
                  {chordRow && needsHyphen(part, word.parts[pi + 1]) && <span className="text-gray-500">‑</span>}
                </span>
              </Tag>
            )
          })}
        </span>
      ))}
    </div>
  )
}

/**
 * Testo del brano con gli accordi sopra le parole. Ogni parola è un blocco che va a capo intero
 * portandosi dietro il suo accordo; la riga degli accordi esiste solo nelle righe che ne hanno.
 * Con onWordClick le parole diventano toccabili (editor): (riga, parola, parte, accordo attuale).
 * Ogni riga ha data-li = indice nel parse() del testo completo, anche senza accordi (teleprompter a
 * tempo); activeLi evidenzia la riga corrente e attenua le precedenti; onLineClick(li) sulle righe cantate.
 * maskFor(li, riga) (Memoria) restituisce la maschera di una riga cantata, o null se va mostrata intera.
 */
export default function LyricsView({ text, fontSize, showChords = true, onWordClick, activeLi, onLineClick, maskFor, className = '' }) {
  const lines = useMemo(() => {
    const all = parse(text)
    if (showChords) return all
    // Senza accordi: stesse righe (indici stabili), via gli accordi e le righe di soli accordi
    return all.map((l) => {
      if (l.type !== 'line') return l
      if (!l.hasText) return null
      const words = l.words
        .map((w) => ({ ...w, parts: w.parts.filter((p) => p.text !== '').map((p) => ({ ...p, chord: null })) }))
        .filter((w) => w.parts.length > 0)
      return { ...l, words, hasChords: false }
    })
  }, [text, showChords])
  const timed = activeLi !== undefined

  return (
    <div className={className} style={fontSize ? { fontSize: `${fontSize}px` } : undefined}>
      {lines.map((line, li) => {
        if (line === null) return null
        const state = !timed || line.type !== 'line' || !line.hasText ? '' : li === activeLi ? 'active' : li < activeLi ? 'past' : 'next'
        const maskable = maskFor && line.type === 'line' && line.hasText
        const mask = maskable ? maskFor(li, line) : null
        return (
          <LyricLine
            key={li}
            line={line}
            li={li}
            state={state}
            mask={mask}
            revealed={maskable && !mask}
            onLineClick={onLineClick}
            onWordClick={onWordClick}
          />
        )
      })}
    </div>
  )
}
