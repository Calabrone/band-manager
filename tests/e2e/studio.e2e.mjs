// Verifica end-to-end della Sala prove: Chrome headless con microfono e fotocamera finti, pilotato via CDP
// (nessuna dipendenza: serve Node >= 22 per il WebSocket integrato, e Chrome installato).
//
// Contro un sito locale (Docker, deploy/local) o l'ambiente di prova; NON lanciarlo sul sito di produzione.
//   ADMIN_PASSWORD=... [ADMIN_USER=admin] [E2E_SITE=http://localhost:8081/band] [CHROME_PATH=...]
//     node tests/e2e/studio.e2e.mjs
// Crea un proprio brano di prova e lo elimina alla fine. Esce con codice 1 se una verifica fallisce.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const SITE = (process.env.E2E_SITE || 'http://localhost:8081/band').replace(/\/$/, '')
const API = `${SITE}/api`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
const ADMIN_USER = process.env.ADMIN_USER || 'admin'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD
if (!ADMIN_PASSWORD) {
  console.error("Imposta ADMIN_PASSWORD (password dell'admin del sito di prova)")
  process.exit(2)
}
const PORT = 9333
const results = []
const consoleErrors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// ── Audio di prova: 4 s, 0,5 s di silenzio, poi un tono con andamento crescente ──
function makeWav(file, seconds = 4) {
  const sr = 22050
  const n = sr * seconds
  const buf = Buffer.alloc(44 + n * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const amp = t < 0.5 ? 0 : 0.2 + 0.6 * ((t - 0.5) / (seconds - 0.5))
    buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * t) * amp * 32000), 44 + i * 2)
  }
  fs.writeFileSync(file, buf)
}

// ── API ──
async function api(method, url, body, token) {
  const r = await fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  return { status: r.status, data: text ? JSON.parse(text) : null }
}

