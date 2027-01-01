// Permesso di eliminazione dei brani del repertorio
import test from 'node:test'
import assert from 'node:assert/strict'
import { canDeleteSong } from '../../frontend/src/lib/songOwner.js'

const song = { proposed_by_id: 2, proposed_by_username: 'anna' }

test('canDeleteSong: solo chi ha inserito il brano', () => {
  assert.equal(canDeleteSong(song, { id: 2, role: 'member' }), true)
  assert.equal(canDeleteSong(song, { id: 3, role: 'member' }), false)
  assert.equal(canDeleteSong(song, { id: 1, role: 'admin' }), false)
})

test("canDeleteSong: account eliminato, solo l'admin", () => {
  const orphan = { ...song, proposed_by_username: '' }
  assert.equal(canDeleteSong(orphan, { id: 1, role: 'admin' }), true)
  assert.equal(canDeleteSong(orphan, { id: 3, role: 'member' }), false)
})

test('canDeleteSong: senza utente o brano', () => {
  assert.equal(canDeleteSong(song, null), false)
  assert.equal(canDeleteSong(null, { id: 2, role: 'member' }), false)
})
