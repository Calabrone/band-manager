// Proprietario dei contenuti (take): un brano di prova (/studio/:pid) o un brano del repertorio (/songs/:id).
// Le pagine di registrazione e del contenuto sono le stesse: cambiano solo percorsi e API.
// Puro e testato (tests/frontend/takeOwner.test.mjs).

export function takeOwner({ pid, id } = {}) {
  if (pid != null && pid !== '') {
    return {
      type: 'project',
      id: String(pid),
      api: `/studio/projects/${pid}`,
      base: `/studio/${pid}`,
      takesApi: `/studio/projects/${pid}/takes`,
    }
  }
  if (id != null && id !== '') {
    return {
      type: 'song',
      id: String(id),
      api: `/songs/${id}`,
      base: `/songs/${id}`,
      takesApi: `/songs/${id}/takes`,
    }
  }
  return null
}

export const recordPath = (owner, overId) => `${owner.base}/record${overId ? `?over=${overId}` : ''}`

export const takePath = (owner, tid) => `${owner.base}/takes/${tid}`

// Il contenuto appartiene a questo proprietario?
export function belongsTo(take, owner) {
  if (!take || !owner) return false
  const v = owner.type === 'project' ? take.project_id : take.song_id
  return v != null && String(v) === String(owner.id)
}
