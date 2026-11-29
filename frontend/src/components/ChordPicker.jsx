import { useState } from 'react'
import { X } from 'lucide-react'
import Collapsible from './ui/Collapsible'
import { ALTERATIONS, buildChord, decomposeChord, normalizeChord } from '../lib/chordpro'

const ROOTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
const ACCIDENTALS = [
  { value: '', label: '♮' },
  { value: '#', label: '♯' },
  { value: 'b', label: '♭' },
]
const TRIAD_OPTIONS = [
  { value: '', label: 'magg.' },
  { value: 'm', label: 'm' },
  { value: 'dim', label: 'dim' },
  { value: 'aug', label: 'aug' },
  { value: 'sus2', label: 'sus2' },
  { value: 'sus4', label: 'sus4' },
]
const EXT_OPTIONS = ['6', '7', 'maj7', '9', 'maj9', '11', '13']
// b5/#5 e b9/#9 si escludono a vicenda
const EXCLUSIVE = { b5: '#5', '#5': 'b5', b9: '#9', '#9': 'b9' }

const EMPTY = { root: '', acc: '', triad: '', ext: '', alts: [], bass: '', bassAcc: '', free: '' }

function initialState(chord) {
  if (!chord) return EMPTY
  const d = decomposeChord(chord)
  return d ? { ...EMPTY, ...d } : { ...EMPTY, free: chord }
}

