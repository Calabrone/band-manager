// Test della lista di pagine da leggere con l'OCR e del ridimensionamento. Esecuzione: node --test tests/frontend/scanPages.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PAGES, addPages, allDone, emptyState, joinTexts, markDone, markError, movePage, nextPending, removePage, resetErrors,
} from '../../frontend/src/lib/scanPages.js'
import { fitSize } from '../../frontend/src/lib/imageResize.js'

const ids = (s) => s.pages.map((p) => p.id)
const three = () => addPages(emptyState(), ['a', 'b', 'c']).state

test('le pagine si aggiungono in coda nell\'ordine dato', () => {
  const { state, added, skipped } = addPages(addPages(emptyState(), ['a']).state, ['b', 'c'])
  assert.deepEqual(ids(state), ['a', 'b', 'c'])
  assert.deepEqual(added, ['b', 'c'])
  assert.equal(skipped, 0)
  assert.ok(state.pages.every((p) => p.status === 'pending'))
})

test('oltre il limite le pagine in più vengono scartate', () => {
  const many = Array.from({ length: MAX_PAGES + 3 }, (_, i) => `p${i}`)
  const { state, added, skipped } = addPages(emptyState(), many)
  assert.equal(state.pages.length, MAX_PAGES)
  assert.equal(added.length, MAX_PAGES)
  assert.equal(skipped, 3)
  assert.equal(addPages(state, ['x']).skipped, 1)
})

test('sposta su e giù, fermandosi ai bordi', () => {
  const s = three()
  assert.deepEqual(ids(movePage(s, 'c', -1)), ['a', 'c', 'b'])
  assert.deepEqual(ids(movePage(s, 'a', 1)), ['b', 'a', 'c'])
  assert.deepEqual(ids(movePage(s, 'a', -1)), ['a', 'b', 'c'])
  assert.deepEqual(ids(movePage(s, 'c', 1)), ['a', 'b', 'c'])
  assert.deepEqual(ids(movePage(s, 'zzz', 1)), ['a', 'b', 'c'])
})

test('rimuove una pagina', () => {
  assert.deepEqual(ids(removePage(three(), 'b')), ['a', 'c'])
})

test('il testo unito segue l\'ordine della lista, non quello di lettura', () => {
  let s = three()
  s = markDone(s, 'a', 'Prima  \n')
  s = markDone(s, 'c', 'Terza')
  s = markDone(s, 'b', 'Seconda')
  assert.equal(joinTexts(s), 'Prima\n\nSeconda\n\nTerza')
  assert.equal(joinTexts(movePage(movePage(s, 'c', -1), 'c', -1)), 'Terza\n\nPrima\n\nSeconda')
})

test('la prossima da leggere è la prima non letta; un errore si riprova', () => {
  let s = three()
  assert.equal(nextPending(s).id, 'a')
  s = markDone(s, 'a', 'x')
  s = markError(s, 'b', 'Nessun testo riconosciuto')
  assert.equal(nextPending(s).id, 'b')
  assert.equal(s.pages[1].status, 'error')
  s = resetErrors(s)
  assert.equal(s.pages[1].status, 'pending')
  assert.equal(s.pages[1].error, undefined)
  assert.equal(s.pages[0].status, 'done')
})

test('dopo un errore le pagine già lette non si rileggono', () => {
  let s = three()
  s = markDone(s, 'a', 'x')
  s = markError(s, 'b', 'ko')
  s = resetErrors(s)
  s = markDone(s, nextPending(s).id, 'y')
  assert.equal(nextPending(s).id, 'c')
  assert.equal(allDone(s), false)
  s = markDone(s, 'c', 'z')
  assert.equal(nextPending(s), null)
  assert.equal(allDone(s), true)
  assert.equal(joinTexts(s), 'x\n\ny\n\nz')
})

test('lista vuota: niente da leggere e non è "tutto letto"', () => {
  assert.equal(nextPending(emptyState()), null)
  assert.equal(allDone(emptyState()), false)
  assert.equal(joinTexts(emptyState()), '')
})

test('fitSize riduce sul lato lungo e non ingrandisce mai', () => {
  assert.deepEqual(fitSize(4000, 2000, 1000), { width: 1000, height: 500 })
  assert.deepEqual(fitSize(2000, 4000, 1000), { width: 500, height: 1000 })
  assert.deepEqual(fitSize(800, 600, 1000), { width: 800, height: 600 })
  assert.deepEqual(fitSize(10000, 1, 1000), { width: 1000, height: 1 })
})
