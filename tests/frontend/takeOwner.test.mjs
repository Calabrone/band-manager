// Proprietario dei contenuti: brano di prova o brano del repertorio (spec song-takes)
import test from 'node:test'
import assert from 'node:assert/strict'
import { belongsTo, recordPath, takeOwner, takePath } from '../../frontend/src/lib/takeOwner.js'

test('takeOwner: brano di prova dalle route /studio/:pid', () => {
  assert.deepEqual(takeOwner({ pid: '7' }), {
    type: 'project', id: '7', api: '/studio/projects/7', base: '/studio/7', takesApi: '/studio/projects/7/takes',
  })
})

test('takeOwner: brano del repertorio dalle route /songs/:id', () => {
  assert.deepEqual(takeOwner({ id: 3 }), {
    type: 'song', id: '3', api: '/songs/3', base: '/songs/3', takesApi: '/songs/3/takes',
  })
})

test('takeOwner: pid ha la precedenza, nessun parametro = null', () => {
  assert.equal(takeOwner({ pid: '1', id: '2' }).type, 'project')
  assert.equal(takeOwner({}), null)
  assert.equal(takeOwner(), null)
  assert.equal(takeOwner({ pid: '', id: '' }), null)
})

test('recordPath e takePath', () => {
  const p = takeOwner({ pid: '7' })
  const s = takeOwner({ id: '3' })
  assert.equal(recordPath(p), '/studio/7/record')
  assert.equal(recordPath(s, 12), '/songs/3/record?over=12')
  assert.equal(takePath(p, 5), '/studio/7/takes/5')
  assert.equal(takePath(s, '9'), '/songs/3/takes/9')
})

test('belongsTo confronta il proprietario giusto', () => {
  const p = takeOwner({ pid: '7' })
  const s = takeOwner({ id: '3' })
  assert.equal(belongsTo({ project_id: 7, song_id: null }, p), true)
  assert.equal(belongsTo({ project_id: 7, song_id: null }, s), false)
  assert.equal(belongsTo({ project_id: null, song_id: 3 }, s), true)
  assert.equal(belongsTo({ project_id: null, song_id: 3 }, p), false)
  assert.equal(belongsTo({ project_id: 8 }, p), false)
  assert.equal(belongsTo({ song_id: 3 }, takeOwner({ pid: '3' })), false)   // stesso numero, altro tipo
  assert.equal(belongsTo(null, p), false)
  assert.equal(belongsTo({ project_id: 7 }, null), false)
})