// "Cb5" si leggerebbe come Do bemolle: le alterazioni con b/# servono una triade, un'estensione o un'alterazione della nota
function altBlocked(alt, s) {
  return /^[b#]/.test(alt) && !s.acc && !s.triad && !s.ext
}

function sanitize(s) {
  return { ...s, alts: s.alts.filter((a) => !altBlocked(a, s)) }
}

/**
 * Selettore di un accordo in notazione anglosassone, composto da scelte indipendenti: nota, triade,
 * estensione, aggiunte/alterazioni, basso. Il campo libero copre ciò che non rientra.
 * onPick(accordo); onRemove() (se c'è un accordo attuale) lo toglie.
 */
export function ChordPickerBody({ current, used = [], onPick, onRemove, confirmLabel = 'Conferma' }) {
  const [s, setS] = useState(() => initialState(current))
  const [altsOpen] = useState(() => initialState(current).alts.length > 0)
  const set = (patch) => setS((prev) => sanitize({ ...prev, ...patch, free: '' }))
  const toggleAlt = (alt) =>
    setS((prev) => {
      const has = prev.alts.includes(alt)
      const alts = has ? prev.alts.filter((a) => a !== alt) : [...prev.alts.filter((a) => a !== EXCLUSIVE[alt]), alt]
      return sanitize({ ...prev, alts, free: '' })
    })

  const freeChord = s.free.trim() ? normalizeChord(s.free) : null
  const chord = s.free.trim() ? freeChord : buildChord(s)
  const freeInvalid = s.free.trim() !== '' && freeChord === null
  const free = s.free.trim() !== ''

  const chip = (active) =>
    `h-11 rounded-xl text-sm font-semibold transition-colors ${
      active ? 'bg-amber-500 text-gray-950' : 'bg-gray-800 text-gray-200 active:bg-gray-700'
    }`

  return (
    <div className="space-y-3">
      <p className={`text-2xl font-bold ${chord ? 'text-amber-400' : 'text-gray-600'}`} data-testid="chord-name">
        {chord || '—'}
      </p>

      {used.length > 0 && (
        <div>
          <p className="text-[11px] text-gray-500 mb-1">Già usati nel brano</p>
          <div className="flex flex-wrap gap-2">
            {used.map((c) => (
              <button
                key={c}
                onClick={() => onPick(c)}
                className="px-3 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-sm font-semibold active:bg-amber-500/30"
              >
                {c}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-7 gap-1.5">
        {ROOTS.map((r) => (
          <button key={r} data-testid={`root-${r}`} onClick={() => set({ root: r })} className={chip(s.root === r && !free)}>
            {r}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {ACCIDENTALS.map((a) => (
          <button key={a.label} onClick={() => set({ acc: a.value })} className={chip(s.acc === a.value && !free)}>
            {a.label}
          </button>
        ))}
      </div>

      <div>
        <p className="text-[11px] text-gray-500 mb-1">Tipo</p>
        <div className="grid grid-cols-6 gap-1.5">
          {TRIAD_OPTIONS.map((t) => (
            <button key={t.label} data-testid={`triad-${t.label}`} onClick={() => set({ triad: t.value })} className={chip(s.triad === t.value && !free)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="text-[11px] text-gray-500 mb-1">Estensione</p>
        <div className="grid grid-cols-4 gap-1.5">
          {EXT_OPTIONS.map((e) => (
            <button key={e} data-testid={`ext-${e}`} onClick={() => set({ ext: s.ext === e ? '' : e })} className={chip(s.ext === e && !free)}>
              {e}
            </button>
          ))}
        </div>
      </div>

      <Collapsible
        title="Aggiunte e alterazioni"
        summary={s.alts.length ? ALTERATIONS.filter((a) => s.alts.includes(a)).join(' ') : undefined}
        defaultOpen={altsOpen}
      >
        <div className="grid grid-cols-4 gap-1.5">
          {ALTERATIONS.map((a) => {
            const blocked = altBlocked(a, s)
            return (
              <button
                key={a}
                data-testid={`alt-${a}`}
                onClick={() => toggleAlt(a)}
                disabled={blocked}
                className={`${chip(s.alts.includes(a) && !free)} disabled:opacity-30`}
              >
                {a}
              </button>
            )
          })}
        </div>
        <p className="text-[11px] text-gray-500">Con ♯ e ♭ serve prima un tipo diverso da maggiore o un'estensione.</p>
      </Collapsible>

      <div>
        <p className="text-[11px] text-gray-500 mb-1">Basso (facoltativo, es. D/F#)</p>
        <div className="grid grid-cols-8 gap-1.5">
          <button onClick={() => set({ bass: '', bassAcc: '' })} className={chip(s.bass === '' && !free)}>
            —
          </button>
          {ROOTS.map((r) => (
            <button key={r} onClick={() => set({ bass: r })} className={chip(s.bass === r && !free)}>
              {r}
            </button>
          ))}
        </div>
        {s.bass && (
          <div className="grid grid-cols-3 gap-1.5 mt-1.5">
            {ACCIDENTALS.map((a) => (
              <button key={a.label} onClick={() => set({ bassAcc: a.value })} className={chip(s.bassAcc === a.value && !free)}>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <input
          type="text"
          value={s.free}
          onChange={(e) => setS((prev) => ({ ...prev, free: e.target.value }))}
          placeholder="Oppure scrivilo: C7sus4, Lam, Sol/Si…"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="w-full px-4 py-3 rounded-xl bg-gray-800 border border-gray-700 text-white placeholder-gray-500 focus:outline-none focus:border-brand-500 text-base"
        />
        {freeInvalid && <p className="text-red-400 text-xs mt-1">Accordo non riconosciuto</p>}
      </div>

      <div className="sticky bottom-0 z-10 flex gap-2 pt-2 pb-1 bg-gray-900">
        {current && onRemove && (
          <button
            onClick={onRemove}
            className="flex-1 h-12 rounded-xl bg-gray-800 text-red-400 text-sm font-semibold active:bg-gray-700"
          >
            Togli accordo
          </button>
        )}
        <button
          onClick={() => chord && onPick(chord)}
          disabled={!chord}
          data-testid="chord-confirm"
          className="flex-1 h-12 rounded-xl bg-brand-600 hover:bg-brand-700 text-on-accent text-sm font-semibold disabled:opacity-40"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}

/** Selettore a tutto schermo (bottom sheet) per un accordo isolato. onPick(accordo) oppure onPick(null) per toglierlo. */
export default function ChordPicker({ current, used = [], word, onPick, onClose }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-gray-500 truncate min-w-0">
            Accordo{word ? <> su «<span className="text-gray-300">{word}</span>»</> : ''}
          </p>
          <button onClick={onClose} className="p-2 text-gray-500 hover:text-gray-200" aria-label="Chiudi">
            <X className="w-5 h-5" />
          </button>
        </div>
        <ChordPickerBody current={current} used={used} onPick={onPick} onRemove={() => onPick(null)} />
      </div>
    </div>
  )
}
