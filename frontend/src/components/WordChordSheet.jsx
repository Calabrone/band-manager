import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { ChordPickerBody } from './ChordPicker'
import LyricsView from './LyricsView'
import { parse, setChordAt, wordSlots } from '../lib/chordpro'

// Punto da selezionare all'apertura: quello della parte toccata (con accordo) o la prima sillaba che cade in essa
function initialOffset(word, partIndex) {
  const slots = wordSlots(word)
  let off = 0
  for (let i = 0; i < partIndex; i++) off += word.parts[i].text.length
  const len = word.parts[partIndex]?.text.length ?? 0
  const inside = slots.find((s) => s.offset >= off && s.offset < off + Math.max(1, len))
  if (inside) return inside.offset
  const before = [...slots].reverse().find((s) => s.offset <= off)
  return (before ?? slots[0]).offset
}

/**
 * Pannello per mettere uno o più accordi su una parola: una casella per sillaba (o per lettera) più la fine
 * della parola. Le modifiche vanno subito al testo dell'editor (onChange); non c'è un salvataggio a parte.
 */
export default function WordChordSheet({ text, line, word, initialPart = 0, used = [], onChange, onClose }) {
  const parsedWord = useMemo(() => parse(text)[line]?.words?.[word], [text, line, word])
  const [byLetter, setByLetter] = useState(false)
  const [selected, setSelected] = useState(() => (parsedWord ? initialOffset(parsedWord, initialPart) : 0))

  if (!parsedWord) return null

  const slots = wordSlots(parsedWord, { byLetter })
  const sel = slots.find((s) => s.offset === selected) ?? slots.find((s) => s.offset > selected) ?? slots[slots.length - 1]
  const wordText = parsedWord.parts.map((p) => p.text).join('')
  const raw = String(text).replace(/\r\n?/g, '\n').split('\n')[line].slice(parsedWord.srcStart, parsedWord.srcEnd)

  function apply(chord) {
    const next = setChordAt(text, line, word, sel.offset, chord)
    onChange(next)
    if (!chord) return
    // Avanti sul punto seguente ancora senza accordo, così un accordo per sillaba si inserisce in fila
    const nextWord = parse(next)[line]?.words?.[word]
    const following = nextWord && wordSlots(nextWord, { byLetter }).find((s) => s.offset > sel.offset && s.chords.length === 0)
    setSelected(following ? following.offset : sel.offset)
  }

  const slotButton = (s) => {
    const active = s.offset === sel.offset
    return (
      <button
        key={s.offset + (s.end ? 'e' : '')}
        type="button"
        onClick={() => setSelected(s.offset)}
        aria-pressed={active}
        data-testid={s.end ? 'slot-fine' : `slot-${s.offset}`}
        className={`flex-shrink-0 min-w-[48px] h-16 px-3 rounded-xl flex flex-col items-center justify-center gap-0.5 border transition-colors ${
          active ? 'bg-brand-600 border-brand-500 text-on-accent' : 'bg-gray-800 border-gray-700 text-gray-200 active:bg-gray-700'
        }`}
      >
        <span className="text-base font-medium whitespace-pre">{s.end ? '⋯' : s.label}</span>
        <span className={`text-xs font-bold leading-none ${active ? 'text-on-accent' : 'text-amber-400'}`}>
          {s.chords.length ? s.chords.join(' ') : ' '}
        </span>
      </button>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60" onClick={onClose}>
      <div
        data-testid="word-sheet"
        className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-gray-500 truncate min-w-0">
            Accordi su «<span className="text-gray-300">{wordText}</span>»
          </p>
          <button onClick={onClose} className="p-2 text-gray-500 hover:text-gray-200" aria-label="Chiudi">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-xl bg-gray-950/60 border border-gray-800 px-3 py-2 overflow-x-auto" data-no-swipe>
          <LyricsView text={raw} fontSize={26} className="text-gray-100" />
        </div>

        <div>
          <p className="text-[11px] text-gray-500 mb-1">Dove cade l'accordo</p>
          <div className="flex gap-1.5 overflow-x-auto pb-1" data-no-swipe>
            {slots.map(slotButton)}
          </div>
          <label className="flex items-center gap-2 mt-2 text-sm text-gray-300 min-h-[40px]">
            <input
              type="checkbox"
              checked={byLetter}
              onChange={(e) => setByLetter(e.target.checked)}
              data-testid="by-letter"
              className="w-4 h-4 accent-amber-500"
            />
            Dividi per lettera
          </label>
        </div>

        <ChordPickerBody
          key={`${sel.offset}:${byLetter ? 'l' : 's'}:${sel.chords.join('+')}`}
          current={sel.chords[0] ?? null}
          used={used}
          onPick={apply}
          onRemove={() => apply(null)}
        />

        <button
          onClick={onClose}
          data-testid="sheet-done"
          className="w-full h-12 rounded-xl bg-gray-800 text-gray-200 text-sm font-semibold active:bg-gray-700"
        >
          Fatto
        </button>
      </div>
    </div>
  )
}