// ── CDP ──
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
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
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
const q = JSON.stringify
const clickText = (text, tag = 'button') => evaluate(`(() => { const all = [...document.querySelectorAll(${q(tag)})].filter(e => !e.disabled); const el = all.find(e => e.textContent.trim() === ${q(text)}) || all.find(e => e.textContent.trim().includes(${q(text)})); if (!el) return false; el.click(); return true })()`)
const clickTitle = (title) => evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(e => e.title === ${q(title)} && !e.disabled); if (!el) return false; el.click(); return true })()`)
const hasText = (text) => evaluate(`document.body.innerText.includes(${q(text)})`)
async function go(pathname) {
  await cdp.send('Page.navigate', { url: SITE + pathname })
  await sleep(500)
}
async function typeInto(selector, value) {
  await evaluate(`(() => { const el = document.querySelector(${q(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${q(value)}); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
}
async function setFile(file) {
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
  await cdp.send('DOM.setFileInputFiles', { files: [file], nodeId })
}
const clock = () => evaluate(`(() => { const el = [...document.querySelectorAll('span')].find(e => /^\\d+:\\d\\d\\.\\d \\/ \\d+:\\d\\d\\.\\d$/.test(e.textContent.trim())); if (!el) return null; const [a, b] = el.textContent.split('/').map(s => { const [m, r] = s.trim().split(':'); return Number(m) * 60 + Number(r) }); return { pos: a, dur: b } })()`)
const lastTakeId = () => evaluate(`Number(location.pathname.split('/takes/')[1])`)

// ── Esecuzione ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-'))
const wav = path.join(tmp, 'riff.wav')
makeWav(wav)

const login = await api('POST', '/auth/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
const token = login.data.token
const proj = await api('POST', '/studio/projects', { title: `E2E ${Date.now()}`, bpm: 100 }, token)
const pid = proj.data.id
console.log('progetto di prova', pid)

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
  '--no-first-run', '--no-default-browser-check', '--window-size=430,1000', 'about:blank',
], { stdio: 'ignore' })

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
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push('log ' + m.params.entry.text + ' ' + (m.params.entry.url || ''))
  })
  for (const d of ['Page', 'Runtime', 'DOM', 'Log']) await cdp.send(`${d}.enable`)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 1000, deviceScaleFactor: 1, mobile: false })
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('band_token', ${q(token)}); localStorage.setItem('band_user', ${q(JSON.stringify(login.data.user))});
      window.__osc = 0; const co = BaseAudioContext.prototype.createOscillator; BaseAudioContext.prototype.createOscillator = function () { window.__osc++; return co.call(this) };`,
  })

  // S1 elenco
  await go('/studio')
  await waitFor(`document.body.innerText.includes(${q(proj.data.title)})`, 10000, 'progetto in elenco')
  check('elenco: il brano di prova compare', true)
  check('barra: voce Prove', await hasText('Prove'))

  // S2 upload da file
  await go(`/studio/${pid}`)
  await waitFor(`document.body.innerText.includes('Carica file')`)
  await clickText('Carica file')
  await waitFor(`!!document.querySelector('input[type=file]')`)
  await setFile(wav)
  await waitFor(`document.body.innerText.includes('Audio ·')`, 10000, 'analisi del file')
  check('upload: file analizzato (tipo e durata)', true, await evaluate(`[...document.querySelectorAll('p')].find(p => p.textContent.startsWith('Audio'))?.textContent`))
  check('upload: titolo precompilato dal nome file', (await evaluate(`document.querySelector('input[maxlength="150"]')?.value`)) === 'riff')
  await clickText('Carica')
  await waitFor(`location.pathname.includes('/takes/')`, 20000, 'redirect alla pagina del contenuto')
  const tid = await lastTakeId()
  let take = (await api('GET', `/studio/takes/${tid}`, null, token)).data
  check('upload: contenuto creato con forma d\'onda e durata', take.has_peaks && Math.abs(take.duration_ms - 4000) < 300, `durata ${take.duration_ms}, picchi ${take.peaks?.length}`)

  // S3 player
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 15000, 'player pronto')
  check('player: pronto, durata mostrata', Math.abs((await clock()).dur - 4) < 0.4, JSON.stringify(await clock()))
  const painted = await evaluate(`(() => { const c = document.querySelector('canvas'); const g = c.getContext('2d'); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 150) n++ } return n })()`)
  check('timeline: forma d\'onda disegnata', painted > 100, `${painted} pixel chiari`)
  check('conteggio/volume/zoom visibili (riepilogo del pannello Ascolto)', (await hasText('conteggio spento')) && (await hasText('×1.0')))

  // Download dal menu ⋮: parte il file e si resta sulla pagina (il service worker non deve rispondere con l'app)
  await waitFor(`!!navigator.serviceWorker?.controller`, 10000, 'service worker attivo')
  const dlDir = path.join(tmp, 'downloads')
  fs.mkdirSync(dlDir, { recursive: true })
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir })
  const downloads = []
  const finished = new Set()
  cdp.on((m) => {
    if (m.method === 'Page.downloadWillBegin') downloads.push(m.params)
    if (m.method === 'Page.downloadProgress' && m.params.state === 'completed') finished.add(m.params.guid)
  })
  const pageBefore = await evaluate('location.pathname')
  await evaluate(`document.querySelector('header button[aria-label="Altre azioni"]').click()`)
  await waitFor(`!!document.querySelector('[role=menu]')`, 5000, 'menu ⋮ del contenuto')
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.includes('Scarica')).click()`)
  await waitFor(`!!document.querySelector('[data-testid=download-sheet]')`, 5000, 'pannello Scarica')
  check('download: senza base una sola traccia e nessun mix',
    (await evaluate(`document.querySelectorAll('[data-testid^=download-track-]').length`)) === 1 && !(await evaluate(`!!document.querySelector('[data-testid=download-mix]')`)))
  await evaluate(`document.querySelector('[data-testid=download-track-${tid}]').click()`)
  for (let i = 0; i < 40 && !downloads.length; i++) await sleep(150)
  await sleep(500)
  check('download: la traccia avvia il download del file originale', downloads.length === 1 && downloads[0].suggestedFilename === 'riff.wav', JSON.stringify(downloads.map((d) => d.suggestedFilename)))
  await evaluate(`document.querySelector('[data-testid=download-sheet] button[aria-label="Chiudi"]').click()`)
  check('download: si resta sulla pagina del contenuto', (await evaluate('location.pathname')) === pageBefore, await evaluate('location.pathname'))

  await clickTitle('Play')
  await sleep(900)
  const playing = await clock()
  check('player: la riproduzione avanza', playing.pos > 0.4, `pos ${playing.pos}`)
  await clickTitle('Pausa')
  const pausedAt = (await clock()).pos
  await sleep(400)
  check('player: pausa ferma la posizione', Math.abs((await clock()).pos - pausedAt) < 0.15)

  // Tocco sulla timeline → salta a ~1,5 s
  const rect = await evaluate(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
  const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  const seekX = rect.x + rect.w * (1.5 / 4)
  const seekY = rect.y + rect.h * 0.6
  await mouse('mousePressed', seekX, seekY); await mouse('mouseReleased', seekX, seekY)
  await sleep(300)
  const sought = (await clock()).pos
  check('timeline: un tocco sposta la posizione', Math.abs(sought - 1.5) < 0.25, `pos ${sought}`)

  // Loop A-B: A = inizio, B = qui (1,5 s)
  await clickText('B qui')
  await sleep(200)
  await clickTitle('Torna ad A')
  await clickTitle('Play')
  const samples = []
  for (let i = 0; i < 30; i++) { samples.push((await clock()).pos); await sleep(100) }
  const max = Math.max(...samples)
  const wrapped = samples.some((v, i) => i > 0 && v < samples[i - 1] - 0.5)
  check('loop A-B: non supera B e ricomincia da A', max <= 1.75 && wrapped, `max ${max.toFixed(2)} giri ${wrapped}`)
  await clickTitle('Pausa')

  // Marker dal pulsante
  await clickText('Marker qui')
  await waitFor(`!!document.querySelector('input[maxlength="80"]')`)
  await typeInto('input[maxlength="80"]', 'Nota errata')
  await clickText('Aggiungi')
  await waitFor(`document.body.innerText.includes('Nota errata')`, 8000, 'marker in elenco')
  const markers = (await api('GET', `/studio/takes/${tid}/markers`, null, token)).data
  check('marker: creato e visibile', markers.length === 1 && markers[0].label === 'Nota errata', JSON.stringify(markers.map((m) => m.time_ms)))
  check('marker: bandierina sulla timeline', await evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '⚑' && b.title.includes('Nota errata'))`))

  // Commento che cita il marker (scheda Commenti)
  await clickText('Commenti')
  await waitFor(`!!document.querySelector('textarea[placeholder="Scrivi un commento…"]')`, 5000, 'scheda Commenti')
  await clickText('Cita marker')
  await waitFor(`[...document.querySelectorAll('form li button')].some(b => b.textContent.includes('Nota errata'))`)
  await evaluate(`[...document.querySelectorAll('form li button')].find(b => b.textContent.includes('Nota errata')).click()`)
  await sleep(300)
  await typeInto('textarea[placeholder="Scrivi un commento…"]', await evaluate(`document.querySelector('textarea[placeholder="Scrivi un commento…"]').value + 'qui suona Fa#'`))
  await clickText('Invia')
  await waitFor(`!!document.querySelector('[id^="c-"]')`, 8000, 'commento pubblicato')
  const comments = (await api('GET', `/studio/takes/${tid}/comments`, null, token)).data
  check('commento: contiene il token del marker', comments.length === 1 && comments[0].content.includes(`[[m:${markers[0].id}]]`), comments[0]?.content)
  // clic sul link nel commento → salta al marker e parte
  await evaluate(`window.scrollTo(0, 0)`)
  await sleep(200)
  await evaluate(`[...document.querySelectorAll('[id^="c-"] button')].find(b => b.textContent.includes('Nota errata')).click()`)
  await sleep(500)
  const afterJump = await clock()
  check('commento: il link porta il player al marker', Math.abs(afterJump.pos - markers[0].time_ms / 1000) < 0.8, `pos ${afterJump.pos}, marker ${markers[0].time_ms / 1000}`)
  await clickTitle('Pausa')

  // Taglio predefinito (pulsanti nel pannello «Regola loop», chiuso di default)
  await clickText('Regola loop')
  await clickText('Tutto')
  const setPoint = async (label, frac) => {
    const x = rect.x + rect.w * frac
    await mouse('mousePressed', x, seekY); await mouse('mouseReleased', x, seekY)
    await sleep(250)
    await clickText(label)
    await sleep(150)
  }
  await setPoint('A qui', 0.2)
  await setPoint('B qui', 0.85)
  await clickText('Salva come taglio predefinito')
  await waitFor(`document.body.innerText.includes('Taglio salvato')`, 8000, 'conferma salvataggio taglio')
  take = (await api('GET', `/studio/takes/${tid}`, null, token)).data
  check('taglio: salvato sul server', take.trim_start_ms > 600 && take.trim_end_ms > take.trim_start_ms + 1500, `${take.trim_start_ms}–${take.trim_end_ms}`)
  await go(`/studio/${pid}/takes/${tid}`)
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 15000)
  await sleep(500)
  const reloaded = await evaluate(`[...document.querySelectorAll('span.font-mono')].map(e => e.textContent.trim()).join(' | ')`)
  const c2 = await clock()
  check('taglio: il player riparte dal taglio dell\'autore', Math.abs(c2.pos - take.trim_start_ms / 1000) < 0.3, `pos ${c2.pos}, ${reloaded}`)

  // Zoom, pressione lunga, conteggio
  const zoomLabel = () => evaluate(`[...document.querySelectorAll('span')].find(e => /^×\\d/.test(e.textContent.trim()))?.textContent.trim()`)
  await clickTitle('Ingrandisci')
  await sleep(250)
  check('zoom: il pulsante ingrandisce (×2)', (await zoomLabel()) === '×2.0', await zoomLabel())
  const wr = await evaluate(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.6 } })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wr.x, y: wr.y, deltaX: 0, deltaY: -250, modifiers: 2 })
  await sleep(300)
  const z2 = Number((await zoomLabel()).replace('×', ''))
  check('zoom: Ctrl+rotella ingrandisce ancora', z2 > 2.5, `×${z2}`)
  for (let i = 0; i < 10; i++) { await clickTitle('Riduci zoom'); await sleep(60) }
  await sleep(250)
  check('zoom: si torna a tutto il contenuto', (await zoomLabel()) === '×1.0', await zoomLabel())
  await mouse('mousePressed', wr.x, wr.y)
  await sleep(750)
  await mouse('mouseReleased', wr.x, wr.y)
  await waitFor(`document.body.innerText.includes('Nuovo marker a')`, 4000, 'dialogo marker da pressione lunga')
  check('timeline: pressione lunga apre il nuovo marker', true)
  await clickText('Annulla')
  await sleep(200)
  await clickText('Ascolto') // apre il pannello (chiuso di default)
  await clickText('Conteggio spento')
  check('conteggio: attivabile', await hasText('Conteggio attivo'))
  const before = (await clock()).pos
  await clickTitle('Play')
  await sleep(1100)
  const during = (await clock()).pos
  check('conteggio: durante i click la posizione resta ferma', Math.abs(during - before) < 0.15 && (await hasText('Conteggio…')), `da ${before} a ${during}`)
  await sleep(2700)
  const after = (await clock()).pos
  check('conteggio: poi la riproduzione parte', Math.abs(after - before) > 0.3, `pos ${after}`)
  await clickTitle('Pausa')
  await clickText('Conteggio attivo')

  // S5 registrazione audio
  await go(`/studio/${pid}/record`)
  await waitFor(`document.body.innerText.includes('Attiva il microfono')`)
  await clickText('Attiva il microfono')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('Registra') && !b.disabled && b.className.includes('red'))`, 10000, 'microfono attivo')
  check('registrazione: microfono finto attivato, limite mostrato', await hasText('Durata massima'))
  await clickText('Registra')
  await waitFor(`document.body.innerText.includes('Registrazione in corso')`, 8000)
  await sleep(2600)
  await clickText('Ferma')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Salva')`, 20000, 'revisione')
  check('registrazione: revisione con player', await evaluate(`[...document.querySelectorAll('button')].some(b => b.title === 'Play')`))
  await clickText('Salva')
  await waitFor(`location.pathname.includes('/takes/')`, 25000, 'redirect dopo il salvataggio')
  const recId = await lastTakeId()
  const rec = (await api('GET', `/studio/takes/${recId}`, null, token)).data
  check('registrazione: salvata (audio, nell\'app, durata, picchi)', rec.kind === 'audio' && rec.recorded_in_app && rec.duration_ms > 2000 && rec.has_peaks, `${rec.mime} ${rec.duration_ms} ms ${rec.size} B`)
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 15000)
  check('registrazione: il file salvato si riproduce', true)

  // S6 sovraincisione sul contenuto caricato (con il taglio come loop)
  await go(`/studio/${pid}/takes/${tid}`)
  await waitFor(`document.body.innerText.includes('Registra sopra')`)
  await clickText('Registra sopra')
  await waitFor(`document.body.innerText.includes('Attiva il microfono')`)
  await clickText('Attiva il microfono')
  await waitFor(`document.querySelector('canvas') && [...document.querySelectorAll('button')].some(b => b.textContent.includes('Registra') && !b.disabled && b.className.includes('red'))`, 15000, 'base caricata e microfono attivo')
  check('sovraincisione: base caricata con loop sul taglio', await evaluate(`document.body.innerText.includes('in ripetizione da')`))
  await clickText('Registra')
  await waitFor(`document.body.innerText.includes('Registrazione in corso')`, 8000)
  await sleep(3200)
  await clickText('Ferma')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Salva')`, 25000, 'revisione sovraincisione')
  check('sovraincisione: pannello di allineamento in revisione', (await hasText('Allineamento')) && (await hasText('Base: «')))
  await clickText('+20')
  await sleep(150)
  await clickText('+20')
  await clickText('Salva')
  await waitFor(`location.pathname.includes('/takes/')`, 25000)
  const overId = await lastTakeId()
  const over = (await api('GET', `/studio/takes/${overId}`, null, token)).data
  check('sovraincisione: base, sincronismo e loop salvati', over.base_take_id === tid && over.sync_ms >= 0 && over.base_loop_end_ms > over.base_loop_start_ms,
    `sync ${over.sync_ms}, offset ${over.offset_ms}, loop ${over.base_loop_start_ms}-${over.base_loop_end_ms}`)
  check('sovraincisione: offset regolato (+40) salvato', over.offset_ms >= 40, `offset ${over.offset_ms}`)
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 20000, 'player della sovraincisione')
  check('sovraincisione: il player mostra la base e il mixer', (await hasText('Base: «')) && (await hasText('Allineamento')))
  await clickTitle('Play')
  await sleep(1200)
  check('sovraincisione: riproduzione con due motori avanza', (await clock()).pos > 0.5)
  await clickTitle('Pausa')

  // S6b catena a tre livelli: player con tutti i livelli, download delle tracce e della traccia completa (spec overdub-download)
  {
    const fd = new FormData()
    fd.append('kind', 'audio')
    fd.append('title', 'terzo livello')
    fd.append('base_take_id', String(overId))
    fd.append('sync_ms', '300')
    fd.append('offset_ms', '0')
    fd.append('base_start_ms', '0')
    fd.append('file', new Blob([fs.readFileSync(wav)], { type: 'audio/wav' }), 'terzo.wav')
    const r3 = await fetch(`${API}/studio/projects/${pid}/takes`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd })
    const third = await r3.json()
    check('catena: terzo livello caricato sopra la sovraincisione', r3.status === 201 && third.base_take_id === overId, `${r3.status}`)
    await api('PUT', `/studio/takes/${third.id}`, { trim_start_ms: 500, trim_end_ms: 3000 }, token)
    const full3 = (await api('GET', `/studio/takes/${third.id}`, null, token)).data
    check('catena: l\'API espone i due livelli sotto', full3.chain?.map((c) => c.id).join() === `${overId},${tid}`, JSON.stringify(full3.chain?.map((c) => c.id)))

    await go(`/studio/${pid}/takes/${third.id}`)
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 20000, 'player del terzo livello')
    await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim().startsWith('Ascolto')); const open = document.querySelector('[data-testid=level-volume-1]'); if (b && !open) b.click() })()`)
    await waitFor(`!!document.querySelector('[data-testid=level-volume-2]')`, 5000, 'cursori per livello')
    check('catena: un cursore di volume per livello', (await hasText('Base: «')) && (await hasText('Base della base: «riff»')),
      await evaluate(`[...document.querySelectorAll('[data-testid^=level-volume-]')].map(e => e.innerText).join(' | ')`))
    check('catena: tutti i livelli si riproducono (nessun avviso)', !(await hasText('Non si può riprodurre')) && !(await hasText('La base non si può riprodurre')))
    await clickTitle('Play')
    await sleep(1200)
    check('catena: la riproduzione con tre motori avanza', (await clock()).pos > 1.0, JSON.stringify(await clock()))
    await clickTitle('Pausa')

    await evaluate(`document.querySelector('header button[aria-label="Altre azioni"]').click()`)
    await waitFor(`!!document.querySelector('[role=menu]')`, 5000, 'menu ⋮')
    await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.includes('Scarica')).click()`)
    await waitFor(`!!document.querySelector('[data-testid=download-mix]')`, 5000, 'pannello Scarica con il mix')
    check('catena: il pannello elenca le tre tracce', (await evaluate(`[...document.querySelectorAll('[data-testid^=download-track-]')].map(e => e.dataset.testid).join()`)) ===
      [third.id, overId, tid].map((x) => `download-track-${x}`).join())
    const before = downloads.length
    await evaluate(`document.querySelector('[data-testid=download-track-${overId}]').click()`)
    for (let i = 0; i < 40 && downloads.length === before; i++) await sleep(150)
    check('catena: download di una singola traccia (la base)', downloads.length === before + 1, JSON.stringify(downloads.slice(before).map((d) => d.suggestedFilename)))

    await evaluate(`document.querySelector('[data-testid=download-mix]').click()`)
    for (let i = 0; i < 100 && downloads.length === before + 1; i++) await sleep(150)
    const mixDl = downloads[before + 1]
    check('catena: la traccia completa si scarica col nome giusto', mixDl?.suggestedFilename === 'terzo livello - completa.wav', mixDl?.suggestedFilename)
    for (let i = 0; i < 60 && mixDl && !finished.has(mixDl.guid); i++) await sleep(150)
    const mixFile = fs.readdirSync(dlDir).find((f) => f.endsWith('completa.wav'))
    if (mixFile) {
      const b = fs.readFileSync(path.join(dlDir, mixFile))
      const ch = b.readUInt16LE(22)
      const sr = b.readUInt32LE(24)
      const secs = b.readUInt32LE(40) / (sr * ch * 2)
      let loud = 0
      for (let o = 44; o < b.length; o += 2) if (Math.abs(b.readInt16LE(o)) > 2000) loud++
      check('catena: WAV valido (RIFF/WAVE, PCM 16 bit)', b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' && b.readUInt16LE(34) === 16, `${ch} canali, ${sr} Hz`)
      check('catena: la durata del mix è quella del taglio (2,5 s)', Math.abs(secs - 2.5) < 0.05, `${secs.toFixed(3)} s`)
      check('catena: il mix contiene audio', loud > 1000, `${loud} campioni forti`)
    } else check('catena: file del mix salvato', false, fs.readdirSync(dlDir).join())
    check('catena: nessun errore nel pannello', !(await evaluate(`!!document.querySelector('[data-testid=download-sheet] [role=alert]')`)))
    await evaluate(`document.querySelector('[data-testid=download-sheet] button[aria-label="Chiudi"]').click()`)
  }

  // S7 video
  await go(`/studio/${pid}/record`)
  await waitFor(`document.body.innerText.includes('Video + audio')`)
  await clickText('Video + audio')
  await clickText('Attiva fotocamera e microfono')
  await waitFor(`document.querySelector('video') && [...document.querySelectorAll('button')].some(b => b.textContent.includes('Registra') && !b.disabled && b.className.includes('red'))`, 15000, 'fotocamera attiva')
  await clickText('Registra')
  await waitFor(`document.body.innerText.includes('Registrazione in corso')`, 8000)
  await sleep(2600)
  await clickText('Ferma')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Salva')`, 25000, 'revisione video')
  await clickText('Salva')
  await waitFor(`location.pathname.includes('/takes/')`, 30000)
  const vidId = await lastTakeId()
  const vid = (await api('GET', `/studio/takes/${vidId}`, null, token)).data
  check('video: registrato e salvato', vid.kind === 'video' && vid.recorded_in_app && vid.size > 1000, `${vid.mime} ${vid.duration_ms} ms ${vid.size} B`)
  await waitFor(`(document.querySelector('video')?.readyState ?? 0) >= 1`, 15000, 'metadati del video')
  const vinfo = await evaluate(`(() => { const v = document.querySelector('video'); return { d: v.duration, w: v.videoWidth, err: v.error && v.error.code } })()`)
  check('video: il file salvato si carica nel player', vinfo.w > 0 && !vinfo.err, JSON.stringify(vinfo))
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 15000)
  await clickTitle('Play')
  await sleep(1000)
  check('video: la riproduzione avanza', (await clock()).pos > 0.3, JSON.stringify(await clock()))

  // Elenco del progetto
  await go(`/studio/${pid}`)
  await waitFor(`document.body.innerText.includes('Contenuti')`, 10000, 'schede del progetto')
  check('progetto: quattro contenuti, sovraincisione etichettata', (await hasText('sopra a «riff»')) || (await hasText('sopra a')))

  // S8 controllo BPM: tasti +/−, slider, valore salvato
  const press = async (selector) => {
    const r = await evaluate(`(() => { const b = document.querySelector(${q(selector)}); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
  const bpmField = () => evaluate(`document.querySelector('input[aria-label="BPM"]')?.value`)
  await go(`/studio/${pid}/edit`)
  await waitFor(`!!document.querySelector('input[aria-label="BPM"]')`, 10000, 'controllo BPM')
  check('BPM: parte da quello del brano', (await bpmField()) === '100', await bpmField())
  await press('button[aria-label="Aumenta BPM"]')
  await press('button[aria-label="Aumenta BPM"]')
  await press('button[aria-label="Diminuisci BPM"]')
  check('BPM: i tasti + e − cambiano di uno', (await bpmField()) === '101', await bpmField())
  await evaluate(`(() => { const el = document.querySelector('input[type=range]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '140'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await sleep(150)
  check('BPM: lo slider imposta il valore', (await bpmField()) === '140', await bpmField())
  await evaluate(`document.querySelector('input[aria-label="BPM"]').focus()`)
  await typeInto('input[aria-label="BPM"]', '999')
  await evaluate(`document.querySelector('input[aria-label="BPM"]').blur()`)
  await sleep(150)
  check('BPM: il campo riporta ai limiti (300)', (await bpmField()) === '300', await bpmField())
  await evaluate(`document.querySelector('input[aria-label="BPM"]').focus()`)
  await typeInto('input[aria-label="BPM"]', '101')
  await evaluate(`document.querySelector('input[aria-label="BPM"]').blur()`)
  await sleep(150)
  await clickText('Salva')
  await waitFor(`location.pathname.endsWith(${q('/studio/' + pid)})`, 10000, 'ritorno al brano dopo il salvataggio')
  check('BPM: salvato nel brano di prova', (await api('GET', `/studio/projects/${pid}`, null, token)).data.bpm === 101)

  // S9 registrazione con conteggio e metronomo
  await go(`/studio/${pid}/record`)
  await waitFor(`document.body.innerText.includes('Attiva il microfono')`)
  await clickText('Attiva il microfono')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('Registra') && !b.disabled && b.className.includes('red'))`, 10000, 'microfono attivo')
  check('tempo: a pannello chiuso il riepilogo mostra BPM, conteggio e metronomo', await hasText('101 BPM · conteggio no · metronomo no'))
  await clickText('Tempo') // pannello richiudibile: senza base è chiuso di default
  check('tempo: pannello visibile anche senza base, BPM del brano', (await hasText('Tempo')) && (await bpmField()) === '101', await bpmField())
  check('tempo: nessun avviso cuffie finché conteggio e metronomo sono spenti', !(await hasText('senza cuffie il microfono registra anche il click')))
  const tick = (label) => evaluate(`(() => { const l = [...document.querySelectorAll('label')].find(e => e.textContent.includes(${q(label)})); const i = l?.querySelector('input'); if (!i) return false; if (!i.checked) i.click(); return i.checked })()`)
  await tick('Conteggio prima di partire')
  await tick('Metronomo durante la registrazione')
  await sleep(200)
  check('tempo: avviso cuffie con conteggio/metronomo attivi', await hasText('senza cuffie il microfono registra anche il click'))
  await press('button[aria-label="Aumenta BPM"]')
  await sleep(1300)
  const savedBpm = (await api('GET', `/studio/projects/${pid}`, null, token)).data.bpm
  check('tempo: il BPM cambiato in registrazione si salva nel brano (creatore/admin)', savedBpm === 102, `bpm ${savedBpm}`)
  await evaluate(`window.__osc = 0`)
  await clickText('Registra')
  await waitFor(`document.body.innerText.includes('Registrazione in corso')`, 8000)
  check('metronomo: indicatore con i BPM in registrazione', await hasText('Metronomo · 102 BPM'))
  await sleep(5200)
  const osc = await evaluate(`window.__osc`)
  check('metronomo: click di conteggio (4) e di metronomo programmati', osc >= 8, `${osc} click`)
  await clickText('Ferma')
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Salva')`, 20000, 'revisione con metronomo')
  const oscAfterStop = await evaluate(`window.__osc`)
  await sleep(800)
  check('metronomo: si ferma con la registrazione', (await evaluate(`window.__osc`)) - oscAfterStop <= 1, `+${(await evaluate(`window.__osc`)) - oscAfterStop}`)
  await clickText('Salva')
  await waitFor(`location.pathname.includes('/takes/')`, 25000)
  const metroTake = (await api('GET', `/studio/takes/${await lastTakeId()}`, null, token)).data
  const expectedMs = (0.25 + (4 * 60) / 102) * 1000
  check('conteggio: il taglio iniziale parte dalla fine del conteggio', metroTake.trim_start_ms !== null && Math.abs(metroTake.trim_start_ms - expectedMs) < 500 && metroTake.trim_end_ms > metroTake.trim_start_ms,
    `taglio ${metroTake.trim_start_ms}–${metroTake.trim_end_ms}, atteso ~${Math.round(expectedMs)}`)

  // S10 testo nel brano di prova
  await go(`/studio/${pid}`)
  await waitFor(`document.body.innerText.includes('Contenuti')`, 10000, 'pagina del brano')
  check('testo: schede Contenuti, Testo, Video e Commenti nel brano di prova', (await hasText('Testo')) && (await hasText('Video')) && (await hasText('Commenti')))
  await clickText('Testo')
  await waitFor(`document.body.innerText.includes('Aggiungi testo')`, 10000, 'scheda Testo')
  await clickText('Aggiungi testo')
  await waitFor(`!!document.querySelector('textarea')`, 10000, 'editor del testo')
  await typeInto('textarea', '[Intro]\n[Am]Parole del pezzo [G]inedito')
  await clickText('Salva')
  await waitFor(`location.pathname.endsWith(${q('/studio/' + pid)})`, 10000, 'ritorno al brano dopo il testo')
  await waitFor(`document.body.innerText.includes('inedito')`, 8000, 'testo in pagina')
  const lyr = (await api('GET', `/studio/projects/${pid}`, null, token)).data.lyrics
  check('testo: salvato e mostrato con gli accordi', lyr.includes('[Am]Parole del pezzo') && (await hasText('Modifica testo')) && (await hasText('Schermo intero')))
  await clickText('Schermo intero')
  await waitFor(`document.body.innerText.includes('inedito') && !!document.querySelector('.fixed.inset-0')`, 6000, 'teleprompter')
  check('testo: lo schermo intero si apre', true)

  // S10b registrazioni nei brani del repertorio (spec song-takes): «+» → Carica file, poi sovraincisione
  const rsong = await api('POST', '/songs', { artist: 'Artista E2E', title: `Repertorio E2E ${Date.now()}`, category: 'da_provare', force: true }, token)
  const rsid = rsong.data.id
  let promoPid = null
  let promoSid = null
  try {
    await go(`/songs/${rsid}`)
    await waitFor(`!!document.querySelector('[data-testid="song-takes"]')`, 10000, 'sezione registrazioni del brano')
    check('brano: sezione «Registrazioni delle prove»', await hasText('Registrazioni delle prove'))
    await evaluate(`[...document.querySelectorAll('[data-testid="song-takes"] button')].find(b => b.textContent.includes('Aggiungi')).click()`)
    await waitFor(`!!document.querySelector('[role=menu]')`, 5000, 'menu Registra / Carica file')
    check('brano: il «+» offre Registra e Carica file', await evaluate(`(() => { const t = document.querySelector('[role=menu]').innerText; return t.includes('Registra') && t.includes('Carica file') })()`))
    await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.includes('Carica file')).click()`)
    await waitFor(`!!document.querySelector('input[type=file]')`)
    await setFile(wav)
    await waitFor(`document.body.innerText.includes('Audio ·')`, 10000, 'analisi del file (brano)')
    await clickText('Carica')
    await waitFor(`location.pathname.startsWith(${q(`/band/songs/${rsid}/takes/`)}) || location.pathname.startsWith(${q(`/songs/${rsid}/takes/`)})`, 20000, 'pagina del contenuto del brano')
    const rtid = await lastTakeId()
    const rtake = (await api('GET', `/studio/takes/${rtid}`, null, token)).data
    check('brano: contenuto creato nel brano, con forma d\'onda', rtake.song_id === rsid && rtake.project_id === null && rtake.has_peaks, JSON.stringify({ song: rtake.song_id, peaks: rtake.has_peaks }))
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 15000, 'player del contenuto del brano')
    check('brano: stesso player della Sala prove (titolo del brano in testata)', await hasText(rsong.data.title))

    await clickText('Registra sopra')
    await waitFor(`location.pathname.includes(${q(`/songs/${rsid}/record`)})`, 8000, 'registrazione sopra (brano)')
    await waitFor(`document.body.innerText.includes('Attiva il microfono')`)
    await clickText('Attiva il microfono')
    await waitFor(`document.querySelector('canvas') && [...document.querySelectorAll('button')].some(b => b.textContent.includes('Registra') && !b.disabled && b.className.includes('red'))`, 15000, 'base del brano caricata e microfono attivo')
    await clickText('Registra')
    await waitFor(`document.body.innerText.includes('Registrazione in corso')`, 8000)
    await sleep(2600)
    await clickText('Ferma')
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Salva')`, 25000, 'revisione sovraincisione (brano)')
    check('brano: pannello di allineamento in revisione', (await hasText('Allineamento')) && (await hasText('Base: «')))
    await clickText('Salva')
    await waitFor(`location.pathname.includes(${q(`/songs/${rsid}/takes/`)}) && Number(location.pathname.split('/takes/')[1]) !== ${rtid}`, 25000, 'contenuto sovrainciso del brano')
    const rover = (await api('GET', `/studio/takes/${await lastTakeId()}`, null, token)).data
    check('brano: sovraincisione salvata nel brano sopra la base', rover.song_id === rsid && rover.base_take_id === rtid && rover.recorded_in_app, JSON.stringify({ song: rover.song_id, base: rover.base_take_id }))
    await go(`/songs/${rsid}`)
    await waitFor(`document.body.innerText.includes('sopra a «')`, 10000, 'lista dei contenuti del brano')
    check('brano: la lista mostra la sovraincisione', (await evaluate(`document.querySelectorAll('[data-testid="song-takes"] [data-share-id^="take-"]').length`)) === 2)

    // Promozione: i contenuti passano al brano, il brano di prova mostra il collegamento
    const pp = await api('POST', '/studio/projects', { title: `Promo E2E ${Date.now()}` }, token)
    promoPid = pp.data.id
    const pfd = new FormData()
    pfd.append('kind', 'audio'); pfd.append('title', 'Dal progetto')
    pfd.append('file', new Blob([fs.readFileSync(wav)]), 'p.wav')
    const ptRes = await fetch(`${API}/studio/projects/${promoPid}/takes`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: pfd })
    const ptId = (await ptRes.json()).id
    await api('PUT', `/studio/projects/${promoPid}/status`, { status: 'pronto' }, token)
    promoSid = (await api('POST', `/studio/projects/${promoPid}/promote`, { title: `Promosso E2E ${Date.now()}`, artist: 'Band E2E', category: 'proposta' }, token)).data.song_id
    await go(`/studio/${promoPid}`)
    await waitFor(`document.body.innerText.includes('Vai ai contenuti del brano')`, 10000, 'collegamento ai contenuti del brano promosso')
    check('promozione: il brano di prova rimanda ai contenuti del brano', !(await hasText('Carica file')))
    // il vecchio link al contenuto del progetto porta alla pagina giusta nel brano
    await go(`/studio/${promoPid}/takes/${ptId}`)
    await waitFor(`location.pathname.includes(${q(`/songs/${promoSid}/takes/${ptId}`)})`, 10000, 'reindirizzamento del vecchio link')
    check('promozione: il vecchio link del contenuto porta al brano', true)
  } finally {
    if (promoSid) await api('DELETE', `/songs/${promoSid}`, null, token)
    if (promoPid) await api('DELETE', `/studio/projects/${promoPid}`, null, token)
    await api('DELETE', `/songs/${rsid}`, null, token)
  }

  // S11 spostamento di una cover in Prove
  const song = await api('POST', '/songs', { artist: 'Artista E2E', title: `Cover E2E ${Date.now()}`, category: 'da_provare', force: true }, token)
  const sid = song.data.id
  await api('PUT', `/songs/${sid}/lyrics`, { lyrics: '[C]Testo della cover' }, token)
  await api('POST', `/songs/${sid}/comments`, { content: 'Commento da portare' }, token)
  const fd = new FormData()
  fd.append('kind', 'audio'); fd.append('title', 'Audio da portare')
  fd.append('file', new Blob([fs.readFileSync(wav)]), 'cover.wav')
  const aud = await fetch(`${API}/songs/${sid}/takes`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd })
  check('spostamento: audio di prova caricato sulla cover', aud.status === 201, String(aud.status))
  let movedPid = null
  try {
    await go(`/songs/${sid}`)
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Sposta in Prove')`, 10000, 'azione Sposta in Prove')
    await clickTitle('Sposta in Prove')
    await waitFor(`document.body.innerText.includes('Si perdono i like')`, 8000, 'riepilogo')
    check('spostamento: il riepilogo elenca ciò che viaggia', (await hasText('il testo, 1 commento, 1 registrazione')) , await evaluate(`document.body.innerText.slice(0, 400)`))
    await clickText('Sposta')
    await waitFor(`location.pathname.includes('/studio/') && !location.pathname.includes('/songs/')`, 15000, 'apertura del brano di prova')
    movedPid = Number(await evaluate(`location.pathname.split('/').pop()`))
    await waitFor(`document.body.innerText.includes('Audio da portare')`, 10000, 'audio portato (scheda Contenuti)')
    await clickText('Commenti')
    await waitFor(`document.body.innerText.includes('Commento da portare')`, 10000, 'commento portato')
    const movedProj = (await api('GET', `/studio/projects/${movedPid}`, null, token)).data
    check('spostamento: il brano di prova ha testo, commento e audio della cover', movedProj.lyrics === '[C]Testo della cover' && movedProj.takes.length === 1 && movedProj.takes[0].title === 'Audio da portare', JSON.stringify({ lyrics: movedProj.lyrics, takes: movedProj.takes.length }))
    check('spostamento: la cover non esiste più', (await api('GET', `/songs/${sid}`, null, token)).status === 404)
    // La forma d'onda dell'audio spostato si calcola alla prima apertura e si salva sul server
    const movedTake = movedProj.takes[0]
    check("spostamento: l'audio arriva senza forma d'onda", movedTake.has_peaks === false)
    await go(`/studio/${movedPid}/takes/${movedTake.id}`)
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 20000, "player dell'audio spostato")
    let saved = false
    for (let i = 0; i < 25 && !saved; i++) { saved = (await api('GET', `/studio/takes/${movedTake.id}`, null, token)).data.has_peaks; if (!saved) await sleep(200) }
    check("spostamento: aprendolo, la forma d'onda viene salvata sul server", saved)
  } finally {
    if (movedPid) await api('DELETE', `/studio/projects/${movedPid}`, null, token)
    await api('DELETE', `/songs/${sid}`, null, token)
  }

  // S12 audio grande su rete lenta: il player si sblocca in streaming, poi passa al motore preciso a download finito
  const bigWav = path.join(tmp, 'grande.wav')
  makeWav(bigWav, 270)                                    // ~12 MB
  const bigFd = new FormData()
  bigFd.append('kind', 'audio'); bigFd.append('title', 'Audio grande'); bigFd.append('duration_ms', '270000')
  bigFd.append('file', new Blob([fs.readFileSync(bigWav)]), 'grande.wav')
  const bigRes = await fetch(`${API}/studio/projects/${pid}/takes`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: bigFd })
  const bigId = (await bigRes.json()).id
  check("audio grande: caricato senza forma d'onda", bigRes.status === 201 && (await api('GET', `/studio/takes/${bigId}`, null, token)).data.has_peaks === false)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 400 * 1024, uploadThroughput: -1 })
  const t0 = Date.now()
  await go(`/studio/${pid}/takes/${bigId}`)
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.title === 'Play' && !b.disabled)`, 40000, 'player sbloccato in streaming')
  const readyAfter = Date.now() - t0
  check('audio grande: player cliccabile in streaming, molto prima del download completo (~30 s)', readyAfter < 12000, `${readyAfter} ms`)
  await clickTitle('Play')
  await sleep(1500)
  for (let i = 0; i < 100 && !((await clock())?.pos > 0.5); i++) await sleep(200)   // avvio dello streaming (fino a 20 s)
  const bigPos = (await clock()).pos
  check('audio grande: la riproduzione in streaming avanza', bigPos > 0.5, `pos ${bigPos}`)
  await clickTitle('Pausa')
  // a download finito il file viene decodificato: la forma d'onda mancante si salva sul server
  let bigSaved = false
  for (let i = 0; i < 100 && !bigSaved; i++) {
    bigSaved = (await api('GET', `/studio/takes/${bigId}`, null, token)).data.has_peaks
    if (!bigSaved) await sleep(1000)
  }
  check("audio grande: a download finito passa al motore preciso (forma d'onda salvata)", bigSaved)
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await clickTitle('Play')
  await sleep(1500)
  const afterSwap = (await clock()).pos
  check('audio grande: dopo il cambio di motore riparte dalla stessa posizione e avanza', afterSwap > bigPos + 0.5 && afterSwap < bigPos + 6, `prima ${bigPos}, dopo ${afterSwap}`)
  await clickTitle('Pausa')

  // S13 mobile: nessuno scorrimento orizzontale, swipe tra le sezioni, nome del gruppo in testata, guida interattiva
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  const noHScroll = () => evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)
  for (const route of ['/', '/studio', `/studio/${pid}`, `/studio/${pid}/takes/${tid}`, `/studio/${pid}/record`, '/profile']) {
    await go(route)
    await sleep(1200)
    check(`mobile 360 px: nessuno scorrimento orizzontale in ${route}`, await noHScroll())
  }
  check('mobile: i filtri delle Prove stanno nello schermo (3 segmenti, nessuna area a scorrimento)',
    await (async () => { await go('/studio'); await sleep(800); return evaluate(`!!document.querySelector('[data-segment=inCorso]') && !!document.querySelector('[data-segment=archivio]') && document.documentElement.scrollWidth <= 360`) })())
  check('mobile: la barra in basso non c\'è nel player e in registrazione, e non mostra più la versione', await (async () => {
    await go(`/studio/${pid}/takes/${tid}`); await sleep(800)
    const inPlayer = await evaluate(`!document.querySelector('nav.fixed')`)
    await go('/studio'); await sleep(800)
    const noVersion = await evaluate(`!document.querySelector('nav.fixed').innerText.match(/v\\d+\\.\\d+/)`)
    return inPlayer && noVersion
  })())

  // nome del gruppo in testata
  const originalName = (await api('GET', '/admin/settings', null, token)).data.find((x) => x.key === 'band_name')?.value ?? ''
  const swipeSongs = []
  try {
    await api('PUT', '/admin/settings', { key: 'band_name', value: 'E2E Gruppo' }, token)
    await go('/')
    await waitFor(`document.querySelector('[data-testid=band-name]')?.textContent === 'E2E Gruppo'`, 8000, 'nome del gruppo in testata')
    check('gruppo: il nome impostato in Admin compare in testata e nel titolo della scheda', (await evaluate(`document.title`)).startsWith('E2E Gruppo'), await evaluate(`document.title`))
    await go('/studio')
    check('gruppo: compare anche nelle Prove', await evaluate(`document.querySelector('[data-testid=band-name]')?.textContent === 'E2E Gruppo'`))

    // guida: stato pulito, benvenuto al primo accesso
    await evaluate(`localStorage.removeItem('band_onboarding_' + JSON.parse(localStorage.band_user).id); localStorage.removeItem('band_onboarding_ctx_' + JSON.parse(localStorage.band_user).id)`)
    for (const [n, cat] of [['A', 'proposta'], ['B', 'da_provare']]) {
      const r = await api('POST', '/songs', { artist: 'E2E Swipe', title: `Brano ${n} ${Date.now()}`, category: cat, force: true, message: 'e2e' }, token)
      swipeSongs.push(r.data.id)
    }
    await go('/')
    await waitFor(`!!document.querySelector('[data-testid=welcome-card]')`, 8000, 'benvenuto')
    check('guida: al primo accesso compare il benvenuto con Inizia/Salta', await evaluate(`!!document.querySelector('[data-testid=welcome-start]') && !!document.querySelector('[data-testid=welcome-skip]')`))
    check('guida: pallino sul "?" finché non è completata', await evaluate(`!!document.querySelector('[data-testid=help-badge]')`))
    await evaluate(`document.querySelector('[data-testid=welcome-skip]').click()`)
    await sleep(400)
    check('guida: «Salta» chiude il benvenuto e toglie il pallino', await evaluate(`!document.querySelector('[data-testid=welcome-card]') && !document.querySelector('[data-testid=help-badge]')`))
    await go('/')
    check('guida: dopo «Salta» il benvenuto non ricompare', await evaluate(`!document.querySelector('[data-testid=welcome-card]')`))

    // swipe: dito verso sinistra = sezione successiva
    const activeTab = () => evaluate(`document.querySelector('[role=tab][aria-selected=true]')?.dataset.tab`)
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
    const swipe = async (x1, y1, x2, y2) => {
      await touch('touchStart', x1, y1)
      for (let i = 1; i <= 10; i++) { await sleep(20); await touch('touchMove', x1 + ((x2 - x1) * i) / 10, y1 + ((y2 - y1) * i) / 10) }
      await touch('touchEnd')
      await sleep(700)
    }
    await evaluate(`sessionStorage.setItem('band_category', 'proposta')`)
    await go('/')
    await waitFor(`document.querySelector('[role=tab][aria-selected=true]')?.dataset.tab === 'proposta'`, 5000, 'sezione Proposta')
    await swipe(300, 400, 80, 400)
    check('swipe: dito verso sinistra → sezione successiva (Proposta → Da Provare)', (await activeTab()) === 'da_provare', await activeTab())
    await swipe(80, 400, 300, 400)
    check('swipe: dito verso destra → sezione precedente (Da Provare → Proposta)', (await activeTab()) === 'proposta', await activeTab())
    await swipe(80, 400, 300, 400)
    check('swipe: oltre la prima sezione non cambia (niente giro circolare)', (await activeTab()) === 'proposta', await activeTab())
    await swipe(300, 500, 300, 250)
    check('swipe: un gesto verticale non cambia sezione', (await activeTab()) === 'proposta', await activeTab())
    await swipe(8, 400, 220, 400)
    check('swipe: un gesto che parte dal bordo dello schermo è ignorato', (await activeTab()) === 'proposta', await activeTab())
    check('swipe: il passo della guida si spunta da solo', await evaluate(`!!JSON.parse(localStorage.getItem('band_onboarding_' + JSON.parse(localStorage.band_user).id)).done.swipe`))
    await evaluate(`document.querySelector('[data-testid=help-button]').click()`)
    await waitFor(`!!document.querySelector('[data-testid=guide-panel]')`, 4000, 'pannello guida')
    check('guida: il pannello mostra 1/12 dopo lo swipe', (await evaluate(`document.querySelector('[data-testid=guide-progress]').innerText`)).trim() === '1/12')

    // completamento: tutti gli altri passi
    await evaluate(`['propose','move','like','prompter','project','take','loop','marker','comment','overdub','status'].forEach(id => window.dispatchEvent(new CustomEvent('band:onboarding', { detail: { step: id } })))`)
    await waitFor(`!!document.querySelector('[data-testid=guide-complete]')`, 4000, 'messaggio di completamento')
    check('guida: completati tutti i passi compare il messaggio di fine', (await evaluate(`document.querySelector('[data-testid=guide-progress]').innerText`)).trim() === '12/12')
    await evaluate(`document.querySelector('[data-testid=guide-close]').click()`)
    await sleep(300)
    check('guida: a guida completata il pallino sparisce', await evaluate(`!document.querySelector('[data-testid=help-badge]')`))
    await evaluate(`document.querySelector('[data-testid=help-button]').click()`)
    await waitFor(`!!document.querySelector('[data-testid=guide-restart]')`, 4000)
    await evaluate(`document.querySelector('[data-testid=guide-restart]').click()`)
    await sleep(300)
    check('guida: «Ricomincia» azzera i passi', (await evaluate(`document.querySelector('[data-testid=guide-progress]').innerText`)).trim() === '0/12')
  } finally {
    await api('PUT', '/admin/settings', { key: 'band_name', value: originalName }, token)
    for (const id of swipeSongs) await api('DELETE', `/songs/${id}`, null, token)
    await evaluate(`localStorage.removeItem('band_onboarding_' + JSON.parse(localStorage.band_user).id)`)
    await cdp.send('Emulation.clearDeviceMetricsOverride')
  }
} catch (err) {
  check('ESECUZIONE', false, err.message)
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
  else chrome.kill()
  await api('DELETE', `/studio/projects/${pid}`, null, token)
  await sleep(1500)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* profilo ancora in uso: lo ripulisce il sistema */ }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} verifiche superate`)
  const errs = [...new Set(consoleErrors)]
  console.log(errs.length ? `Errori del browser (${errs.length}):\n  ${errs.join('\n  ')}` : 'Nessun errore nella console del browser')
  process.exit(failed.length ? 1 : 0)
}
