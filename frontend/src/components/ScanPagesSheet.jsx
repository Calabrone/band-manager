import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, Camera, Check, Images, Loader2, X } from 'lucide-react'
import client from '../api/client'
import { resizeImage } from '../lib/imageResize'
import {
  MAX_PAGES, addPages, allDone, emptyState, joinTexts, markDone, markError, movePage, nextPending, removePage, resetErrors,
} from '../lib/scanPages'

const SCAN_MAX_SIDE = 2000
const SCAN_MAX_BYTES = 4 * 1024 * 1024

let counter = 0

/**
 * Pagine di un testo da leggere con l'OCR: l'ordine della lista è l'ordine del testo.
 * Le pagine si leggono una alla volta; se una fallisce ci si ferma e si può riprovare.
 * `onResult(testo)` riceve i testi uniti nell'ordine della lista.
 */
export default function ScanPagesSheet({ initialFiles, apiBase, onResult, onClose }) {
  const [state, setState] = useState(emptyState)
  const [reading, setReading] = useState(false)
  const [progress, setProgress] = useState('')
  const [notice, setNotice] = useState('')
  const stateRef = useRef(state)
  const items = useRef(new Map()) // id -> { file, url }
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)
  const cancelled = useRef(false)

  function apply(next) {
    stateRef.current = next
    setState(next)
  }

  function addFiles(files) {
    const list = Array.from(files || [])
    if (list.length === 0) return
    const ids = list.map(() => `p${++counter}`)
    const { state: next, added, skipped } = addPages(stateRef.current, ids)
    ids.forEach((id, i) => {
      if (added.includes(id)) items.current.set(id, { file: list[i], url: URL.createObjectURL(list[i]) })
    })
    apply(next)
    setNotice(skipped > 0 ? `Massimo ${MAX_PAGES} pagine: ${skipped} non aggiunte.` : '')
  }

  useEffect(() => {
    addFiles(initialFiles)
    cancelled.current = false
    const store = items.current
    return () => {
      cancelled.current = true
      store.forEach((it) => URL.revokeObjectURL(it.url))
      store.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function remove(id) {
    const it = items.current.get(id)
    if (it) URL.revokeObjectURL(it.url)
    items.current.delete(id)
    setNotice('')
    apply(removePage(stateRef.current, id))
  }

  async function read() {
    setReading(true)
    setNotice('')
    let st = resetErrors(stateRef.current)
    apply(st)
    const total = st.pages.length
    for (;;) {
      const page = nextPending(st)
      if (!page) break
      if (cancelled.current) return
      setProgress(`Lettura pagina ${st.pages.findIndex((p) => p.id === page.id) + 1} di ${total}…`)
      try {
        const blob = await resizeImage(items.current.get(page.id).file, { maxSide: SCAN_MAX_SIDE, maxBytes: SCAN_MAX_BYTES })
        const form = new FormData()
        form.append('image', blob, 'scan.jpg')
        const { data } = await client.post(`${apiBase}/lyrics/ocr`, form, { timeout: 120000 })
        st = markDone(st, page.id, data.text)
      } catch (err) {
        st = markError(st, page.id, err.response?.data?.detail || err.message || 'Lettura non riuscita')
        if (cancelled.current) return
        apply(st)
        setReading(false)
        return
      }
      if (cancelled.current) return
      apply(st)
    }
    setReading(false)
    if (allDone(st)) onResult(joinTexts(st))
  }

  const pages = state.pages
  const pending = pages.filter((p) => p.status !== 'done').length
  const hasError = pages.some((p) => p.status === 'error')
  const readLabel = pending === 0
    ? 'Usa il testo'
    : `${hasError ? 'Riprova' : 'Leggi'} ${pending} ${pending === 1 ? 'pagina' : 'pagine'}`

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60">
      <div className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between px-5 pt-4">
          <h3 className="text-white font-semibold text-base">Pagine da leggere</h3>
          <button onClick={onClose} disabled={reading} aria-label="Chiudi" className="p-1 text-gray-400 hover:text-gray-200 disabled:opacity-40">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <p className="text-xs text-gray-500">
            L'ordine delle pagine è l'ordine del testo. Aggiungi le altre pagine e, se serve, riordinale.
          </p>

          <ul className="space-y-2" data-testid="scan-pages">
            {pages.map((p, i) => {
              const it = items.current.get(p.id)
              return (
                <li key={p.id} data-status={p.status} className="flex items-center gap-3 p-2 rounded-xl bg-gray-800 border border-gray-700">
                  <img src={it?.url} alt="" className="w-12 h-12 rounded-lg object-cover bg-gray-700 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-white">Pagina {i + 1}</p>
                    {p.status === 'done' && <p className="text-xs text-green-400 flex items-center gap-1"><Check className="w-3 h-3" /> Letta</p>}
                    {p.status === 'error' && <p className="text-xs text-red-400 flex items-start gap-1"><AlertCircle className="w-3 h-3 mt-0.5 flex-shrink-0" /> {p.error}</p>}
                    {p.status === 'pending' && <p className="text-xs text-gray-500">In attesa</p>}
                  </div>
                  <div className="flex items-center flex-shrink-0">
                    <button
                      onClick={() => apply(movePage(stateRef.current, p.id, -1))}
                      disabled={reading || i === 0}
                      aria-label={`Sposta la pagina ${i + 1} su`}
                      className="p-2 text-gray-400 disabled:opacity-30"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => apply(movePage(stateRef.current, p.id, 1))}
                      disabled={reading || i === pages.length - 1}
                      aria-label={`Sposta la pagina ${i + 1} giù`}
                      className="p-2 text-gray-400 disabled:opacity-30"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => remove(p.id)}
                      disabled={reading}
                      aria-label={`Rimuovi la pagina ${i + 1}`}
                      className="p-2 text-gray-400 hover:text-red-400 disabled:opacity-30"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>

          {pages.length < MAX_PAGES && (
            <div className="flex gap-2">
              <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden"
                onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
              <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden"
                onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
              <button
                onClick={() => cameraRef.current?.click()}
                disabled={reading}
                className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm disabled:opacity-50"
              >
                <Camera className="w-4 h-4" /> Fotocamera
              </button>
              <button
                onClick={() => galleryRef.current?.click()}
                disabled={reading}
                className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-gray-800 border border-gray-700 text-gray-200 text-sm disabled:opacity-50"
              >
                <Images className="w-4 h-4" /> Galleria
              </button>
            </div>
          )}
          {notice && <p className="text-xs text-amber-300">{notice}</p>}

          <button
            onClick={read}
            disabled={reading || pages.length === 0}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-600 hover:bg-brand-700 text-on-accent font-semibold disabled:opacity-50"
          >
            {reading && <Loader2 className="w-4 h-4 animate-spin" />}
            {reading ? progress : readLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
