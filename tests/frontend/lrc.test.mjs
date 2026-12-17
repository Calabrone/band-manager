// Test del parser LRC. Esecuzione: node --test tests/frontend/lrc.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLrc } from '../../frontend/src/lib/lrc.js'

test('tag con centesimi, millesimi, decimi e senza frazione', () => {
  const r = parseLrc('[00:12.34] uno\n[01:02.500] due\n[00:03.5] tre\n[02:00] quattro')
  assert.deepEqual(r, [
    { t: 3500, text: 'tre' },
    { t: 12340, text: 'uno' },
    { t: 62500, text: 'due' },
    { t: 120000, text: 'quattro' },
  ])
})

test('più tag sulla stessa riga la ripetono', () => {
  const r = parseLrc('[00:10.00][00:40.00]Ritornello')
  assert.deepEqual(r, [
    { t: 10000, text: 'Ritornello' },
    { t: 40000, text: 'Ritornello' },
  ])
})

test('metadati ignorati, offset applicato, righe vuote tenute come pausa', () => {
  const r = parseLrc('[ar:Artista]\n[ti:Titolo]\n[offset:500]\r\n[00:05.00]ciao\n[00:08.00]\n\nriga senza tag')
  assert.deepEqual(r, [
    { t: 4500, text: 'ciao' },
    { t: 7500, text: '' },
  ])
})

test('offset negativo ritarda, mai sotto zero', () => {
  assert.deepEqual(parseLrc('[offset:-1000]\n[00:01.00]a'), [{ t: 2000, text: 'a' }])
  assert.deepEqual(parseLrc('[offset:3000]\n[00:01.00]a'), [{ t: 0, text: 'a' }])
})

test('testo vuoto o nullo', () => {
  assert.deepEqual(parseLrc(''), [])
  assert.deepEqual(parseLrc(null), [])
})
