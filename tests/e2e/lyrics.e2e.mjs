// Verifica end-to-end dell'editor accordi (spec .kiro/specs/chord-syllables/): più accordi per parola, sillabe,
// accordi composti. Chrome headless a 360×780, via CDP, Node >= 22.
//
// Contro un sito locale (Docker, deploy/local) o l'ambiente di prova; NON lanciarlo sul sito di produzione.
//   ADMIN_PASSWORD=... [ADMIN_USER=admin] [E2E_SITE=http://localhost:8080/band] [CHROME_PATH=...]
//     node tests/e2e/lyrics.e2e.mjs
// E2E_SHOTS=<cartella> salva le schermate del pannello e del risultato; E2E_PRESET=<tema> le fa con quel tema (poi ripristinato).
// Crea un brano di prova con un testo e lo elimina alla fine.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const SITE = (process.env.E2E_SITE || 'http://localhost:8080/band').replace(/\/$/, '')
const API = `${SITE}/api`
const BASE_PATH = new URL(SITE + '/').pathname // es. /band/
const CHROME = process.env.CHROME_PATH || 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
const ADMIN_USER = process.env.ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD
if (!ADMIN_PASSWORD) {
  console.error("Imposta ADMIN_PASSWORD (password dell'admin del sito di prova)")
  process.exit(2)
}
const PORT = 9336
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
    await sleep(120)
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
// Pulsante di testo esatto (scheda, parola del testo, Salva…)
const clickButtonText = (label) => evaluate(`(() => { const el = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${q(label)}); if (!el) return false; el.click(); return true })()`)
// Parola con un accordo sopra: il testo del pulsante comincia con l'accordo
const clickButtonEnding = (label) => evaluate(`(() => { const el = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().endsWith(${q(label)})); if (!el) return false; el.click(); return true })()`)
const shot = async (name) => {
  if (!process.env.E2E_SHOTS) return
  fs.mkdirSync(process.env.E2E_SHOTS, { recursive: true })
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(process.env.E2E_SHOTS, name + '.png'), Buffer.from(data, 'base64'))
}
const slotPressed = (id) => evaluate(`document.querySelector(${q(tid(id))})?.getAttribute('aria-pressed') === 'true'`)

