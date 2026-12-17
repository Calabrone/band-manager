// Verifica end-to-end del teleprompter sincronizzato (spec .kiro/specs/teleprompter-sync/): editor dei tempi
// (registrazione a tocco, tasti del pedale, correzione, ricerca LRCLIB intercettata), teleprompter in modalità
// Tempi e Velocità, velocità condivisa. Chrome headless a 360×780, via CDP, Node >= 22.
//
// Contro un sito locale (Docker, deploy/local) o l'ambiente di prova; NON lanciarlo sul sito di produzione.
//   ADMIN_PASSWORD=... [ADMIN_USER=admin] [E2E_SITE=http://localhost:8080/band] [CHROME_PATH=...]
//     node tests/e2e/timing.e2e.mjs
// E2E_SHOTS=<cartella> salva le schermate. Crea un brano e un brano di prova e li elimina alla fine.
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
const PORT = 9337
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
// Le parole sono elementi flex (niente spazi nel testo) e la riga può cominciare con un accordo: si confronta senza spazi
const squash = (s) => s.replace(/\s+/g, '')
const activeText = async () => {
  const t = await evaluate(`document.querySelector('[data-state="active"]')?.textContent ?? null`)
  return t === null ? null : LINES.find((l) => squash(t).endsWith(squash(l))) ?? t
}
const letters = (s) => s.replace(/[^A-Za-z]+/g, '')
const lineSel = (line) => `[...document.querySelectorAll('[data-testid="teleprompter"] [data-li]')].find((el) => el.textContent.replace(/[^A-Za-z]+/g, '').endsWith(${q(letters(line))}))`
const shot = async (name) => {
  if (!process.env.E2E_SHOTS) return
  fs.mkdirSync(process.env.E2E_SHOTS, { recursive: true })
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(process.env.E2E_SHOTS, name + '.png'), Buffer.from(data, 'base64'))
}

const LYRICS = `[Strofa]
[Am]Prima riga del brano
Seconda riga qui
[C] [G]
[Ritornello]
Terza riga cantata
Quarta e ultima riga`
const LINES = ['Prima riga del brano', 'Seconda riga qui', 'Terza riga cantata', 'Quarta e ultima riga']

