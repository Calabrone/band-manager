import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Download, Layers, Loader2, X } from 'lucide-react'
import { levelLabel } from '../../lib/mixdown'
import { buildMix, saveBlob } from '../../lib/mixExport'
import { chainOf } from './usePlayback'

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`
}

/**
 * Pannello «Scarica» di un contenuto (spec overdub-download): una riga per traccia della catena (file originale)
 * e, per le sovraincisioni, la traccia completa in WAV creata nel browser con volumi e allineamento dell'ascolto attuale.
 * getMixState() → { offsetMs, gains } dal player.
 */
export default function DownloadSheet({ take, onClose, getMixState }) {
  const tracks = [take, ...chainOf(take)]
  const [progress, setProgress] = useState(null) // null | { phase, done, total }
  const [error, setError] = useState('')
  const ctrlRef = useRef(null)

  useEffect(() => () => ctrlRef.current?.abort(), [])

  async function makeMix() {
    setError('')
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    const state = getMixState?.() || {}
    const gains = tracks.map((_, k) => state.gains?.[k] ?? 1)
    try {
      if (!gains.some((g) => g > 0)) throw new Error('Tutti i volumi sono a zero: alza almeno una traccia nel pannello «Ascolto».')
      setProgress({ phase: 'load', done: 0, total: tracks.length })
      const { blob, name } = await buildMix({
        take, offsetMs: state.offsetMs ?? take.offset_ms ?? 0, gains, signal: ctrl.signal, onProgress: setProgress,
      })
      saveBlob(blob, name)
    } catch (err) {
      if (err?.name !== 'AbortError') setError(err?.message || 'Non è stato possibile creare la traccia completa.')
    } finally {
      if (ctrlRef.current === ctrl) ctrlRef.current = null
      setProgress(null)
    }
  }

  const busy = progress !== null
  const pct = progress?.phase === 'load' && progress.total ? Math.round((progress.done / progress.total) * 90) : progress ? 95 : 0

  return (
    <div data-no-swipe>
      <div className="fixed inset-0 z-40 bg-black/50" onClick={busy ? undefined : onClose} />
      <div
        role="dialog"
        aria-label="Scarica"
        data-testid="download-sheet"
        className="fixed inset-x-0 bottom-0 z-50 bg-gray-900 border-t border-gray-700 rounded-t-2xl pb-[env(safe-area-inset-bottom)] shadow-xl
                   sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-[28rem] sm:rounded-xl sm:border sm:pb-0
                   max-h-[85vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <h2 className="text-base font-semibold text-white">Scarica</h2>
          <button type="button" onClick={onClose} disabled={busy} className="p-1 text-gray-400 hover:text-gray-200 disabled:opacity-40" aria-label="Chiudi">
            <X className="w-5 h-5" />
          </button>
        </div>

        <ul className="px-2">
          {tracks.map((t, k) => (
            <li key={t.id ?? 'main'}>
              <a
                href={`${t.file_url}&dl=1`}
                data-testid={`download-track-${t.id}`}
                className="flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-gray-800 active:bg-gray-800"
              >
                <Download className="w-5 h-5 flex-shrink-0 text-purple-300" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-gray-200 truncate">{t.title}</span>
                  <span className="block text-xs text-gray-500 truncate">
                    {[tracks.length > 1 ? levelLabel(k) : null, t.username, t.kind === 'video' ? 'video' : null, formatSize(t.size)]
                      .filter(Boolean).join(' · ')}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>

        {tracks.length > 1 && (
          <div className="px-5 pt-2 pb-5 mt-1 border-t border-gray-800 space-y-2">
            <button
              type="button"
              onClick={makeMix}
              disabled={busy}
              data-testid="download-mix"
              className="flex items-center gap-3 w-full px-3 py-3 -mx-3 rounded-lg text-left hover:bg-gray-800 active:bg-gray-800 disabled:opacity-60"
            >
              {busy ? <Loader2 className="w-5 h-5 flex-shrink-0 animate-spin text-purple-300" /> : <Layers className="w-5 h-5 flex-shrink-0 text-purple-300" />}
              <span className="flex-1 min-w-0">
                <span className="block text-sm text-gray-200">Traccia completa (WAV)</span>
                <span className="block text-xs text-gray-500">
                  Tutte le {tracks.length} tracce insieme, con i volumi e l'allineamento dell'ascolto attuale
                  {Number.isInteger(take.trim_start_ms) && Number.isInteger(take.trim_end_ms) ? ', dal taglio dell\'autore' : ''}.
                </span>
              </span>
            </button>
            {busy && (
              <div className="space-y-1.5" data-testid="download-progress">
                <div className="h-1.5 rounded-full bg-gray-800 overflow-hidden">
                  <div className="h-full bg-brand-500 transition-all" style={{ width: `${pct}%` }} />
                </div>
                <div className="flex items-center justify-between text-xs text-gray-400">
                  <span>{progress.phase === 'load' ? `Scarico le tracce (${progress.done}/${progress.total})…` : 'Creo il mix…'}</span>
                  <button type="button" onClick={() => ctrlRef.current?.abort()} className="text-purple-300 underline">Annulla</button>
                </div>
              </div>
            )}
            {error && (
              <p className="flex items-start gap-2 text-xs text-amber-400" role="alert">
                <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />{error}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
