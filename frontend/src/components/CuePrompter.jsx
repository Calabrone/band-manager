import { useLayoutEffect, useRef } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { LyricLine } from './LyricsView'
import { cueMask, cueText } from '../lib/lyricsMemory'

const FIT_MIN = 12

/**
 * Schermata del suggeritore: solo gli attacchi delle righe (e, se richiesti, tutti gli accordi).
 * Tocco su una riga = soccorso (onRescue), altrove = comando principale (onMain).
 * lines = parse() del testo; blocks = cueBlocks(); cues = cueLines(); tail = chordTail().
 */
export default function CuePrompter({
  title, lines, cues, blocks, tail, auto, index, words, chords, intro, ended, waitS, rescue, fontSize,
  onRescue, onMain, onShowControls,
}) {
  const boxRef = useRef(null)
  const innerRef = useRef(null)

  const lead = blocks[blocks.length - 1]
  const section = lead ? cues[chords ? blocks[0].i : lead.i].section : null
  // Alla fine restano gli accordi del finale, se ci sono
  const outro = ended && chords ? tail.after[cues.length - 1] ?? [] : []
  const introLines = intro && chords ? tail.intro : []

  // Il contenuto deve entrare nello schermo: se serve i caratteri si riducono (la preferenza non cambia)
  useLayoutEffect(() => {
    const box = boxRef.current
    const inner = innerRef.current
    if (!box || !inner) return undefined
    const fit = () => {
      for (let f = fontSize; ; f = Math.max(FIT_MIN, f - 2)) {
        inner.style.fontSize = `${f}px`
        if (f <= FIT_MIN || (inner.offsetHeight <= box.clientHeight && inner.scrollWidth <= inner.clientWidth)) break
      }
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(box)
    return () => ro.disconnect()
  }, [fontSize, chords, words, index, blocks.length, lead?.i, rescue, ended, intro, lines])

  const chordLines = (lis) => lis.map((li) => <LyricLine key={li} line={lines[li]} li={li} />)

  return (
    <div
      className="absolute inset-0 bg-gray-950"
      onClick={onMain}
      data-testid="cue"
      data-index={index}
      data-rescue={rescue}
      data-advance={auto ? 'auto' : 'manual'}
      data-chords={chords}
      data-ended={ended}
    >
      <div
        ref={boxRef}
        className="absolute inset-x-0 bottom-4 px-5 overflow-y-auto overflow-x-hidden"
        style={{ top: 'calc(max(0.75rem, env(safe-area-inset-top)) + 3.25rem)' }}
      >
        <div ref={innerRef} className={`mx-auto max-w-4xl ${chords ? '' : 'text-center pt-[12vh]'}`}>
          {!blocks.length && !ended && <p className="text-lg font-semibold text-gray-400 mb-3">{title}</p>}
          {introLines.length > 0 && <div className="mb-4" data-role="intro">{chordLines(introLines)}</div>}
          {section && (
            <p className="text-sm font-semibold uppercase tracking-wider text-gray-500 mb-3" data-testid="cue-section">
              {section}
            </p>
          )}

          {blocks.map(({ i, role, full }) => {
            const { li, text } = cues[i]
            const dim = chords ? role === 'next' : role === 'current' && blocks.length > 1
            const { head, more } = cueText(text, words)
            return (
              <div
                key={i}
                data-role={role}
                data-full={full}
                className="mb-4"
                style={{ opacity: dim ? 0.6 : undefined }}
              >
                <div onClick={(e) => { e.stopPropagation(); onRescue() }} data-testid="cue-line">
                  {chords ? (
                    <LyricLine line={lines[li]} li={li} mask={full ? null : cueMask(lines[li], words)} />
                  ) : (
                    <p className="font-semibold" style={{ lineHeight: 1.25 }}>
                      {full ? text : head}
                      {!full && more && <span className="text-gray-500">…</span>}
                    </p>
                  )}
                </div>
                {chords && role === 'current' && chordLines(tail.after[i])}
              </div>
            )
          })}

          {outro.length > 0 && <div className="mb-4" data-role="outro">{chordLines(outro)}</div>}
          {ended && <p className="text-2xl font-semibold text-gray-400" data-testid="cue-end">Fine</p>}
          {waitS !== null && !ended && (
            <p className="text-lg text-gray-400 tabular-nums" data-testid="cue-wait">tra {waitS} s</p>
          )}
        </div>
      </div>

      <button
        className="absolute left-3 top-[max(0.75rem,env(safe-area-inset-top))] flex items-center justify-center w-11 h-11 rounded-xl bg-gray-900/85 border border-gray-800 text-gray-400"
        onClick={(e) => { e.stopPropagation(); onShowControls() }}
        aria-label="Mostra o nascondi i comandi"
        data-testid="cue-controls"
      >
        <SlidersHorizontal className="w-5 h-5" />
      </button>
    </div>
  )
}
