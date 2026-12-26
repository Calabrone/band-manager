import { Brain, Minus, Plus } from 'lucide-react'
import Segmented from './ui/Segmented'
import { LEAD, LEVELS, WORDS } from '../lib/lyricsMemory'

const VIEWS = [
  { key: 'text', label: 'Testo' },
  { key: 'study', label: 'Studio' },
  { key: 'cue', label: 'Suggeritore' },
]

function Stepper({ label, value, onMinus, onPlus, minusOff, plusOff, testid }) {
  const btn = 'flex items-center justify-center w-11 h-11 rounded-xl bg-gray-800 active:bg-gray-700 text-gray-100 disabled:opacity-40'
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-gray-300">{label}</span>
      <div className="flex items-center gap-2">
        <button className={btn} onClick={onMinus} disabled={minusOff} aria-label={`${label}: meno`} data-testid={`${testid}-minus`}>
          <Minus className="w-5 h-5" />
        </button>
        <span className="w-12 text-center text-sm font-semibold tabular-nums text-gray-100" data-testid={testid}>{value}</span>
        <button className={btn} onClick={onPlus} disabled={plusOff} aria-label={`${label}: più`} data-testid={`${testid}-plus`}>
          <Plus className="w-5 h-5" />
        </button>
      </div>
    </div>
  )
}

/** Pannello «Memoria» del teleprompter: vista, livello dello studio, opzioni del suggeritore. */
export default function MemoryPanel({ memory, cuePref, auto, canAuto, onMemory, onCuePref }) {
  const { view, level } = memory
  return (
    <div className="mx-auto max-w-xl mb-3 rounded-xl bg-gray-900 border border-gray-800 p-3 text-xs text-gray-300 space-y-3" data-testid="memory-panel">
      <p className="font-semibold text-gray-200 flex items-center gap-1.5">
        <Brain className="w-4 h-4" /> Memoria
      </p>
      <Segmented options={VIEWS} value={view} onChange={(v) => onMemory({ view: v })} />
      {view === 'text' && <p className="text-gray-400">Studio: il testo perde parole un livello alla volta. Suggeritore: solo l'attacco di ogni riga.</p>}
      {view === 'study' && (
        <>
          <Stepper
            label="Livello"
            value={level}
            onMinus={() => onMemory({ level: level - 1 })}
            onPlus={() => onMemory({ level: level + 1 })}
            minusOff={level <= 0}
            plusOff={level >= LEVELS.length - 1}
            testid="memory-level"
          />
          <p className="text-gray-400">
            <span className="text-gray-200 font-semibold">{LEVELS[level].name}.</span> {LEVELS[level].hint}.
            {level > 0 && ' Tocca una riga per scoprirla.'}
          </p>
        </>
      )}
      {view === 'cue' && (
        <>
          <div className="flex items-center justify-between gap-2">
            <span>Avanzamento</span>
            <div className="flex p-1 rounded-xl bg-gray-800 text-sm font-medium" role="group" aria-label="Avanzamento del suggeritore">
              {[['auto', 'A tempo'], ['manual', 'A mano']].map(([k, label]) => {
                const active = (k === 'auto') === auto
                return (
                  <button
                    key={k}
                    data-cue-advance={k}
                    aria-pressed={active}
                    disabled={k === 'auto' && !canAuto}
                    onClick={() => onMemory({ advance: k })}
                    className={`px-3 py-2 rounded-lg disabled:opacity-40 ${active ? 'bg-brand-600 text-on-accent' : 'text-gray-400'}`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
          {!canAuto && <p className="text-gray-400">Per l'avanzamento a tempo sincronizza prima le righe del testo.</p>}
          <Stepper
            label="Parole mostrate"
            value={cuePref.words}
            onMinus={() => onCuePref({ words: cuePref.words - 1 })}
            onPlus={() => onCuePref({ words: cuePref.words + 1 })}
            minusOff={cuePref.words <= WORDS.min}
            plusOff={cuePref.words >= WORDS.max}
            testid="cue-words"
          />
          {auto && (
            <Stepper
              label="Anticipo"
              value={`${String(cuePref.lead / 1000).replace('.', ',')} s`}
              onMinus={() => onCuePref({ lead: cuePref.lead - LEAD.step })}
              onPlus={() => onCuePref({ lead: cuePref.lead + LEAD.step })}
              minusOff={cuePref.lead <= LEAD.min}
              plusOff={cuePref.lead >= LEAD.max}
              testid="cue-lead"
            />
          )}
        </>
      )}
    </div>
  )
}