// ── Dati di prova ──
const login = await api('POST', '/auth/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
if (login.status !== 200) {
  console.error('login admin fallito', login.status, login.data)
  process.exit(2)
}
const token = login.data.token
const stamp = Date.now()
const song = (await api('POST', '/songs', { artist: `E2E Accordi ${stamp}`, title: `Sillabe ${stamp}`, force: true }, token)).data
await api('PUT', `/songs/${song.id}/lyrics`, { lyrics: 'Quando sei qui con me' }, token)
console.log('dati di prova: brano', song?.id)

if (process.env.E2E_PRESET) await api('PUT', '/auth/theme', { theme: { v: 1, preset: process.env.E2E_PRESET } }, token)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrics-e2e-'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
  '--no-first-run', '--no-default-browser-check', `--window-size=${W},${H}`, 'about:blank',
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
  })
  for (const d of ['Page', 'Runtime', 'DOM']) await cdp.send(`${d}.enable`)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

  await go('/login')
  await seedStorage()
  await go(`/songs/${song.id}/lyrics`)
  await waitFor(`!!document.querySelector('textarea')`, 10000, 'editor del testo')
  check('editor aperto con il testo', (await evaluate(`document.querySelector('textarea').value`)) === 'Quando sei qui con me')

  await clickButtonText('Accordi')
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Quando')`, 8000, 'parole toccabili')

  // 1. Due accordi su due sillabe della stessa parola
  await clickButtonText('Quando')
  await waitFor(`!!document.querySelector(${q(tid('word-sheet'))})`, 5000, 'pannello della parola')
  check('pannello: sillabe Quan | do + fine', (await evaluate(`['slot-0','slot-4','slot-fine'].every((id) => !!document.querySelector('[data-testid="' + id + '"]'))`)))
  check('pannello: prima sillaba selezionata', await slotPressed('slot-0'))
  check('pannello: nessuno scorrimento orizzontale', await noHScroll())
  await click(tid('root-C'))
  await click(tid('chord-confirm'))
  await waitFor(`document.querySelector(${q(tid('slot-0'))}).textContent.includes('C')`, 3000, 'accordo C sulla prima sillaba')
  check('dopo la conferma si passa alla sillaba seguente', await slotPressed('slot-4'))
  await click(tid('root-G'))
  await click(tid('chord-confirm'))
  await waitFor(`document.querySelector(${q(tid('slot-4'))}).textContent.includes('G')`, 3000, 'accordo G sulla seconda sillaba')
  check('seconda sillaba: G; selezione sul punto di fine parola', await slotPressed('slot-fine'))
  await clickButtonText('Fatto')
  await waitFor(`!document.querySelector(${q(tid('word-sheet'))})`, 3000, 'pannello chiuso')

  // 2. Accordo a fine parola
  await clickButtonText('qui')
  await waitFor(`!!document.querySelector(${q(tid('slot-fine'))})`, 5000, 'pannello di «qui»')
  await click(tid('slot-fine'))
  await click(tid('root-D'))
  await click(tid('chord-confirm'))
  await waitFor(`document.querySelector(${q(tid('slot-fine'))}).textContent.includes('D')`, 3000, 'accordo D a fine parola')
  check('accordo a fine parola', true)
  await clickButtonText('Fatto')

  // 3. Divisione per lettera + accordo composto Fm7b5
  await clickButtonText('con')
  await waitFor(`!!document.querySelector(${q(tid('by-letter'))})`, 5000, 'pannello di «con»')
  await click(tid('by-letter'))
  await waitFor(`!!document.querySelector(${q(tid('slot-1'))}) && !!document.querySelector(${q(tid('slot-2'))})`, 3000, 'punti per lettera')
  check('per lettera: un punto per ogni lettera', true)
  await click(tid('slot-1'))
  await click(tid('root-F'))
  await click(tid('triad-m'))
  await click(tid('ext-7'))
  await clickButtonText('Aggiunte e alterazioni')
  await waitFor(`!!document.querySelector(${q(tid('alt-b5'))})`, 3000, 'sezione aggiunte aperta')
  await click(tid('alt-b5'))
  check('selettore componibile: Fm7b5', (await text(tid('chord-name'))) === 'Fm7b5', await text(tid('chord-name')))
  check('pannello con accordo composto: nessuno scorrimento orizzontale', await noHScroll())
  await shot('pannello-parola')
  await click(tid('chord-confirm'))
  await waitFor(`document.querySelector(${q(tid('slot-1'))}).textContent.includes('Fm7b5')`, 3000, 'Fm7b5 sulla lettera')
  await clickButtonText('Fatto')

  // 4. Riaprendo la parola gli accordi ci sono; il selettore si precompila
  await clickButtonEnding('Quan')
  await waitFor(`!!document.querySelector(${q(tid('word-sheet'))})`, 5000, 'riapertura di «Quando»')
  check('riapertura: accordi C e G ai loro posti',
    (await text(tid('slot-0'))).includes('C') && (await text(tid('slot-4'))).includes('G'))
  await click(tid('slot-4'))
  await waitFor(`${q('G')} === document.querySelector(${q(tid('chord-name'))}).textContent`, 3000, 'selettore precompilato con G')
  check('selettore precompilato con l\'accordo del punto', true)
  await clickButtonText('Togli accordo')
  await waitFor(`!document.querySelector(${q(tid('slot-4'))}).textContent.includes('G')`, 3000, 'G tolto')
  check('togliere un accordo non tocca gli altri', (await text(tid('slot-0'))).includes('C'))
  await click(tid('root-A'))
  await click(tid('triad-m'))
  await click(tid('chord-confirm'))
  await clickButtonText('Fatto')

  // 5. Salvataggio e verifica del testo salvato
  await clickButtonText('Salva')
  await waitFor(`location.pathname.endsWith('/songs/${song.id}')`, 10000, 'salvataggio e ritorno al brano')
  const saved = (await api('GET', `/songs/${song.id}`, null, token)).data.lyrics
  check('testo salvato con gli accordi sulle sillabe', saved === '[C]Quan[Am]do sei qui[D] c[Fm7b5]on me', saved)
  check('brano: nessuno scorrimento orizzontale', await noHScroll())
  await shot('brano')
} catch (err) {
  check('ESECUZIONE', false, err.message)
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
  else chrome.kill()
  if (process.env.E2E_PRESET) await api('PUT', '/auth/theme', { theme: null }, token)
  if (song?.id) await api('DELETE', `/songs/${song.id}`, null, token)
  await sleep(1500)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* profilo ancora in uso */ }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} verifiche superate`)
  const errs = [...new Set(consoleErrors)]
  console.log(errs.length ? `Errori del browser (${errs.length}):\n  ${errs.join('\n  ')}` : 'Nessun errore nella console del browser')
  process.exit(failed.length ? 1 : 0)
}
