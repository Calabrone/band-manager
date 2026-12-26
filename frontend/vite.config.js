import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'fs'

const { version } = JSON.parse(readFileSync('./package.json', 'utf-8'))

// Percorso base dell'app (con slash finale). Default /band/; override: VITE_BASE=/ npm run build
const BASE = process.env.VITE_BASE ?? '/band/'

// Gesti con la testa: i file wasm di MediaPipe si servono da public/mediapipe/wasm (copiati da node_modules,
// non versionati), così funzionano anche senza rete in sala prove. Solo il caricatore classico, non il modulo.
function mediapipeWasm() {
  const copy = () => {
    const from = 'node_modules/@mediapipe/tasks-vision/wasm'
    const to = 'public/mediapipe/wasm'
    mkdirSync(to, { recursive: true })
    for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
      if (existsSync(`${from}/${f}`)) copyFileSync(`${from}/${f}`, `${to}/${f}`)
    }
  }
  return { name: 'mediapipe-wasm', buildStart: copy }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  base: BASE,
  plugins: [
    mediapipeWasm(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // MediaPipe (wasm ~15 MB e modello) fuori dal precache: si scarica alla prima attivazione dei gesti
        globIgnores: ['**/mediapipe/**'],
        // Gestione delle notifiche push (eventi push e notificationclick), in public/push-sw.js
        importScripts: ['push-sw.js'],
        // Una navigazione verso l'API (es. «Scarica il file»: …/file?…&dl=1) deve arrivare al server:
        // senza questa esclusione il service worker risponde con index.html e il router porta alla home.
        navigateFallbackDenylist: [new RegExp(`^${BASE}api/`)],
        runtimeCaching: [
          {
            // Le chiamate API vanno sempre in rete. Gli stream dei file (audio/video, con Range) restano
            // fuori dal service worker: li gestisce il browser, che così può fare seek anche su Safari.
            // (Regex e non funzione: il service worker è generato e una funzione non vedrebbe la costante BASE.)
            urlPattern: new RegExp(`${BASE}api/(?!.*/file(?:\\?|$))`),
            handler: 'NetworkOnly',
          },
          {
            // Gesti con la testa: dopo il primo uso restano in cache e funzionano offline
            urlPattern: new RegExp(`${BASE}mediapipe/`),
            handler: 'CacheFirst',
            options: { cacheName: 'mediapipe', expiration: { maxEntries: 8 } },
          },
        ],
      },
      manifest: {
        name: 'Band Manager',
        short_name: 'Band',
        description: 'Gestione del repertorio della tua band',
        theme_color: '#1e293b',
        background_color: '#1e293b',
        display: 'standalone',
        orientation: 'portrait',
        lang: 'it',
        id: BASE,
        start_url: BASE,
        scope: BASE,
        icons: [
          { src: `${BASE}icon-192.png`,          sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `${BASE}icon-512.png`,          sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: `${BASE}icon-maskable-192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: `${BASE}icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8001',
        changeOrigin: true,
      },
    },
  },
})