// ── Dati di prova ──
const login = await api('POST', '/auth/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
if (login.status !== 200) {
  console.error('login admin fallito', login.status, login.data)
  process.exit(2)
}
const token = login.data.token
const stamp = Date.now()
const song = (await api('POST', '/songs', { artist: `E2E Tempi ${stamp}`, title: `Sincro ${stamp}`, force: true }, token)).data
await api('PUT', `/songs/${song.id}/lyrics`, { lyrics: LYRICS }, token)
let project = null
console.log('dati di prova: brano', song?.id)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'timing-e2e-'))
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

  await go('/login')
  await seedStorage()

  // 1. Ingresso dalla scheda del brano
  await go(`/songs/${song.id}`)
  await waitFor(`!!document.querySelector(${q(tid('timing-link'))})`, 8000, 'ingresso Sincronizza')
  check('scheda brano: «Sincronizza i tempi delle righe»', (await text(tid('timing-link'))).includes('Sincronizza'))
  await click(tid('timing-link'))
  await waitFor(`!!document.querySelector(${q(tid('timing-list'))})`, 8000, 'editor dei tempi')
  check('editor: una riga per ogni riga cantata', (await evaluate(`document.querySelectorAll('[data-row]').length`)) === 4)
  check('editor: conteggio 0/4', (await text(tid('timing-count'))) === '0/4 righe')
  check('editor: nessuno scorrimento orizzontale', await noHScroll())
  await shot('timing-editor')

  // 2. Registrazione a tocco con cronometro: tocco, spazio, PagGiù, annulla con ←, ultima riga
  await click(tid('timing-record'))
  await waitFor(`!!document.querySelector(${q(tid('timing-recorder'))})`, 3000, 'registrazione aperta')
  check('registrazione: conteggio iniziale', /3/.test(await text(tid('timing-tap'))))
  await click(tid('timing-tap')) // salta il conteggio
  await sleep(300)
  await click(tid('timing-tap'))
  await sleep(400)
  await key(' ')
  await sleep(400)
  await key('PageDown')
  await waitFor(`document.querySelector(${q(tid('timing-tap'))}).textContent.includes(${q(LINES[3])})`, 2000, 'riga 4 da segnare')
  await key('ArrowLeft') // annulla la terza
  await waitFor(`document.querySelector(${q(tid('timing-tap'))}).textContent.includes(${q(LINES[2])})`, 2000, 'annulla: di nuovo la riga 3')
  check('registrazione: ← annulla l\'ultima riga segnata', true)
  await sleep(300)
  await key('ArrowRight')
  await sleep(400)
  await click(tid('timing-tap'))
  await waitFor(`!document.querySelector(${q(tid('timing-recorder'))})`, 3000, 'registrazione chiusa da sola')
  check('registrazione finita da sola all\'ultima riga', true)
  check('editor: conteggio 4/4', (await text(tid('timing-count'))) === '4/4 righe')
  const times = await evaluate(`[...document.querySelectorAll('[data-testid="row-time"]')].map((b) => b.textContent.trim())`)
  const toMs = (s) => { const [m, rest] = s.split(':'); return Math.round((Number(m) * 60 + Number(rest)) * 1000) }
  const ms = times.map(toMs)
  check('tempi registrati in ordine crescente', ms.every((t, i) => i === 0 || t > ms[i - 1]), times.join(' '))

  // 3. Correzione di una riga
  await evaluate(`document.querySelectorAll('[data-testid="row-time"]')[1].click()`)
  await waitFor(`!!document.querySelector(${q(tid('row-tools'))})`, 2000, 'comandi della riga')
  await clickButtonText('+1s')
  const after = toMs(await evaluate(`document.querySelectorAll('[data-testid="row-time"]')[1].textContent.trim()`))
  check('correzione +1 s sulla riga 2', after === ms[1] + 1000, `${ms[1]} → ${after}`)

  // 4. Salvataggio
  await click(tid('timing-save'))
  await waitFor(`location.pathname.endsWith('/songs/${song.id}')`, 8000, 'ritorno alla scheda')
  const saved = (await api('GET', `/songs/${song.id}`, null, token)).data
  check('salvato: 4 righe con chiave e tempo, sorgente tap',
    saved.lyrics_timing?.lines?.length === 4 && saved.lyrics_timing.src === 'tap' && saved.lyrics_timing.lines.every((l) => Number.isInteger(l.t)),
    JSON.stringify(saved.lyrics_timing?.lines?.map((l) => l.t)))
  check('salvato: chiavi normalizzate', saved.lyrics_timing?.lines?.[0]?.k === 'prima riga del brano')
  await waitFor(`document.querySelector(${q(tid('timing-link'))})?.textContent.includes('Sincronizzato')`, 5000, 'badge Sincronizzato')
  check('scheda brano: badge «Sincronizzato · 4/4»', (await text(tid('timing-link'))).includes('4/4'))

  // 5. Teleprompter in modalità Tempi (tempi noti: 2, 4, 6, 8 s)
  await api('PUT', `/songs/${song.id}/timing`, { timing: { src: 'tap', lines: [
    { k: 'prima riga del brano', t: 2000 }, { k: 'seconda riga qui', t: 4000 },
    { k: 'terza riga cantata', t: 6000 }, { k: 'quarta e ultima riga', t: 8000 },
  ] } }, token)
  await go(`/songs/${song.id}`)
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Schermo intero')`, 8000, 'Schermo intero')
  await clickButtonText('Schermo intero')
  await waitFor(`document.querySelector(${q(tid('teleprompter'))})?.dataset.mode === 'timed'`, 5000, 'teleprompter in modalità Tempi')
  check('teleprompter: parte in modalità Tempi', true)
  check('teleprompter: nessuna riga attiva prima del brano', (await activeText()) === null)
  await key('ArrowRight'); await key('ArrowRight'); await key('ArrowRight')
  await waitFor(`!!document.querySelector('[data-state="active"]')`, 2000, 'riga attiva dopo +3 s')
  check('→ ×3 (3 s): riga 1 attiva', (await activeText()) === LINES[0], await activeText())
  check('riscontro a schermo «+1 s»', (await text(tid('tp-flash'))) === '+1 s')
  await key('PageDown'); await key('PageDown')
  await sleep(150)
  check('PagGiù ×2 (5 s): riga 2 attiva', (await activeText()) === LINES[1], await activeText())
  const pos = await evaluate(`Math.round(document.querySelector('[data-state="active"]').getBoundingClientRect().top)`)
  check('la riga attiva sta sulla linea di lettura (35%)', Math.abs(pos - Math.round(H * 0.35)) <= 6, `${pos}px`)
  check('righe passate attenuate', squash((await evaluate(`document.querySelector('[data-state="past"]')?.textContent`)) || '').endsWith(squash(LINES[0])))
  await key('PageUp')
  await sleep(150)
  check('PagSu (4 s): ancora riga 2', (await activeText()) === LINES[1])
  await key('ArrowUp')
  check('↑: tempo della band 102%', (await text(tid('tp-factor'))) === '102%')
  await key('ArrowDown')
  check('↓: tempo della band 100%', (await text(tid('tp-factor'))) === '100%')
  check('teleprompter: nessuno scorrimento orizzontale', await noHScroll())
  await shot('teleprompter-timed')

  await click(tid('tp-play'))
  await waitFor(`${lineSel(LINES[2])}?.dataset.state === 'active'`, 4000, 'riga 3 col tempo che scorre')
  check('in riproduzione la riga attiva avanza col tempo', true)
  await evaluate(`${lineSel(LINES[0])}.click()`)
  await sleep(150)
  check('tocco su una riga in riproduzione: riallineato alla riga 1', (await activeText()) === LINES[0], await activeText())
  check('il tocco sulla riga non ferma lo scorrimento', (await text(tid('tp-play'))).includes('Pausa'))
  await key(' ')
  check('spazio: pausa', (await text(tid('tp-play'))).includes('Avvia'))

  // 6. Modalità Velocità e velocità condivisa
  await click('[data-tp-mode="speed"]')
  await waitFor(`document.querySelector(${q(tid('teleprompter'))})?.dataset.mode === 'speed'`, 2000, 'modalità Velocità')
  check('passaggio alla modalità Velocità', !!(await text(tid('tp-speed'))))
  const sp0 = Number(await text(tid('tp-speed')))
  await key('PageDown')
  check('PagGiù in modalità Velocità: più veloce', Number(await text(tid('tp-speed'))) === sp0 + 2)
  const pref = await evaluate(`localStorage.getItem('band_tp_speed_${song.id}')`)
  check('velocità salvata sul dispositivo con data', /"v":\d+,"at":"/.test(pref || ''), pref)
  check('modalità ricordata per il brano', (await evaluate(`localStorage.getItem('band_tp_mode_${song.id}')`)) === 'speed')
  await key('Escape')
  await waitFor(`!document.querySelector(${q(tid('teleprompter'))})`, 3000, 'teleprompter chiuso')
  await sleep(800)
  const sp = (await api('GET', `/songs/${song.id}`, null, token)).data
  check('velocità salvata sul server alla chiusura', sp.tp_speed === sp0 + 2 && !!sp.tp_speed_at, `${sp.tp_speed}`)
  await evaluate(`localStorage.setItem('band_tp_mode_${song.id}', 'timed')`)

  // 7. Ricerca online (LRCLIB intercettata)
  const fulfill = (requestId, obj) => cdp.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(obj)).toString('base64'),
  })
  cdp.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return
    try {
      await fulfill(m.params.requestId, { results: [
        { id: 1, artist: 'Qualcuno', title: 'Sincro', album: 'Album', duration_s: 200, synced: true,
          lrc: '[ar:Qualcuno]\n[00:10.00]Prima riga del brano!\n[00:12.50]Seconda riga, qui\n[00:20.00]\n[00:30.00]Terza riga cantata\n[00:33.00]Quarta e ultima riga' },
        { id: 2, artist: 'Qualcuno', title: 'Sincro (live)', album: '', duration_s: 210, synced: false, lrc: null },
      ] })
    } catch (e) { consoleErrors.push('Fetch ' + e.message) }
  })
  // Le GET passano dal service worker, che la pagina non intercetta: lo si salta
  await cdp.send('Network.enable')
  await cdp.send('Network.setBypassServiceWorker', { bypass: true })
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/timing/lrclib*', requestStage: 'Request' }] })
  await go(`/songs/${song.id}/timing`)
  await waitFor(`!!document.querySelector(${q(tid('timing-lrclib'))})`, 8000, 'Cerca tempi online')
  await click(tid('timing-lrclib'))
  await waitFor(`document.querySelectorAll(${q(tid('lrclib-result'))}).length === 2`, 5000, 'risultati LRCLIB')
  check('LRCLIB: risultato senza tempi non selezionabile', await evaluate(`document.querySelectorAll(${q(tid('lrclib-result'))})[1].disabled`))
  await evaluate(`document.querySelectorAll(${q(tid('lrclib-result'))})[0].click()`)
  await waitFor(`document.body.innerText.includes('Abbinate 4 righe su 4')`, 3000, 'messaggio di abbinamento')
  check('LRCLIB: abbinate 4 righe su 4 nonostante la punteggiatura', true)
  const lt = await evaluate(`[...document.querySelectorAll('[data-testid="row-time"]')].map((b) => b.textContent.trim())`)
  check('LRCLIB: tempi nell\'editor', lt.join(' ') === '0:10.0 0:12.5 0:30.0 0:33.0', lt.join(' '))
  await click(tid('timing-save'))
  await waitFor(`location.pathname.endsWith('/songs/${song.id}')`, 8000, 'ritorno alla scheda')
  check('LRCLIB: salvato con sorgente lrclib', (await api('GET', `/songs/${song.id}`, null, token)).data.lyrics_timing?.src === 'lrclib')
  await cdp.send('Fetch.disable')

  // 8. Testo modificato: le righe uguali tengono il tempo, la nuova resta stimata
  await api('PUT', `/songs/${song.id}/lyrics`, { lyrics: LYRICS.replace('Seconda riga qui', 'Una riga tutta diversa adesso') }, token)
  await go(`/songs/${song.id}/timing`)
  await waitFor(`document.querySelectorAll('[data-row]').length === 4`, 8000, 'editor col testo modificato')
  const rt = await evaluate(`[...document.querySelectorAll('[data-testid="row-time"]')].map((b) => b.textContent.trim())`)
  check('dopo la modifica del testo: 3/4 righe, la nuova stimata', rt[0] === '0:10.0' && rt[1].startsWith('~') && rt[2] === '0:30.0', rt.join(' '))

  // 10. Fase 2: gesti con la testa, con un roll simulato (window.__BAND_FAKE_ROLL__ al posto di fotocamera e modello).
  //     Fotogramma non specchiato: inclinare la testa a destra dà un roll negativo → «avanti».
  await api('PUT', `/songs/${song.id}/lyrics`, { lyrics: LYRICS }, token)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "if (!sessionStorage.getItem('e2e_real_camera')) { window.__roll = 0; window.__BAND_FAKE_ROLL__ = () => window.__roll }" })
  await go(`/songs/${song.id}`)
  await evaluate(`localStorage.setItem('band_tp_mode_${song.id}', 'timed')`)
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Schermo intero')`, 8000, 'Schermo intero')
  await clickButtonText('Schermo intero')
  await waitFor(`document.querySelector(${q(tid('teleprompter'))})?.dataset.mode === 'timed'`, 5000, 'teleprompter in modalità Tempi')
  check('gesti: spenti di default, nessun indicatore', !(await evaluate(`!!document.querySelector(${q(tid('gesture-indicator'))})`)))
  await click(tid('gesture-open'))
  await waitFor(`!!document.querySelector(${q(tid('gesture-panel'))})`, 2000, 'pannello dei gesti')
  await click(tid('gesture-toggle'))
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))})?.dataset.phase === 'calibrating'`, 5000, 'calibrazione')
  check("gesti: calibrazione all'attivazione", true)
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))})?.dataset.phase === 'idle'`, 3000, 'pronto dopo la calibrazione')
  check('gesti: preferenza salvata sul dispositivo', JSON.parse(await evaluate(`localStorage.getItem('band_tp_gestures')`)).on === true)
  check('gesti: pannello senza scorrimento orizzontale', await noHScroll())
  await shot('gestures-panel')
  const gcount = () => evaluate(`Number(document.querySelector(${q(tid('gesture-indicator'))}).dataset.count)`)

  await evaluate('window.__roll = -25')
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))}).dataset.count === '1'`, 2000, 'primo comando')
  check('testa a destra tenuta: «avanti» (+1 s)', (await text(tid('tp-flash'))) === '+1 s' && (await evaluate(`document.querySelector(${q(tid('gesture-fired'))})?.dataset.dir`)) === 'fwd')
  await sleep(1300)
  check("tenendo l'inclinazione il comando si ripete", (await gcount()) >= 2, String(await gcount()))
  await evaluate('window.__roll = 0')
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))}).dataset.phase === 'idle'`, 2000, 'ritorno al neutro')
  const n0 = await gcount()
  await evaluate('window.__roll = 25')
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))}).dataset.count === '${n0 + 1}'`, 2000, 'comando indietro')
  check('testa a sinistra tenuta: «indietro» (−1 s)', (await text(tid('tp-flash'))) === '−1 s')
  await evaluate('window.__roll = 0')
  await sleep(600)
  // In riproduzione la barra dei comandi si nasconde e un gesto non la deve riaprire
  await click(tid('tp-play'))
  await waitFor(`document.querySelector('[data-testid="tp-controls"]').dataset.visible === 'false'`, 5000, 'barra nascosta in riproduzione')
  const n2 = await gcount()
  await evaluate('window.__roll = -25')
  await waitFor(`document.querySelector('[data-testid="gesture-indicator"]').dataset.count === '${n2 + 1}'`, 2000, 'gesto in riproduzione')
  await evaluate('window.__roll = 0')
  await sleep(300)
  check('gesto in riproduzione: la barra dei comandi resta nascosta',
    (await evaluate(`document.querySelector('[data-testid="tp-controls"]').dataset.visible`)) === 'false')
  await key(' ')
  await sleep(600)
  // Testa che segue il ritmo (±10°) e colpi brevi: nessun comando
  const n1 = await gcount()
  await evaluate('window.__roll = 10'); await sleep(250); await evaluate('window.__roll = -10'); await sleep(250)
  await evaluate('window.__roll = 10'); await sleep(250); await evaluate('window.__roll = -30'); await sleep(200)
  await evaluate('window.__roll = 0'); await sleep(500)
  check('movimenti sotto soglia o brevi: nessun comando', (await gcount()) === n1, `${n1} → ${await gcount()}`)
  await evaluate('window.__roll = null')
  await waitFor(`document.querySelector(${q(tid('gesture-indicator'))}).dataset.phase === 'noface'`, 2000, 'faccia persa')
  check('faccia non trovata segnalata', true)
  await evaluate('window.__roll = 0')

  // In modalità Velocità il gesto cambia la velocità
  await click('[data-tp-mode="speed"]')
  await waitFor(`!!document.querySelector(${q(tid('tp-speed'))})`, 2000, 'modalità Velocità')
  const s0 = Number(await text(tid('tp-speed')))
  await evaluate('window.__roll = -25')
  await waitFor(`Number(document.querySelector(${q(tid('tp-speed'))}).textContent) > ${s0}`, 2000, 'più veloce col gesto')
  check('modalità Velocità: testa a destra = più veloce', true)
  await evaluate('window.__roll = 0')
  await click(tid('gesture-toggle'))
  await waitFor(`!document.querySelector(${q(tid('gesture-indicator'))})`, 2000, 'gesti spenti')
  check('gesti spenti: indicatore sparito', true)
  await key('Escape')

  // 11. Percorso reale con la fotocamera finta di Chrome (nessuna faccia): wasm e modello devono caricarsi
  await evaluate(`sessionStorage.setItem('e2e_real_camera', '1')`)
  await go(`/songs/${song.id}`)
  await clickButtonText('Schermo intero')
  await waitFor(`!!document.querySelector(${q(tid('teleprompter'))})`, 5000, 'teleprompter')
  await click(tid('gesture-open'))
  await click(tid('gesture-toggle'))
  const phase = await waitFor(
    `(() => { const p = document.querySelector(${q(tid('gesture-indicator'))})?.dataset.phase; return p && p !== 'starting' ? p : false })()`,
    30000, 'avvio del rilevatore reale')
  check('fotocamera finta: rilevatore MediaPipe avviato (nessuna faccia)', ['noface', 'calibrating', 'idle'].includes(phase), phase)
  const wasm = await evaluate(`performance.getEntriesByType('resource').filter((r) => r.name.includes('/mediapipe/')).map((r) => r.name.split('/').pop())`)
  check('wasm e modello serviti dal sito (non da CDN)', ['vision_wasm_internal.wasm', 'blaze_face_short_range.tflite'].every((f) => wasm.includes(f)), wasm.join(', '))
  await click(tid('gesture-toggle'))
  await key('Escape')
  await evaluate(`sessionStorage.removeItem('e2e_real_camera')`)

  // 9. Brano di prova: niente ricerca online, sincronizzazione via API
  project = (await api('POST', '/studio/projects', { title: `E2E Tempi ${stamp}` }, token)).data
  await api('PUT', `/studio/projects/${project.id}/lyrics`, { lyrics: 'Una riga sola' }, token)
  await go(`/studio/${project.id}/timing`)
  await waitFor(`!!document.querySelector(${q(tid('timing-list'))})`, 8000, 'editor del brano di prova')
  check('brano di prova: nessuna ricerca online', !(await evaluate(`!!document.querySelector(${q(tid('timing-lrclib'))})`)))
  const pt = await api('PUT', `/studio/projects/${project.id}/timing`, { timing: { lines: [{ k: 'una riga sola', t: 1500 }] } }, token)
  check('brano di prova: tempi salvati', pt.data?.lyrics_timing?.lines?.[0]?.t === 1500)
} catch (err) {
  let screen = ''
  try { screen = await evaluate(`document.body.innerText.slice(0, 400).replace(/\s+/g, ' ')`) } catch { /* pagina non raggiungibile */ }
  check('ESECUZIONE', false, `${err.message}${screen ? ` | a schermo: ${screen}` : ''}`)
} finally {
  if (project?.id) await api('DELETE', `/studio/projects/${project.id}`, null, token)
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
  else chrome.kill()
  if (song?.id) await api('DELETE', `/songs/${song.id}`, null, token)
  await sleep(1500)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* profilo ancora in uso */ }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} verifiche superate`)
  const errs = [...new Set(consoleErrors)]
  console.log(errs.length ? `Errori del browser (${errs.length}):\n  ${errs.join('\n  ')}` : 'Nessun errore nella console del browser')
  process.exit(failed.length ? 1 : 0)
}
