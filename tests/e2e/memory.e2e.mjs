// Verifica end-to-end della modalità «Memoria» (spec .kiro/specs/lyrics-memory/): Studio (livelli, righe
// scoperte) e Suggeritore (a tempo, a mano, accordi, soccorso, gesti). Chrome headless a 360×780, Node >= 22.
//
// Contro un sito locale (Docker, deploy/local) o l'ambiente di prova; NON lanciarlo sul sito di produzione.
//   ADMIN_PASSWORD=... [ADMIN_USER=admin] [E2E_SITE=http://localhost:8080/band] [CHROME_PATH=...]
//     node tests/e2e/memory.e2e.mjs
// E2E_SHOTS=<cartella> salva le schermate, E2E_PRESET=<tema> le fa con quel tema. Crea due brani e li elimina alla fine.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const SITE = (process.env.E2E_SITE || 'http://localhost:8080/band').replace(/\/$/, '')
const API = `${SITE}/api`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
const ADMIN_USER = process.env.ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD
if (!ADMIN_PASSWORD) {
  console.error("Imposta ADMIN_PASSWORD (password dell'admin del sito di prova)")
  process.exit(2)
}
const PORT = 9341
const W = 360
const H = 780
const results = []
const consoleErrors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = JSON.stringify

function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

async function api(method, url, body, token) {
  const r = await fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  return { status: r.status, data: text ? JSON.parse(text) : null }
}

class CDP {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.handlers = []
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result)
      } else if (msg.method) this.handlers.forEach((h) => h(msg))
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((res, rej) => this.pending.set(id, { res, rej }))
  }
  on(fn) { this.handlers.push(fn) }
}

let cdp
async function evaluate(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
async function waitFor(expr, timeout = 15000, label = expr) {
  const t0 = Date.now()
  for (;;) {
    let v
    try { v = await evaluate(expr) } catch { v = false }
    if (v) return v
    if (Date.now() - t0 > timeout) throw new Error(`timeout in attesa di: ${label}`)
    await sleep(100)
  }
}
async function go(pathname) {
  await cdp.send('Page.navigate', { url: SITE + pathname })
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#root > *')`, 15000, `caricamento ${pathname}`)
  await sleep(300)
}
const click = (selector) => evaluate(`(() => { const el = document.querySelector(${q(selector)}); if (!el) return false; el.click(); return true })()`)
const tid = (id) => `[data-testid="${id}"]`
const text = (selector) => evaluate(`document.querySelector(${q(selector)})?.textContent ?? null`)
const noHScroll = () => evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)
const clickButtonText = (label) => evaluate(`(() => { const el = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${q(label)}); if (!el) return false; el.click(); return true })()`)
const key = (k) => evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${q(k)}, bubbles: true, cancelable: true }))`)
const shot = async (name) => {
  if (!process.env.E2E_SHOTS) return
  fs.mkdirSync(process.env.E2E_SHOTS, { recursive: true })
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(process.env.E2E_SHOTS, name + '.png'), Buffer.from(data, 'base64'))
}

const LYRICS = `[Intro]
[Am] [F] [C] [G]
[Strofa]
[Am]Quando sei [F]qui con [G]me stasera
Sento la musica che suona ancora
[Assolo]
[Dm] [E7]
[Ritornello]
[C]Terza riga can[G]tata forte insieme
[F]Quarta e ultima riga del brano`
const KEYS = ['quando sei qui con me stasera', 'sento la musica che suona ancora', 'terza riga cantata forte insieme', 'quarta e ultima riga del brano']

// ── Dati di prova ──
const login = await api('POST', '/auth/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
if (login.status !== 200) {
  console.error('login admin fallito', login.status, login.data)
  process.exit(2)
}
const token = login.data.token
const stamp = Date.now()
const song = (await api('POST', '/songs', { artist: `E2E Memoria ${stamp}`, title: `A tempo ${stamp}`, force: true }, token)).data
const plain = (await api('POST', '/songs', { artist: `E2E Memoria ${stamp}`, title: `A mano ${stamp}`, force: true }, token)).data
await api('PUT', `/songs/${song.id}/lyrics`, { lyrics: LYRICS }, token)
await api('PUT', `/songs/${plain.id}/lyrics`, { lyrics: LYRICS }, token)
await api('PUT', `/songs/${song.id}/timing`, { timing: { src: 'tap', lines: KEYS.map((k, i) => ({ k, t: [10000, 14000, 26000, 30000][i] })) } }, token)
if (process.env.E2E_PRESET) await api('PUT', '/auth/theme', { theme: { v: 1, preset: process.env.E2E_PRESET } }, token)
console.log('dati di prova: brani', song?.id, plain?.id)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-e2e-'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
  '--no-first-run', '--no-default-browser-check', `--window-size=${W},${H}`, '--autoplay-policy=no-user-gesture-required',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', 'about:blank',
], { stdio: 'ignore' })

const seedStorage = () => evaluate(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('band_token', ${q(token)}); localStorage.setItem('band_user', ${q(JSON.stringify(login.data.user))}); localStorage.setItem('band_onboarding_' + ${login.data.user.id}, JSON.stringify({ v: 1, done: {}, notApplicable: {}, skipped: true, dismissedWelcome: true, completedAt: null }))`)

