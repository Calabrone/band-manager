// Pagine di una scansione di testo: l'ordine della lista è l'ordine del testo.
// Stato puro (niente File o URL: stanno nel componente). Pagina = { id, status: 'pending'|'done'|'error', text?, error? }.

export const MAX_PAGES = 10

export function emptyState() {
  return { pages: [] }
}

/** Aggiunge in coda gli id nuovi fino al limite. Ritorna { state, added, skipped }. */
export function addPages(state, ids) {
  const room = Math.max(0, MAX_PAGES - state.pages.length)
  const take = ids.slice(0, room)
  return {
    state: { pages: [...state.pages, ...take.map((id) => ({ id, status: 'pending' }))] },
    added: take,
    skipped: ids.length - take.length,
  }
}

/** Sposta di `delta` posizioni (−1 su, +1 giù), fermandosi ai bordi. */
export function movePage(state, id, delta) {
  const i = state.pages.findIndex((p) => p.id === id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= state.pages.length) return state
  const pages = state.pages.slice()
  ;[pages[i], pages[j]] = [pages[j], pages[i]]
  return { pages }
}

export function removePage(state, id) {
  return { pages: state.pages.filter((p) => p.id !== id) }
}

/** Prima pagina ancora da leggere (in attesa o con errore), nell'ordine della lista. */
export function nextPending(state) {
  return state.pages.find((p) => p.status !== 'done') || null
}

function update(state, id, patch) {
  return { pages: state.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) }
}

export function markDone(state, id, text) {
  return update(state, id, { status: 'done', text, error: undefined })
}

export function markError(state, id, error) {
  return update(state, id, { status: 'error', error })
}

export function allDone(state) {
  return state.pages.length > 0 && state.pages.every((p) => p.status === 'done')
}

/** Testi delle pagine lette, nell'ordine della lista, separati da una riga vuota. */
export function joinTexts(state) {
  return state.pages
    .filter((p) => p.status === 'done')
    .map((p) => (p.text || '').trim())
    .filter(Boolean)
    .join('\n\n')
}

/** Una pagina riordinata o aggiunta dopo la lettura va riletta? No: una lettura completa resta valida; qui si azzera solo l'errore. */
export function resetErrors(state) {
  return { pages: state.pages.map((p) => (p.status === 'error' ? { ...p, status: 'pending', error: undefined } : p)) }
}
