// Chi può eliminare un brano del repertorio: solo chi l'ha inserito; l'admin solo se quell'account
// non esiste più (proposed_by_username vuoto). Stessa regola di Routes::requireSongOwner.
// Puro e testato (tests/frontend/songOwner.test.mjs).
export function canDeleteSong(song, user) {
  if (!song || !user) return false
  if (song.proposed_by_id === user.id) return true
  return user.role === 'admin' && !song.proposed_by_username
}