try {
  let version
  for (let i = 0; i < 50 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json() } catch { await sleep(200) }
  }
  console.log('browser', version.Browser)
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  cdp = new CDP(ws)
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push('console.error ' + m.params.args.map((a) => a.value ?? a.description).join(' '))
    if (m.method === 'Page.javascriptDialogOpening') cdp.send('Page.handleJavaScriptDialog', { accept: true })
  })
  for (const d of ['Page', 'Runtime', 'DOM']) await cdp.send(`${d}.enable`)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__roll = 0; window.__BAND_FAKE_ROLL__ = () => window.__roll' })
  await go('/login')
  await seedStorage()

  const TP = `document.querySelector('[data-testid="teleprompter"]')`
  const open = async (id) => {
    await go(`/songs/${id}`)
    await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Schermo intero')`, 8000, 'Schermo intero')
    await clickButtonText('Schermo intero')
    await waitFor(`!!${TP}`, 5000, 'teleprompter')
    await sleep(100)
  }
  const view = async (v) => {
    if (!(await evaluate(`!!document.querySelector('[data-testid="memory-panel"]')`))) await click(tid('memory-open'))
    await waitFor(`!!document.querySelector('[data-testid="memory-panel"]')`, 2000, 'pannello Memoria')
    await click(`[data-testid="memory-panel"] [data-segment="${v}"]`)
    await waitFor(`${TP}.dataset.view === ${q(v)}`, 2000, `vista ${v}`)
    await sleep(80)
  }
  const closePanel = async () => { await click(tid('memory-open')); await sleep(80) }
  const masked = () => evaluate(`${TP}.querySelectorAll('[data-masked]').length`)
  const lines = () => evaluate(`[...${TP}.querySelectorAll('[data-li]')].map((e) => [e.dataset.li, Math.round(e.offsetTop), Math.round(e.offsetHeight)].join()).join(' ')`)
  const maskMap = () => evaluate(`[...${TP}.querySelectorAll('[data-li]')].map((e) => e.dataset.li + ':' + [...e.querySelectorAll('[data-masked]')].map((m) => m.textContent).join('|')).join(' ')`)
  const tapLi = (li) => evaluate(`${TP}.querySelector('[data-li="${li}"]').click()`)
  const cue = () => evaluate(`(() => { const c = document.querySelector('[data-testid="cue"]'); if (!c) return null; return {
    index: Number(c.dataset.index), rescue: c.dataset.rescue === 'true', advance: c.dataset.advance, chords: c.dataset.chords === 'true', ended: c.dataset.ended === 'true',
    section: c.querySelector('[data-testid="cue-section"]')?.textContent ?? null, wait: c.querySelector('[data-testid="cue-wait"]')?.textContent ?? null,
    blocks: [...c.querySelectorAll('[data-role]')].map((b) => ({ role: b.dataset.role, full: b.dataset.full === 'true', masked: b.querySelectorAll('[data-masked]').length, text: b.textContent, amber: [...b.querySelectorAll('.text-amber-400')].map((a) => a.textContent.trim()).filter(Boolean).join(' ') })) } })()`)
  const press = async (k, n = 1) => { for (let i = 0; i < n; i++) await key(k); await sleep(120) }
  const cueFits = () => evaluate(`(() => { const inner = document.querySelector('[data-testid="cue"] > div'); return inner.scrollHeight <= inner.clientHeight && inner.scrollWidth <= inner.clientWidth })()`)

  // 1. Studio
  await open(song.id)
  check('predefinito: vista Testo, nulla di nascosto', (await evaluate(`${TP}.dataset.view`)) === 'text' && (await masked()) === 0)
  await click(tid('memory-open'))
  await waitFor(`!!document.querySelector('[data-testid="memory-panel"]')`, 2000, 'pannello')
  const before = await lines()
  await view('study')
  check('Studio: parte dal livello 1 con parole mancanti', (await text(tid('memory-level'))) === '1' && (await masked()) > 0)
  check('livello 1: le righe non si spostano', (await lines()) === before)
  const holes1 = await maskMap()
  await click(tid('memory-level-plus')); await sleep(80)
  check('livello 2: iniziali visibili', /\b3:uando\|ei/.test(await maskMap()), await maskMap())
  await click(tid('memory-level-plus')); await sleep(80)
  check('livello 3: prima parola visibile', /\b3:sei\|qui/.test(await maskMap()), await maskMap())
  await shot('memory-panel-study')
  await click(tid('memory-level-plus')); await sleep(80)
  check('livello 4: tutto nascosto, righe ferme', /\b3:Quando\|sei/.test(await maskMap()) && (await lines()) === before)
  check('livello 4: è il massimo', await evaluate(`document.querySelector('[data-testid="memory-level-plus"]').disabled`))
  check('accordi e sezioni restano visibili', await evaluate(`(() => { const t = ${TP}; return [...t.querySelectorAll('.text-amber-400')].some((e) => e.textContent.trim() === 'Am') && t.textContent.includes('Ritornello') })()`))
  check('pannello: nessuno scorrimento orizzontale', await noHScroll())
  await closePanel()
  await tapLi(3); await sleep(80)
  check('tocco sulla riga: scoperta, senza avviare', /\b3: /.test((await maskMap()) + ' ') && (await text(tid('tp-play'))).includes('Avvia'))
  await tapLi(3); await sleep(80)
  check('secondo tocco: di nuovo nascosta', /\b3:Quando/.test(await maskMap()))
  await press('ArrowRight', 15)
  check('modalità Tempi: riga già cantata scoperta, riga in corso nascosta', await evaluate(`${TP}.querySelector('[data-li="3"]').dataset.revealed === 'true' && !${TP}.querySelector('[data-li="4"]').dataset.revealed`))
  await shot('memory-study-4')
  await key('Escape'); await sleep(200)

  await open(song.id)
  check('riaperto: vista e livello ricordati, con etichetta', (await evaluate(`${TP}.dataset.view`)) === 'study' && (await text(tid('tp-flash'))) === 'Studio · livello 4')
  await click(tid('memory-open')); await sleep(80)
  for (let i = 0; i < 3; i++) { await click(tid('memory-level-minus')); await sleep(60) }
  const h = new Set([holes1, await maskMap()])
  for (let i = 0; i < 4; i++) { await click('[aria-label="Ricomincia"]'); await sleep(60); h.add(await maskMap()) }
  check('livello 1: i buchi cambiano con «Ricomincia»', h.size > 2, `${h.size} diversi`)
  await click('[data-tp-mode="speed"]'); await sleep(100)
  await tapLi(4); await sleep(80)
  check('modalità Velocità: il tocco scopre la riga', await evaluate(`${TP}.querySelector('[data-li="4"]').dataset.revealed === 'true'`) && (await text(tid('tp-play'))).includes('Avvia'))
  await click('[data-tp-mode="timed"]'); await sleep(100)

  // 2. Suggeritore a tempo, senza accordi (righe a 10, 14, 26, 30 s; anticipo 2 s)
  await click('[aria-label="Ricomincia"]')
  await view('cue')
  let c = await cue()
  check('suggeritore: a tempo se ci sono i tempi, accordi come nel testo', c.advance === 'auto' && c.chords)
  await shot('memory-panel-cue')
  await click('[aria-label="Nascondi accordi"]'); await sleep(80)
  check('accordi spenti solo nel suggeritore', !(await cue()).chords && (await evaluate(`localStorage.getItem('band_tp_chords')`)) !== '0')
  await closePanel()
  c = await cue()
  check('introduzione: conto alla rovescia, nessuna riga', c.index === -1 && c.wait === 'tra 10 s' && c.blocks.length === 0, JSON.stringify(c))
  await press('ArrowRight', 7)
  check('a 7 s: ancora niente', (await cue()).index === -1)
  await press('PageDown')
  c = await cue()
  check('a 8 s (2 prima): prime tre parole della riga 1', c.index === 0 && c.blocks[0].text === 'Quando sei qui…' && c.section === 'Strofa', JSON.stringify(c))
  check('suggerimento leggibile nello schermo', (await cueFits()) && (await noHScroll()))
  await shot('memory-cue')
  await press('ArrowRight', 3)
  await press('ArrowLeft')
  c = await cue()
  check('←: soccorso, riga intera, tempo invariato', c.rescue && c.blocks[0].text === 'Quando sei qui con me stasera')
  await press('ArrowRight')
  c = await cue()
  check('la riga scoperta resta intera quando compare l\'attacco seguente', c.blocks.length === 2 && c.blocks[0].full && !c.blocks[1].full && c.blocks[1].text === 'Sento la musica…', JSON.stringify(c.blocks))
  await press('ArrowRight', 2)
  c = await cue()
  check('riga seguente: il testo intero sparisce da solo', !c.rescue && c.blocks.length === 1 && c.blocks[0].text === 'Sento la musica…', JSON.stringify(c.blocks))
  check('pausa lunga: conto alla rovescia', c.wait === 'tra 12 s', c.wait)
  await press('ArrowLeft'); await press('ArrowLeft')
  check('← con soccorso attivo: −1 s', (await text(tid('tp-flash'))) === '−1 s')
  await evaluate(`document.querySelector('[data-testid="cue-line"]').click()`); await sleep(80)
  check('tocco sulla riga: nasconde il testo intero', !(await cue()).rescue)
  await evaluate(`document.querySelector('[data-testid="cue"]').click()`); await sleep(80)
  check('tocco altrove: avvia', (await text(tid('tp-play'))).includes('Pausa'))
  await waitFor(`document.querySelector('[data-testid="cue-wait"]')?.textContent === 'tra 11 s'`, 4000, 'conto alla rovescia che scorre')
  await waitFor(`document.querySelector('[data-testid="tp-controls"]').dataset.visible === 'false'`, 5000, 'barra nascosta')
  await click(tid('cue-controls')); await sleep(50)
  check('pulsante in angolo: i comandi tornano senza fermare', (await evaluate(`document.querySelector('[data-testid="tp-controls"]').dataset.visible`)) === 'true' && (await text(tid('tp-play'))).includes('Pausa'))
  await press(' ')
  check('spazio: pausa', (await text(tid('tp-play'))).includes('Avvia'))

  // 3. Accordi nel suggeritore
  await click('[aria-label="Mostra accordi"]'); await sleep(100)
  c = await cue()
  check('accordi: assolo mostrato sotto la riga in corso', c.chords && c.blocks[0].role === 'current' && c.blocks[0].amber === 'Dm E7' && c.blocks[0].masked > 0, JSON.stringify(c.blocks))
  await press('ArrowRight', 9)
  c = await cue()
  check('accordi: riga in corso e attacco seguente insieme', c.blocks.map((b) => b.role).join() === 'current,next' && c.blocks[1].amber === 'C G', JSON.stringify(c.blocks))
  check('accordi: tutto dentro lo schermo', (await cueFits()) && (await noHScroll()))
  await shot('memory-cue-chords')
  const chordPos = () => evaluate(`[...document.querySelectorAll('[data-testid="cue"] .text-amber-400')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.left) + ',' + Math.round(r.top) }).join(' ')`)
  const cp = await chordPos()
  await press('ArrowLeft')
  check('soccorso: parole scoperte, accordi fermi', (await cue()).blocks.every((b) => b.full && b.masked === 0) && (await chordPos()) === cp)
  for (let i = 0; i < 25; i++) await click('[aria-label="Caratteri più grandi"]')
  await sleep(150)
  check('caratteri al massimo: si riducono per stare nello schermo', (await text('[data-testid="tp-controls"]')).includes('72') && (await cueFits()))
  for (let i = 0; i < 22; i++) await click('[aria-label="Caratteri più piccoli"]')
  await view('text')
  await sleep(150)
  check('ritorno al testo: stessa riga', await evaluate(`${TP}.querySelector('[data-state="active"]')?.dataset.li === '4'`), await evaluate(`${TP}.querySelector('[data-state="active"]')?.dataset.li ?? null`))

  // 4. A mano su un brano con i tempi: stessa riga, poi ritorno
  await view('cue')
  await click('[data-cue-advance="manual"]'); await sleep(100)
  c = await cue()
  check('A mano: riparte dalla stessa riga', c.advance === 'manual' && c.index === 1, JSON.stringify(c))
  await press('ArrowRight')
  await view('text'); await sleep(150)
  check('da A mano al testo: riga raggiunta', await evaluate(`${TP}.querySelector('[data-state="active"]')?.dataset.li === '8'`))
  await key('Escape'); await sleep(200)

  // 5. Brano senza tempi: solo a mano
  await open(plain.id)
  await view('cue')
  check('senza tempi: «A tempo» disattivato', await evaluate(`document.querySelector('[data-cue-advance="auto"]').disabled`))
  await closePanel()
  c = await cue()
  check('a mano con accordi: introduzione, riga in corso e seguente', c.blocks.map((b) => b.role).join() === 'intro,current,next' && c.blocks[0].amber === 'Am F C G', JSON.stringify(c.blocks))
  await shot('memory-cue-manual')
  await press(' ')
  check('spazio: riga seguente', (await cue()).index === 1)
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', repeat: true, bubbles: true, cancelable: true }))`); await sleep(80)
  check('tasto tenuto premuto: ignorato', (await cue()).index === 1)
  await evaluate(`document.querySelector('[data-testid="cue"]').click()`); await sleep(80)
  check('tocco altrove: riga seguente', (await cue()).index === 2)
  await press('PageUp')
  c = await cue()
  check('PagSu: soccorso sulla riga in corso, non sulla seguente', c.index === 2 && c.blocks[0].full && !c.blocks[1].full)
  await press('PageUp')
  check('PagSu di nuovo: riga precedente', (await cue()).index === 1)
  await press('ArrowRight', 3)
  check('dopo l\'ultima riga: «Fine»', (await cue()).ended && (await text(tid('cue-end'))) === 'Fine')
  await press('ArrowLeft')
  check('da «Fine» indietro: ultima riga', (await cue()).index === 3)

  // 6. Gesti con la testa: destra = avanti, sinistra = soccorso; tenere inclinato vale una volta
  await press('ArrowLeft', 2)
  const base = (await cue()).index
  await click(tid('gesture-open')); await sleep(80)
  await click(tid('gesture-toggle'))
  await waitFor(`document.querySelector('[data-testid="gesture-indicator"]')?.dataset.phase === 'idle'`, 6000, 'gesti pronti')
  await evaluate('window.__roll = 25')
  await sleep(1700)
  c = await cue()
  check('testa a sinistra tenuta: un solo comando, il soccorso resta', c.index === base && c.rescue, JSON.stringify([base, c.index, c.rescue]))
  await evaluate('window.__roll = 0')
  await waitFor(`document.querySelector('[data-testid="gesture-indicator"]').dataset.phase === 'idle'`, 3000, 'neutro')
  await evaluate('window.__roll = -25')
  await sleep(1700)
  check('testa a destra tenuta: avanti di una sola riga', (await cue()).index === base + 1)
  await evaluate('window.__roll = 0')
  check('pannello gesti: nessuno scorrimento orizzontale', await noHScroll())
  await key('Escape'); await sleep(200)

  // 7. Preferenze rovinate
  await evaluate(`localStorage.setItem('band_tp_memory_${plain.id}', '{rotto'); localStorage.setItem('band_tp_cue', '7')`)
  await open(plain.id)
  check('preferenze rovinate: si apre il testo intero', (await evaluate(`${TP}.dataset.view`)) === 'text')
} catch (err) {
  let screen = ''
  try { screen = await evaluate(`document.body.innerText.slice(0, 400).replace(/\s+/g, ' ')`) } catch { /* pagina non raggiungibile */ }
  check('ESECUZIONE', false, `${err.message}${screen ? ` | a schermo: ${screen}` : ''}`)
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
  else chrome.kill()
  if (song?.id) await api('DELETE', `/songs/${song.id}`, null, token)
  if (plain?.id) await api('DELETE', `/songs/${plain.id}`, null, token)
  if (process.env.E2E_PRESET) await api('PUT', '/auth/theme', { theme: null }, token)
  await sleep(1500)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* profilo ancora in uso */ }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} verifiche superate`)
  const errs = [...new Set(consoleErrors)]
  console.log(errs.length ? `Errori del browser (${errs.length}):\n  ${errs.join('\n  ')}` : 'Nessun errore nella console del browser')
  process.exit(failed.length ? 1 : 0)
}
