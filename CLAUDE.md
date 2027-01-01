# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development commands

### Backend (run from `backend/`)
```bash
pip install -r requirements.txt
cp .env.example .env          # set SECRET_KEY
uvicorn main:app --reload --port 8001
```

### Frontend (run from `frontend/`)
```bash
npm install
npm run dev      # :5173, proxies /api → :8001
npm run build    # outputs to dist/
```

Both servers must run together for local development. The Vite proxy in `vite.config.js` forwards `/api/*` to `:8001`.

## Produzione: hosting Aruba (PHP + SQLite)

L'app gira su **`https://www.motorn.it/band/`** (`band.motorn.it` è un redirect 301 creato dal pannello Aruba: un record A + host rewrite non funziona, Aruba instrada per host e il certificato non copre il sottodominio). Hosting Linux condiviso: solo PHP 8.5 (CGI/FastCGI), nessun RDBMS, accesso solo FTP. Il backend FastAPI (`backend/`) è la versione originale (RPi), **legacy e non più mantenuta**; quello in produzione è la riscrittura PHP in **`php-api/`**, con le stesse API, lo stesso schema SQLite e gli stessi hash bcrypt.

- **Struttura sul server** (`/www.motorn.it/band/` via FTP): `index.html`+`assets/` (build), `.htaccess` (da `frontend/public/.htaccess`), `api/` (da `php-api/`), `api/config.php` (SECRET_KEY, creato dal deploy, mai sovrascritto), `api/data/` (DB `band_manager.db` e `error.log`, protetti da `Require all denied`). Nella radice di `www.motorn.it` non c'è nulla del progetto: ogni servizio ha la sua sottocartella.
- **Credenziali FTP:** `deploy/.ftp.env` (non versionato; modello `deploy/.ftp.env.example`).
- **Router PHP:** `php-api/index.php` → `src/Routes.php` (tabella metodo/regex/handler); `Db.php` crea/migra lo schema al primo request (`PRAGMA user_version`); `Auth.php` JWT HS256 a mano; `Services.php` client curl (Groq, Genius, lyrics.ovh, Songsterr); `Enrich.php` pipeline. `allow_url_fopen` è Off: solo curl. Modello Groq: costante `Groq::MODEL` (`openai/gpt-oss-120b`, con ragionamento: usare `max_completion_tokens` larghi e `reasoning_effort: low`; con `max_tokens` bassi la risposta esce vuota).
- **Arricchimento:** non ci sono task in background. `POST /api/songs` crea il brano; il frontend poi chiama `POST /api/songs/{id}/enrich` (esegue tutta la pipeline, `ignore_user_abort`) e fa polling su `GET /api/songs/{id}`.
- **Authorization:** sotto CGI/FastCGI Apache può scartarla: il `.htaccess` la reinoltra e il frontend invia anche `X-Auth-Token`. Senza header il valore è stringa vuota, trattata come assente.
- **`Options -MultiViews`** nel `.htaccess` è necessario (altrimenti `/api/config` si risolve in `config.php`).

```bash
# Dalla cartella band-manager/ (Git Bash)
bash deploy/deploy_aruba.sh band                  # API + frontend (build con base /band/)
bash deploy/deploy_aruba.sh band --api            # solo API (+ .htaccess radice)
bash deploy/deploy_aruba.sh band --frontend       # solo frontend
bash deploy/backup_db_aruba.sh band               # scarica il DB in backups/ (farlo prima di ogni deploy API)

# Ambiente di prova (DB e config propri, www.motorn.it/band-test/)
bash deploy/deploy_aruba.sh band-test --api
```

Il deploy non tocca mai `api/config.php` né `api/data/*` (tranne `data/.htaccess`). Il frontend di `band-test` va compilato con la sua base: `export MSYS2_ENV_CONV_EXCL=VITE_BASE; VITE_BASE=/band-test/ bash deploy/deploy_aruba.sh band-test --frontend` (senza, gli asset puntano a `/band/`). Build con base diversa: `export MSYS2_ENV_CONV_EXCL=VITE_BASE; VITE_BASE=/ npm run build` (Git Bash converte altrimenti `/` in un percorso Windows).

### Prova locale con Docker (obbligatoria prima di commit, push e deploy)

Non c'è PHP installato: si prova in `deploy/local/` (php:8.3-apache, stessa logica `.htaccess` di Aruba, senza redirect HTTPS). Sito su `http://localhost:8080/band/`; il DB sta in un volume Docker (`down -v` lo azzera, poi servono di nuovo le chiavi Groq/Genius da Admin → Impostazioni).

```bash
# Dalla cartella band-manager/
(cd frontend && npm run build)                                   # base /band/
docker build -t band-local-web deploy/local                      # solo la prima volta o se cambia il Dockerfile
docker compose -f deploy/local/docker-compose.yml up -d --no-build
docker compose -f deploy/local/docker-compose.yml down           # stop (il DB resta)
```

`docker compose up --build` fallisce qui (`failed to execute bake`): costruire l'immagine con `docker build`. Il PHP si ricarica a ogni richiesta; il frontend richiede un nuovo `npm run build`. Flusso: modifica → prova su Docker → commit/push → backup DB → deploy Aruba.

### Test

```bash
# API (pytest + httpx) contro l'ambiente di prova; non lanciarli sul DB di produzione
pip install pytest httpx
cd tests/api && API_BASE_URL=https://www.motorn.it/band-test/api ADMIN_PASSWORD=... pytest -q    # ADMIN_USER se diverso da admin
# Frontend: test unitari (accordi, Sala prove, swipe, guida, temi; nessuna dipendenza, Node >= 20)
node --test tests/frontend/*.test.mjs
# End-to-end della Sala prove (Chrome headless, microfono/fotocamera finti; Node >= 22) su un sito locale o di prova, mai sulla produzione
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/studio.e2e.mjs
# End-to-end dei temi (360×780; E2E_SHOTS=<cartella> salva le schermate di tutte le pagine in tre temi)
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/theme.e2e.mjs
# End-to-end del teleprompter sincronizzato (editor dei tempi, modalità Tempi/Velocità, pedale, LRCLIB intercettata)
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/timing.e2e.mjs
# End-to-end della modalità Memoria (Studio e Suggeritore; E2E_SHOTS ed E2E_PRESET come negli altri)
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/memory.e2e.mjs
# End-to-end dei link condivisi (login con ritorno, focus, istante/loop, schede, appunti)
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/share.e2e.mjs
# End-to-end delle notifiche (campanella, storico, preferenze, avviso iPhone)
ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/notifications.e2e.mjs
# Crittografia Web Push (nel container di deploy/local)
docker exec -i local-web-1 php < tests/php/push_crypto_test.php
# Frontend: controlla base path in index.html, manifest, service worker
bash tests/frontend/check_base.sh /band/
```

L'ambiente `band-test` parte con un DB vuoto (seed `admin`/`admin123`), ma l'API obbliga l'admin con la password di default a cambiarla (`must_change_password`): al primo setup cambiarla da Profilo o con `PUT /api/auth/password`, poi passarla in `ADMIN_PASSWORD`. Per i test sul PHP non c'è PHP in locale: si deploya su `band-test` e si lancia pytest da lì.

## Deploy to RPi4 (LEGACY — non più mantenuto)

> Dal 2026-10-24 si mantiene solo la produzione su Aruba. `backend/` (FastAPI) e questo deploy non vanno aggiornati né usati, salvo richiesta esplicita; restano come riferimento storico.

- **SSH key:** `~/.ssh/rpi_strava` | **Host:** `szz@192.168.1.20` | **Path:** `/home/szz/Documents/progetti/band/`
- **Public URL:** `https://homeszz.ddns.net/band/`
- **Service:** `band-backend` (systemd, runs uvicorn on `127.0.0.1:8001` from `backend/`)
- Nginx on `:82` serves `frontend/dist/` and proxies `/band/api/` → `:8001`
- Strava's nginx on `:443` proxies `/band/` → `http://127.0.0.1:82/band/`

```bash
# Transfer files (always run from repo root, not band-manager/)
tar -czf - --exclude='__pycache__' --exclude='*.pyc' \
  --exclude='node_modules' --exclude='dist' \
  --exclude='.env' --exclude='*.db' \
  -C band-manager . | \
  ssh -i ~/.ssh/rpi_strava szz@192.168.1.20 \
  "cd ~/Documents/progetti/band && tar -xzf -"

# After Python changes
ssh -i ~/.ssh/rpi_strava szz@192.168.1.20 "sudo systemctl restart band-backend"

# After frontend changes (run npm install first if dependencies changed)
ssh -i ~/.ssh/rpi_strava szz@192.168.1.20 \
  "cd ~/Documents/progetti/band/frontend && npm run build"

# Logs
ssh -i ~/.ssh/rpi_strava szz@192.168.1.20 "sudo journalctl -u band-backend -f"

# DB backup before deploy
ssh -i ~/.ssh/rpi_strava szz@192.168.1.20 \
  "cp ~/Documents/progetti/band/backend/band_manager.db ~/Documents/progetti/band/backend/band_manager.db.bak"
```

## Architecture

**Request flow:** Browser → Strava nginx :443 (`/band/` prefix) → nginx :82 → static `dist/` or FastAPI :8001

All Python imports use relative names (`from database import ...`), so the backend **must** be started from `backend/`.

### Backend (`backend/`)

- **`main.py`** — all routes + `enrich_song_bg` background task
- **`database.py`** — SQLModel models + safe migrations in `init_db()` (ALTER TABLE / CREATE IF NOT EXISTS, never drops data)
- **`auth.py`** — JWT via `python-jose`; bcrypt used directly (not passlib, incompatible with bcrypt ≥4); JWT `sub` is a string, cast to `int` on decode
- **`modules/validation.py`** — Groq `llama-3.3-70b-versatile` (non più disponibile su Groq; la produzione PHP usa `openai/gpt-oss-120b`, vedi `php-api/src/Services.php`) validates and normalizes artist/title
- **`modules/lyrics.py`** — Genius API for `cover_url` only; **lyrics.ovh** for lyrics text (Genius blocks server-side scraping with 403)
- **`modules/chords.py`** — Songsterr JSON API for tab URL; falls back to search URL on 404
- **`modules/chords_text.py`** — Groq `llama-3.3-70b-versatile` (idem, obsoleto) generates chord-over-lyrics schema (only called when `chords_enabled` setting is `"true"`)

#### DB models

| Model | Key fields |
|---|---|
| `User` | `username`, `password_hash`, `role` (`admin`\|`member`) |
| `Song` | `artist`, `title`, `category`, `validated`, `lyrics`, `cover_url`, `chords_url`, `chords_text`, `youtube_url` |
| `AppSetting` | `key` (PK), `value` — stores `groq_api_key`, `genius_api_key`, `chords_enabled` |
| `Comment` | `song_id`, `user_id`, `content`, `parent_id` (nullable, for threads) |
| `SongLike` | `song_id`, `user_id` (unique together) |

#### API surface

```
GET  /api/config                        → { chords_enabled: bool }
POST /api/auth/login                    → { token, user }
GET  /api/auth/me
PUT  /api/auth/password                 → requires current_password + new_password (min 6); returns { ok, token, user } (token_version++ invalida i JWT precedenti)
PUT  /api/auth/profile                  → { username?, email? } (username unico case-insensitive 3-30 [A-Za-z0-9._-]; email unica, "" la cancella)
PUT  /api/auth/theme                    → { theme: {...}|null } tema dell'aspetto dell'utente (Theme::validate, 422 se non valido); risponde userOut (con `theme`)
GET  /api/auth/invite/{token}           → { valid, role?, expires_at? } (pubblico)
POST /api/auth/register                 → { token, username, email, password } → crea l'utente col ruolo dell'invito (pubblico, solo con invito valido)
POST /api/auth/forgot                   → { email } → sempre { ok: true }; manda mail(), link valido 1 h (pubblico, rate limit)
GET  /api/auth/reset/{token}            → { valid } (pubblico)
POST /api/auth/reset                    → { token, new_password } (pubblico, monouso)

GET  /api/songs                         → list, optional ?category=
POST /api/songs/validate                → { artist, title } → esito Groq + `suggestion: {artist,title,reason}|null`, NON scrive nel DB. Se non valido, `Groq::suggestCorrection` fa tool calling (`search_music` → `MusicBrainz::search`, max 3 giri, ≤40 s) e propone la correzione; il frontend mostra «Intendevi…?» + "Usa suggerimento"
POST /api/songs                         → { artist, title, category?, force?, message? } crea il record (il frontend lo chiama solo dopo validate ok, oppure con force=true per "Inserisci comunque"); enrich poi via POST /songs/{id}/enrich
GET  /api/songs/{id}
PUT  /api/songs/{id}
DELETE /api/songs/{id}                  → 204; solo chi l'ha inserito (403 altrimenti, admin compreso); l'admin solo se quell'account non esiste più
PUT  /api/songs/{id}/category
PUT  /api/songs/{id}/cover              → { source: auto|upload|official|video, video_id? } sorgente della copertina; il vecchio { video_id|null } vale ancora (video / auto)
POST /api/songs/{id}/cover/image        → multipart image (JPEG/PNG/WebP, max 2 MB) → songOut; sostituisce la precedente e riporta la scelta ad auto
DELETE /api/songs/{id}/cover/image      → elimina l'immagine caricata → songOut
GET  /api/songs/{id}/cover/image?v=&s=  → l'immagine; firma stabile senza scadenza (cambia solo con il file), 403 se alterata o superata da una nuova immagine
POST /api/songs/{id}/enrich             → re-triggers enrichment manually
PUT  /api/songs/{id}/lyrics             → { lyrics } testo a mano con accordi in linea (max 30000); "" lo svuota; lyrics_source = manual
POST /api/songs/{id}/lyrics/ocr         → multipart image (JPEG/PNG/WebP, max 4 MB) → { text, has_chords }; non salva
PUT  /api/songs/{id}/timing             → { timing: {v, src, lines:[{k, t}]} | null } tempi delle righe (Timing::validate, 422) → songOut
PUT  /api/songs/{id}/tp-speed           → { speed: 4..60 } → { tp_speed, tp_speed_at } velocità del teleprompter condivisa
GET  /api/songs/{id}/timing/lrclib      → { results: [{id, artist, title, album, duration_s, synced, lrc}] } (max 5, rate limit 20/min; 502 se LRCLIB non risponde)

GET  /api/songs/{id}/comments
POST /api/songs/{id}/comments           → body: { content, parent_id? }
PUT  /api/songs/{id}/comments/{cid}
DELETE /api/songs/{id}/comments/{cid}

GET  /api/songs/{id}/likes              → { count, liked: bool }
POST /api/songs/{id}/likes              → toggles like

GET/POST /api/songs/{id}/videos         → link video prove (GoPro): { url, title, recorded_on, note?, thumb_url? }
PUT/DELETE /api/songs/{id}/videos/{vid} → solo chi l'ha inserito (nemmeno l'admin)
POST /api/media/preview                 → { url } → { title, image } (Open Graph, best effort; mai verso IP interni)
GET  /api/songs/{id}/takes              → contenuti (registrazioni) del brano, come quelli di un brano di prova (spec song-takes)
POST /api/songs/{id}/takes              → multipart come POST /studio/projects/{pid}/takes (base_take_id: solo un contenuto dello stesso brano); le route /studio/takes/{tid}… valgono anche qui
(le vecchie /api/songs/{id}/audios… non esistono più: dalla v12 gli audio sono contenuti del brano)

GET/POST /api/studio/projects           → Sala prove: brani di prova { title, description?, bpm?, music_key? }; GET ?status=a,b (default: tutti tranne archiviato)
GET/PUT/DELETE /api/studio/projects/{pid} → solo creatore o admin per PUT/DELETE; DELETE 409 se promosso con brano esistente
PUT  /api/studio/projects/{pid}/status  → { status } idea|lavorazione|pronto|archiviato (promosso solo con promote)
POST /api/studio/projects/{pid}/promote → { title, artist, category } crea il brano (inedito) e porta il progetto a "promosso"; solo se "pronto"
POST /api/studio/projects/{pid}/takes   → multipart: file, kind (audio|video), title, description?, duration_ms?, trim_start_ms/trim_end_ms?, peaks?, recorded_in_app?, base_take_id? + offset_ms/sync_ms/base_start_ms/base_loop_start_ms/base_loop_end_ms
GET/PUT/DELETE /api/studio/takes/{tid}  → GET con peaks, file_url firmato, base e chain (catena delle basi); PUT { title?, description?, trim_start_ms+trim_end_ms (null = intero), offset_ms? } e DELETE solo all'autore (nemmeno l'admin)
GET  /api/studio/takes/{tid}/file?e=&s=[&dl=1] → stream con Range; firma con scope "take"
GET/POST /api/studio/takes/{tid}/markers, PUT/DELETE …/markers/{mid}   → { time_ms, label ≤80 }, modifica solo l'autore
GET/POST /api/studio/takes/{tid}/comments, PUT/DELETE …/comments/{cid} → { content ≤2000 }, commenti semplici, citazioni nel testo [[m:id]] / [[t:ms]]
GET  /api/studio/usage                  → { bytes, count } spazio occupato dalle prove
PUT  /api/studio/projects/{pid}/lyrics  → { lyrics } testo del brano di prova (tutti gli utenti; max 30000; "" lo svuota) → progetto completo
PUT  /api/studio/projects/{pid}/timing  → { timing | null } tempi delle righe del brano di prova → progetto completo
PUT  /api/studio/projects/{pid}/tp-speed → { speed } → { tp_speed, tp_speed_at }
POST /api/studio/projects/{pid}/lyrics/ocr → multipart image → { text, has_chords }; non salva
POST/DELETE/GET /api/studio/projects/{pid}/cover/image → copertina caricata del brano di prova (stesse regole delle cover, chiunque può cambiarla); `cover_url` in lista e dettaglio
GET/POST /api/studio/projects/{pid}/comments → commenti del brano di prova { content, parent_id? } (come le cover: un livello di risposte)
PUT/DELETE /api/studio/projects/{pid}/comments/{cid} → PUT solo l'autore, DELETE autore o admin
GET/POST /api/studio/projects/{pid}/videos → link video del brano di prova (come le cover)
PUT/DELETE /api/studio/projects/{pid}/videos/{vid} → solo chi l'ha inserito
PUT  /api/studio/takes/{tid}/analysis    → { peaks:[0-255], duration_ms } salva la forma d'onda calcolata dal browser; una tantum (non sovrascrive), chiunque; lo fa `usePlayback` alla prima apertura di un contenuto senza picchi (es. audio spostato da una cover)
POST /api/songs/{id}/to-studio          → { project_id } sposta una cover nelle Prove (solo chi l'ha proposta o admin)

GET  /api/notifications?offset=&limit=  → { items:[{id, kind, url, title, text, excerpt, actors, count, created_at, updated_at, read}], unread, has_more } (per updated_at)
GET  /api/notifications/unread          → { unread }
POST /api/notifications/read            → { ids:[…] } oppure { all:true } → { unread }
PUT  /api/auth/notify-prefs             → { song?: all|off, like?/comment?/media?: all|mine|off } → { notify_prefs }; userOut espone notify_prefs
GET  /api/push/key                      → { public_key } chiave VAPID (generata alla prima richiesta)
POST /api/push/subscriptions            → { endpoint, keys:{p256dh, auth} } upsert per endpoint (passa all'utente attuale); solo servizi push noti
DELETE /api/push/subscriptions          → { endpoint } (solo le proprie)
POST /api/push/test                     → push di prova ai propri dispositivi (409 senza dispositivi, 429 entro 10 s)
GET  /api/admin/push/capture            → solo con push_capture: restituisce e svuota le push "inviate"

GET  /api/admin/users
PUT  /api/admin/users/{id}/password     → admin resets any user's password
POST /api/admin/users/{id}/reset-link   → { url, expires_at } link di reset (1 h) da mandare in chat
GET  /api/admin/invites                 → inviti pendenti
POST /api/admin/invites                 → { role? } → { id, token, url, expires_at } (7 giorni, monouso; token in chiaro solo qui)
DELETE /api/admin/invites/{id}          → revoca
DELETE /api/admin/users/{id}
GET  /api/admin/settings
PUT  /api/admin/settings
```

#### Accesso su invito (solo PHP/Aruba)

Non c'è registrazione libera né creazione utenti con password dell'admin: l'admin genera un link `/invite/<token>` (QR incluso) da Admin → Utenti, il membro sceglie username, email e password. Token (invito e reset) = 256 bit casuali, a DB solo lo SHA-256 (`invite`, `password_reset`); scadenza, monouso, revocabili. `user.token_version` finisce nel claim `tv` del JWT: cambio/reset password invalida le sessioni precedenti. `user.must_change_password` blocca ogni route tranne `/auth/me` e `/auth/password` finché l'admin con password `admin123` non la cambia. Rate limit per IP su login e forgot (tabella `rate_hit`). Email: su Aruba `mail()` restituisce false e non consegna, quindi in produzione si usa SMTP autenticato (`Mailer::viaSmtp`, curl `smtps://smtps.aruba.it:465`) con la casella `noreply@motorn.it`: chiavi `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass`, `mail_from` in `config.php` (mai sovrascritto dal deploy; le credenziali locali stanno in `deploy/.smtp.env`, non versionato). Senza `smtp_host` ripiega su `mail()`. `app_url` opzionale, altrimenti dedotto dalla richiesta. Se la mail non arriva resta il link di reset generato dall'admin. Schema v2 (`PRAGMA user_version=2`).

#### Duplicati, brani non verificati, copertina (solo PHP/Aruba)

Schema v5 (`PRAGMA user_version=5`): `song.unverified` e `song.cover_video_id`. **Duplicati:** `Routes::assertNotDuplicate` risponde 409 `Il brano esiste già: «titolo» di artista (sezione X)` se esiste un brano con stesso artista+titolo (senza badare a maiuscole/spazi); controllato in `POST /songs/validate` (sui nomi digitati e su quelli normalizzati da Groq), `POST /songs` (anche con `force`) e `PUT /songs/{id}`. **Non verificato:** `force=true` imposta `unverified=1` (resta `validation_error` col messaggio); il frontend mostra "Non verificato" (ambra) invece di "Errore" (rosso); `Enrich::run` riuscito azzera il flag, un arricchimento fallito lo lascia. I brani forzati prima della v5 restano "Errore" finché si ricarica il testo. **Copertina:** senza `cover_url` (Genius) la copertina arriva dalla miniatura di un video di prova; `PUT /songs/{id}/cover` `{video_id}` sceglie quale (`null` = il più recente), `songOut` espone `cover_from_video`, `cover_video_id`, e `videoOut` espone `cover_thumb`. Frontend: `components/CoverPicker.jsx`. Dalla v10 si può anche caricare un'immagine (vedi «Copertina caricata e scansione su più pagine»). Test: `TestDuplicates`, `TestCoverChoice` in `tests/api/test_access.py` (i brani di test usano nomi univoci con `uniq()` di `conftest.py`).

#### Copertina caricata e scansione su più pagine (solo PHP/Aruba; spec `.kiro/specs/cover-upload-multipage-ocr/`)

Schema v10 (`PRAGMA user_version=10`): `song.cover_image` e `studio_project.cover_image` (nome casuale del file in `api/data/covers/`, protetta da `data/.htaccess` come gli audio), `song.cover_pref` (`NULL` = automatica, `upload`|`official`|`video`; con `video` vale `cover_video_id`, `NULL` = il più recente). **Sorgente** (`Routes::coverOut`): la scelta dell'utente se esiste ancora, altrimenti automatica = immagine caricata → copertina Genius → miniatura del video; `songOut` espone `cover_url`, `cover_source` (quella effettiva), `cover_pref` (`auto` o la scelta), `cover_uploaded`, `has_official_cover`, `has_video_cover`, `cover_from_video`. Caricare una nuova immagine azzera la scelta (torna automatica). **Upload:** `Routes::coverUpload()` (condiviso con `Studio.php`: tipo deciso da `getimagesize`, max 2 MB, nome casuale senza estensione); il browser ridimensiona prima (`lib/imageResize.js`: lato lungo 1000 px, JPEG). **URL:** `Media::coverUrl(scope, id, stored)` con firma HMAC senza scadenza sul nome del file (scope `cover` / `projcover`) e `Cache-Control: private, max-age=2592000, immutable`: l'URL cambia solo quando cambia l'immagine, così il browser la tiene in cache; `Media::serveCover`. **Cicli di vita:** `deleteSong`, `deleteProject` eliminano il file; `Studio::moveSong` fa passare il file dal brano al progetto (cambia solo la colonna) e, se il progetto ne aveva già una, la sostituisce; `Studio::promote` copia il file nel nuovo brano (il progetto tiene la sua). Frontend: `components/CoverPicker.jsx` (cover e, con la prop `project`, brani di prova: Carica immagine / Scatta foto / Rimuovi, selettore «Quale mostrare», griglia dei video), «Cambia copertina» sempre visibile in `SongDetail` e in `StudioProject` (`data-testid=project-cover`); il picker resta aperto dopo ogni modifica. **Scansione del testo su più pagine:** in `LyricsEdit` due azioni, «Fotocamera» (`capture="environment"`) e «Galleria» (`multiple`); le immagini aprono `components/ScanPagesSheet.jsx`, lista di pagine (max 10) con miniatura, sposta su/giù e rimuovi; «Leggi N pagine» chiama `POST …/lyrics/ocr` una pagina alla volta nell'ordine della lista (nessuna modifica al backend OCR), si ferma al primo errore, «Riprova» non rilegge le pagine già lette; i testi si uniscono con una riga vuota (`lib/scanPages.js`, stato puro e testato) e poi vale il flusso «Sostituisci / Aggiungi in coda». Test: `tests/api/test_cover_image.py`, `node --test tests/frontend/scanPages.test.mjs`, `tests/e2e/lyrics.e2e.mjs` (OCR intercettato con il dominio `Fetch` di CDP).

#### Video e audio delle prove (solo PHP/Aruba)

Schema v3 (`PRAGMA user_version=3`): tabelle `song_video` e `song_audio`. Limiti upload su Aruba misurati: 128 MB (`GET /config` → `max_upload_bytes`). `LinkPreview` (in `Media.php`) risolve l'host, rifiuta IP privati/riservati e porte diverse da 80/443, segue max 3 redirect a mano. Frontend: `components/SongMedia.jsx` (`VideoSection` e `TakeSection`). Spec: `.kiro/specs/rehearsal-media/`. Test: `tests/api/test_media.py`.

**Registrazioni nei brani del repertorio** (schema v12, `PRAGMA user_version=12`; spec `.kiro/specs/song-takes/`): un `studio_take` appartiene a un brano di prova (`project_id`) **oppure** a un brano (`song_id`), mai a entrambi (`CHECK`); tutto il resto (file in `data/studio/`, marker, commenti, sovraincisione, analisi, stream firmato) è uguale. `Db::migrateV12` ricostruisce `studio_take` (stessi id) e converte ogni riga di `song_audio` in contenuto del brano (`Studio::insertAudioAsTake`: descrizione «Registrato il gg/mm/aaaa» + nota; `rename` del file da `data/audio/` a `data/studio/`); un audio senza file resta in `song_audio` e finisce nel log; se la migrazione fallisce i file tornano indietro (`Db::$renamed`) e la transazione si annulla. `song_audio` resta (vuota) solo per sicurezza; le route `/songs/{id}/audios…` sono state tolte. **Backend** (`Studio.php`): `storeTake($col, $ownerId)` condivisa da `createTake` e `createSongTake` (la base deve avere lo stesso proprietario); `owner($take)` → titolo, percorso frontend (`/studio/1`|`/songs/1`), destinatari «mine» (creatore del progetto / proponente del brano); `getTake` espone `owner {type, id, title, bpm}`; `touchOwner` aggiorna l'attività solo dei progetti. **Ciclo di vita** (cambia solo il proprietario, niente copie): `promote` porta i contenuti al brano e il progetto promosso non ne accetta altri (409); `deleteSong` di un brano promosso li riporta al progetto, altrimenti li elimina (`Studio::removeTake`); `moveSong` li porta al progetto con un `UPDATE`. **Frontend**: `lib/takeOwner.js` (puro: `takeOwner({pid}|{id})` → `{type, id, api, base, takesApi}`, `recordPath`, `takePath`, `belongsTo`); `StudioRecord` e `StudioTake` servono anche le route `/songs/:id/record` e `/songs/:id/takes/:tid` (titolo/BPM da `take.owner`; BPM salvati solo nei progetti; `StudioTake` reindirizza al percorso giusto se il contenuto ha cambiato proprietario, così i vecchi link restano validi); `components/studio/TakeList.jsx` (`TakeRow` + lista) e `AddTakeButtons.jsx` (`useAddTake(owner)`: Registra / Carica file) usati da `StudioProject` e dalla sezione «Registrazioni delle prove» della scheda brano (il «+» apre un `Menu` con `trigger`); `TakeUpload` riceve `owner`; `LyricsTiming` usa `/songs/{id}/takes` come riferimento. Test: `tests/php/migrate_v12_test.php` (`docker exec -i local-web-1 php < tests/php/migrate_v12_test.php`, su una copia temporanea), `tests/api/test_song_takes.py`, `tests/frontend/takeOwner.test.mjs`, sezione S10b di `tests/e2e/studio.e2e.mjs`.

#### Sala prove (solo PHP/Aruba)

Sezione **Prove** (voce nella barra in basso), separata dalle cover: brani di prova con titolo provvisorio, contenuti audio/video caricati o registrati nell'app, player con loop A-B, marker e commenti. Schema v6 (`PRAGMA user_version=6`): `studio_project` (stato `idea`→`lavorazione`→`pronto`→`promosso`, `archiviato`; `song_id` dopo la promozione), `studio_take` (file in `api/data/studio/`, nome casuale senza estensione; `kind` audio/video, `trim_*` = taglio predefinito dell'autore, `peaks` JSON della forma d'onda calcolata dal client, campi della sovraincisione), `studio_marker`, `studio_comment`; chiave `band_name` in `appsetting` (Admin → Impostazioni, in chiaro) precompila l'artista nella promozione ed è esposta da `GET /config`. Backend: `php-api/src/Studio.php` (le route stanno nella tabella di `Routes.php` come `Studio::metodo`); `Media.php` ha `VIDEO_TYPES`, `studioMime(ext, kind)`, firme con scope (`audio`/`take`) e `stream()` con cartella e MIME parametrici. **Promozione:** crea il brano con `unverified=1`, `lyrics_source='manual'`, senza passare da Groq/Genius; eliminarlo dalla lista riporta il progetto a "pronto" (`deleteSong`); `songOut` espone `studio_project_id` (frontend: badge "Inedito" e link "Materiale delle prove").

**Sovraincisione:** il contenuto registrato sopra una base salva `base_take_id` e il modello di allineamento `b(t) = t − sync_ms − offset_ms + base_start_ms` (con ripiego nel loop `base_loop_*`), in `frontend/src/lib/sync.js` (unica fonte, testata). `offset_ms` è la latenza e si regola nel player (±2000 ms).

**Catena di sovraincisioni, download delle tracce e del mix** (spec `.kiro/specs/overdub-download/`, nessuna modifica allo schema): `GET /studio/takes/{tid}` espone `chain` = `[base diretta, base della base, …]` (`Studio::chainOut`: si ferma a una base mancante o a un ciclo, max 20 livelli); ogni voce ha file (URL firmato, nome, dimensione, durata, taglio) e i **propri** parametri di allineamento verso la sua base (`base` resta com'era). In `lib/sync.js`: `levelParams`, `chainTimeFor` (modello composto livello per livello) e `chainSegments` (segmenti `{at, from, dur}` per livello, lineari a tratti con partenze e loop), unica fonte per player e mix. **Player:** `usePlayback` ha un motore Web Audio per livello (`chainOf(take)`; loop di un livello = `base_loop_*` del contenuto che lo usa come base), `syncAll`/`syncLevel` (ingresso futuro da `chainSegments`), deriva ogni 250 ms per livello, giro del loop di un livello → riallinea i livelli sopra; `setVolume('main'|k)`, `getVolumes()`; `LoopPlayer` mostra un cursore per livello (`levelLabel`: «Questo contenuto», «Base», «Base della base», «Base (livello N)») ed espone `getMixState()`. **Download:** voce «Scarica…» del menu ⋮ di `StudioTake` → `components/studio/DownloadSheet.jsx`: una riga per traccia (file originale con `&dl=1`) e, con una base, «Traccia completa (WAV)»: `lib/mixExport.js` scarica e decodifica i livelli (limite `BUFFER_MAX_BYTES` per file, l'audio dei video si decodifica uguale), `lib/mixdown.js` (puro: `mixRange` = taglio dell'autore o tutto, `mixChannels`, `normalize` se il picco supera 1, `encodeWav` PCM 16 bit, `wavFileName` «titolo - completa.wav») con volumi e allineamento attuali del player; tutto nel browser, avanzamento e Annulla. In registrazione («Registra sopra») si sente ancora solo il contenuto su cui si registra. Test: `tests/api/test_takes_chain.py`, `node --test tests/frontend/mixdown.test.mjs`, sezione S6b di `tests/e2e/studio.e2e.mjs`.

Frontend: pagine `Studio`, `StudioProject`, `StudioProjectEdit`, `StudioTake`, `StudioRecord` (route `/studio…`); `components/studio/` (`LoopPlayer`, `Timeline` su canvas, `usePlayback`, `MarkerList`, `StudioComments`, `TakeUpload`, `PromoteDialog`, `ui.jsx`); `lib/` pure e testate con `node --test`: `loop.js` (loop, zoom), `refs.js` (citazioni nei commenti), `peaks.js`, `sync.js`, `countin.js`, `recorder.js`, `probe.js`; `lib/engines.js` ha i due motori (Web Audio per l'audio ≤ 60 MB con loop senza stacchi, elemento media per video e file grandi). Registrazione con `MediaRecorder`: mp4 dove supportato, webm di ripiego; si ferma da sola al 95% del limite di upload. Il service worker lascia fuori gli stream `…/file` (regex in `vite.config.js`: il Range di Safari non passa bene dal SW).

**Metronomo, BPM, testo, spostamento** (schema v7, `PRAGMA user_version=7`; spec `.kiro/specs/studio-extras/`): `studio_project.lyrics` (stesso formato ChordPro delle cover, nessuna ricerca online), tabelle `studio_project_comment` (con `parent_id`) e `studio_project_video` (stesse colonne di `comment`/`song_video`, separate perché lì `song_id` è `NOT NULL`). Il testo del progetto si copia nel brano alla promozione. `Routes::cleanLyrics`, `ocrUpload`, `videoCreateFields`, `videoEditFields`, `videoThumb` sono pubblici e condivisi con `Studio.php`. **`Studio::moveSong`** (`POST /songs/{id}/to-studio`, solo `proposed_by_id` o admin) in una transazione `BEGIN IMMEDIATE`: crea il progetto in stato `idea` (creatore = chi aveva proposto il brano) oppure, se il brano era stato promosso, riporta in `idea` il progetto originale (`song_id=NULL`; il testo del brano sostituisce quello del progetto se non è vuoto); copia commenti (con mappa dei `parent_id`, autore e date), link video e testo; i contenuti del brano passano al progetto (dalla v12 cambia solo `song_id` → `project_id`, con marker, commenti e sovraincisioni; forma d'onda mancante calcolata dal client alla prima apertura); elimina il brano con like e copertina (l'immagine caricata, se c'è, passa al progetto). Se qualcosa fallisce i file tornano indietro e la transazione si annulla. Frontend: `lib/metronome.js` (`clampBpm`, `beatTimesInWindow`, `tapTempo`, `createMetronome` con scheduler a lookahead di 25 ms; `scheduleClick` sta in `countin.js`), `components/studio/BpmControl.jsx` (−/+ con ripetizione, campo, slider 40–300, Tap; usato in `StudioRecord` e `StudioProjectEdit`). In `StudioRecord` il pannello **Tempo** vale anche senza base: conteggio, metronomo continuo in fase con il conteggio, battiti per battuta (2–7), volume; preferenze in `localStorage` `studio_record_tempo`; il click esce solo dalle cuffie (non entra nel file); nella registrazione semplice il taglio iniziale proposto è la fine del conteggio; un cambio di BPM si salva nel progetto (creatore/admin, debounce 800 ms). **Avvio rapido del player:** per un audio `usePlayback` apre prima un `<audio>` con `preload=metadata` (pronto in meno di un secondo), poi avvia il download+decodifica per il motore Web Audio; quando il buffer è pronto passa ai motori preciso (loop senza stacchi) senza interrompere l'ascolto (se sta suonando aspetta la pausa). Se i metadati non arrivano entro 8 s si aspetta il download completo come prima; la forma d'onda mancante si salva con `PUT /studio/takes/{tid}/analysis`. Le preferenze del tempo in registrazione stanno in `localStorage` `studio_record_tempo`, distinte da quelle del conteggio del player (`studio_countin`). `LyricsEdit`, `Teleprompter` (`storageId`), `CommentSection` e `VideoSection` (`basePath`) servono sia le cover sia i progetti (route `/studio/:pid/lyrics`). Azione «Sposta in Prove» in `SongDetail`. Test: `tests/api/test_studio_extras.py`, `tests/frontend/metronome.test.mjs`.

Spec: `.kiro/specs/rehearsal-studio/`. Test: `tests/api/test_studio.py`, `node --test tests/frontend/studio.test.mjs tests/frontend/engines.test.mjs`, end-to-end in browser reale `tests/e2e/studio.e2e.mjs` (upload, loop, marker, commenti, registrazione audio/video, sovraincisione). Nota: in `deploy/local` (Docker) il volume del DB nasconde `data/.htaccess`, quindi due test di `test_api.py::TestSecurity` falliscono solo lì (su Aruba lo copia il deploy).

#### Testo a scorrimento, accordi sul testo, OCR (solo PHP/Aruba)

Schema v4 (`PRAGMA user_version=4`): `song.lyrics_source` (`NULL` = automatico da lyrics.ovh, `manual` = scritto a mano o da OCR). Gli accordi manuali stanno **dentro `song.lyrics`** in formato ChordPro in linea (`[Am]Quando sei [G]qui`, sezioni su riga propria `[Ritornello]`), sempre in notazione anglosassone; si vedono a prescindere da `chords_enabled`, che governa solo `chords_text` (AI) e la tablatura. `Enrich::run` non tocca un testo `manual` e non cancella un testo esistente se lyrics.ovh non risponde. OCR: `Groq::ocrLyrics` con modello di visione `Groq::VISION_MODEL` (`qwen/qwen3.8-27b`), sostituibile da Admin con l'impostazione `groq_vision_model`; l'immagine non viene conservata, rate limit `ocr`. `GET /config` espone `ocr_available`. Frontend: `lib/chordpro.js` (unica fonte del formato: parse, `setChord`, conversione dall'italiano, `fromChordSheet` per accordi scritti sulla riga sopra), `components/LyricsView.jsx` (accordi sopra le parole), `components/Teleprompter.jsx` (tutto schermo, velocità in righe/min per brano e caratteri in `localStorage`), `components/ChordPicker.jsx`, `pages/LyricsEdit.jsx` (route `/songs/:id/lyrics`). Spec: `.kiro/specs/lyrics-teleprompter/`. Test: `tests/api/test_lyrics.py`, `node --test tests/frontend/chordpro.test.mjs`. **Più accordi per parola, sillabe, accordi composti** (solo frontend, nessuna modifica al formato né al backend; spec `.kiro/specs/chord-syllables/`): una parola può avere più accordi (`a[C]mo[G]re`, `qui[G]` = accordo dopo l'ultima sillaba). Toccando una parola con testo, `LyricsEdit` apre `components/WordChordSheet.jsx`: una casella per sillaba (o per lettera con «Dividi per lettera») più la fine della parola, anteprima, e il selettore; "Conferma" passa al punto seguente senza accordo; le modifiche vanno subito nel testo dell'editor (si salva con Salva). Un accordo isolato (senza testo) apre ancora `ChordPicker`. In `lib/chordpro.js`: `syllabify` (euristica italiana senza dizionario, elisioni, iato per mia/mio/zio…; la somma delle sillabe è sempre la parola), `wordSlots` (sillabe/lettere + gli accordi già presenti anche fuori da un confine di sillaba + fine parola), `setChordAt`/`setWordChords` (riscrivono solo la parola, `srcStart`/`srcEnd` in `parse()`), `needsHyphen` (trattino in `LyricsView` tra parti della stessa parola quando l'accordo è più largo del testo), `buildChord`/`decomposeChord` con `TRIADS`/`EXTENSIONS`/`ALTERATIONS`. `ChordPickerBody` compone l'accordo da nota, tipo (magg./m/dim/aug/sus2/sus4), estensione (6/7/maj7/9/maj9/11/13) e aggiunte/alterazioni (add9, add11, b5, #5, b9, #9, #11, b13; le b/# restano disattivate senza tipo o estensione per non confondersi con Do bemolle: `Cb5`); il campo libero resta per il resto. Più accordi consecutivi all'inizio di una parola (`[C][G]do`) sono già parole separate per il parser: il pannello tocca solo l'ultimo. E2E: `ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/lyrics.e2e.mjs` (`E2E_SHOTS=<cartella>` salva le schermate, `E2E_PRESET=<tema>` le fa con quel tema).

#### Teleprompter sincronizzato (solo PHP/Aruba; spec `.kiro/specs/teleprompter-sync/`)

Schema v11 (`PRAGMA user_version=11`): `lyrics_timing` (JSON), `tp_speed`, `tp_speed_at` su `song` e `studio_project`; `songOut` e il dettaglio del progetto li espongono con `Timing::out`, `projectOut` ha `has_timing`. **Formato** `{ v:1, src: lrclib|tap|mixed, lines:[{ k, t }] }`: una voce per riga cantata (`parse()` ChordPro: `type==='line' && hasText`), `k` = `lineKey` (testo senza accordi, minuscolo, senza accenti né punteggiatura, ≤200), `t` = ms 0–3 600 000 o `null`, non decrescenti (altrimenti 422), ≤1000 righe, ≤100 KB. **Il numero di riga non si salva:** il client riabbina sempre tempi e testo corrente (`remap` = allineamento monotono stile Needleman–Wunsch, `similarity` ≥ 0,55 = media di Jaccard sulle parole e Levenshtein), così modificare il testo non sposta i tempi; `PUT …/lyrics` non tocca il timing. `promote` e `moveSong` copiano timing e velocità. Backend: `php-api/src/Timing.php` (`Timing::validate/out/fromBody/speedFromBody` e la classe `Lrclib::search`: `lrclib.net/api/search` per titolo+artista, poi `q=`; prima i risultati con tempi; si inviano solo artista e titolo). Frontend: `lib/lrc.js` (`parseLrc`: più tag per riga, `[offset:]`, metadati), `lib/lyricsTiming.js` (unica fonte, pura: `sungLines`, `align`, `fromLrc`, `remap`, `fillTimes` (interpola i `null`, passo 3 s ai bordi), `toTiming` (tempi fuori ordine → `null`), `scrollAt`/`lineAt`/`timeAtY` (la riga resta ferma e scivola alla seguente nell'ultimo secondo), `createClock` (tempo della band = fattore 0,8–1,2), `editorReducer`, `keyMap`, `readSpeedPref`/`pickSpeed`, `formatMs`). **Editor** `pages/LyricsTiming.jsx` (route `/songs/:id/timing`, `/studio/:pid/timing`; ingresso `components/TimingLink.jsx` sopra il testo): riferimento = audio delle prove o contenuti del progetto (in un `<video>` nascosto) oppure cronometro; «Registra i tempi» (conteggio 3 s; tocco/spazio/PagGiù/→ segna, ←/PagSu annulla; finisce da sola all'ultima riga), «Riprendi dalla riga N», correzione per riga (±0,1/±1 s, Ora, stima, togli), sposta tutto, anteprima con riga evidenziata, «Cerca tempi online» (solo cover; avviso se la durata differisce di oltre 5 s dall'audio scelto). **Teleprompter:** due modalità. `Tempi` (se c'è timing): riga corrente sulla linea di lettura al 35%, `data-state` active/past/next sulle righe di `LyricsView`, ±1 s, tempo della band ±2%, «Salta all'attacco» = 3 s prima della prima riga, tocco su una riga in riproduzione = riallinea, dito/rotella riallineano l'orologio. `Velocità`: righe/min come prima. `LyricsView` ha `data-li` = indice nel `parse()` completo anche con «Accordi no» (non usa più `stripChords`), `activeLi`, `onLineClick`. Preferenze del dispositivo: `band_tp_mode_<id>`, `band_tp_factor_<id>`, `band_tp_speed_<id>` = `{v, at}` (il vecchio numero si legge ancora); vince la velocità più recente fra dispositivo e server, che si salva con debounce 2 s e alla chiusura. Tasti/pedale (`keyMap`): Tempi → →/PagGiù +1 s, ←/PagSu −1 s, ↑/↓ tempo della band; Velocità → ↑/→/PagGiù più veloce, ↓/←/PagSu più lento; spazio/Invio avvia/ferma; pannello «Comandi» nel teleprompter. Test: `node --test tests/frontend/lrc.test.mjs tests/frontend/lyricsTiming.test.mjs`, `tests/api/test_timing.py`, `tests/e2e/timing.e2e.mjs` (le GET passano dal service worker: per intercettarle serve `Network.setBypassServiceWorker`).

**Gesti con la testa (Fase 2, solo frontend):** nel teleprompter, link «Gesti» accanto a «Comandi» → `GesturePanel` (attiva/spegni, sensibilità bassa/media/alta = soglia 22°/16°/11°, Ricalibra, miniatura della fotocamera); `GestureIndicator` in alto a destra sempre visibile (`data-phase` calibrating/idle/charging/fired/noface, `data-count` = comandi eseguiti). Testa inclinata a destra e tenuta 0,4 s = come → (Tempi +1 s, Velocità più veloce), a sinistra = come ←; tenendola il comando si ripete ogni 0,6 s; per un nuovo gesto bisogna tornare a metà soglia; avvio/pausa non si comandano con la testa. `lib/headGesture.js` (puro e testato: `createGestureDetector` con calibrazione del neutro nel primo secondo, media mobile, tenuta, ripetizione, riarmo, faccia persa > 0,5 s; `rollFromEyes`), `lib/headTracker.js` (caricato con `import()` solo all'attivazione: `getUserMedia` frontale 320×240, MediaPipe Tasks Vision `FaceDetector` con `blaze_face_short_range.tflite`, GPU con ripiego CPU, ~15 fps con `requestVideoFrameCallback`; roll dagli occhi, keypoint 0 e 1; il fotogramma non è specchiato, quindi testa a destra = roll negativo → `HEAD_SIGN = -1` in `components/HeadGestures.jsx`), `components/HeadGestures.jsx` (`useHeadGestures`: fotocamera spenta con l'app in secondo piano o il teleprompter chiuso; preferenze in `localStorage` `band_tp_gestures` = `{on, sensitivity}`). **Asset:** il modello `.tflite` è versionato in `frontend/public/mediapipe/`; i wasm (`vision_wasm_internal.js/.wasm`, ~15 MB) li copia da `node_modules` il plugin `mediapipeWasm` di `vite.config.js` in `public/mediapipe/wasm/` (non versionata); sono esclusi dal precache (`globIgnores`) e salvati alla prima attivazione nella cache `mediapipe` (`CacheFirst`), così funzionano offline. `.htaccess` dichiara `AddType application/wasm .wasm` (+ deflate). Nessuna immagine lascia il dispositivo. **Test:** `node --test tests/frontend/headGesture.test.mjs`; in `tests/e2e/timing.e2e.mjs` `window.__BAND_FAKE_ROLL__ = (ms) => gradi|null` (iniettato prima del caricamento) sostituisce fotocamera e modello; una parte usa la fotocamera finta di Chrome (`--use-fake-device-for-media-stream`) per verificare che wasm e modello si carichino dal sito.

#### Modalità «Memoria»: Studio e Suggeritore (solo frontend; spec `.kiro/specs/lyrics-memory/`)

Nel teleprompter, link «Memoria» accanto a «Comandi» e «Gesti» → `MemoryPanel` con tre viste (`data-view` = `text`|`study`|`cue`), indipendenti dalla modalità Tempi/Velocità. **Studio:** livelli 0–4 (intero, ~40% di parole mancanti, iniziali, prima parola, vuoto); tocco su una riga = scoperta/nascosta (dal livello 1 il tocco non avvia e non riallinea), in modalità Tempi le righe già cantate si scoprono da sole; i buchi del livello 1 dipendono da un `seed` nuovo a ogni apertura e con «Ricomincia». Le parole nascoste sono testo vero trasparente (`[data-masked]`), quindi le righe non si spostano e le misure della modalità Tempi restano valide. **Suggeritore** (`CuePrompter`, strato sopra il testo, che resta montato con `visibility: hidden` e continua a essere guidato dall'unico orologio): prime 1–4 parole della riga; *A tempo* (con timing) l'attacco compare 1–4 s prima (secondi reali) e nelle pause oltre 8 s c'è il conto alla rovescia; *A mano* si avanza con tocco/pedale/testa. Accordi facoltativi (pulsante chitarra, preferenza separata da quella del testo): riga in corso con tutti gli accordi + seguente, e le righe di soli accordi (intro, assolo, finale) legate alla riga cantata che le precede; i caratteri si riducono da soli per stare nello schermo. **Comandi:** ←/PagSu/testa a sinistra = soccorso (riga intera), di nuovo = −1 s o riga precedente; →/PagGiù/testa a destra = +1 s o riga seguente; le ripetizioni (`KeyboardEvent.repeat`, flag `repeat` di `createGestureDetector`) sono ignorate solo nel suggeritore. **Codice:** `lib/lyricsMemory.js` (unica fonte, pura: `maskLine`, `cueMask`, `cueLines`, `chordTail`, `cueAt`, `cueBlocks`, `cueReducer`, `cueKeyMap`, `readMemoryPref`/`readCuePref`); `LyricsView` ha la prop `maskFor` ed esporta `LyricLine`. **Preferenze** (solo dispositivo): `band_tp_memory_<id>` = `{view, level, advance}`, `band_tp_cue` = `{words, lead, font, chords, chordFont}`. Test: `node --test tests/frontend/lyricsMemory.test.mjs`, `tests/e2e/memory.e2e.mjs`.

#### UX mobile, swipe, guida e nome del gruppo (solo frontend; spec `.kiro/specs/mobile-ux/`)

Pensata per schermi da 360 px (nessuno scorrimento orizzontale: lo verifica l'e2e). **Componenti** in `components/ui/`: `Tabs` (schede con conteggio e indicatore che segue il dito), `Segmented`, `Collapsible` (stato in `localStorage`, riepilogo a pannello chiuso), `Menu` (⋮: bottom sheet sotto 640 px), `ActionBar` (barra fissa in basso con safe area), `Fab`, `AppHeader`, `SwipeTabs`; `components/studio/StatusStepper`. **Layout:** Prove = 3 segmenti (In corso/Promossi/Archivio) con una sola chiamata `GET /studio/projects?status=<tutti>` e sezioni per stato (`lib/studioGroups.js`); brano di prova a schede Contenuti/Testo/Video/Commenti (scheda ricordata in `sessionStorage`, conteggi da `onCount` di `VideoSection`/`CommentSection`); player a livelli (loop A‑B in una riga + «Marker qui», pannelli «Regola loop» e «Ascolto»); registrazione con `ActionBar` (Registra/Ferma sempre visibili) e pannelli Tempo/Info richiudibili; `StudioTake` e `StudioRecord` senza `BottomNav`; la versione sta in Profilo e nella guida. **Swipe:** `SwipeTabs` + `lib/swipe.js` (logica pura testata: dito a sinistra = sezione successiva, asse bloccato dopo 10 px, soglia 60 px o gesto rapido, zona morta di 20 px ai bordi, nessun giro circolare; ignora input/canvas/`[data-no-swipe]`/aree con scorrimento orizzontale); l'indicatore si muove con la variabile CSS `--swipe-progress` su `<html>` (niente re-render). Usato in Repertorio, Prove e brano di prova. **Nome del gruppo:** `context/ConfigContext.jsx` legge `GET /config` dopo il login (`bandName`, `refreshConfig`; Admin lo richiama dopo aver salvato `band_name`), `AppHeader` lo mostra sopra il titolo e imposta `document.title`; l'ultimo nome noto sta in `localStorage` `band_name_cache` e serve alla pagina di login (il server non lo espone senza accesso). **Guida «Primi passi»:** `lib/onboarding.js` (12 passi in due gruppi Repertorio/Sala prove, stato puro: `markDone`, `progress`, `resolveTarget`, `load`/`serialize`), `context/OnboardingContext.jsx` (stato per utente in `localStorage` `band_onboarding_<id>`, ultimo sid/pid/tid in `band_onboarding_ctx_<id>`, nessun dato sul server), `components/onboarding/` (`WelcomeCard`, `GuidePanel`, `HelpButton` con pallino, `Spotlight` che evidenzia `[data-tour="…"]`). I passi si spuntano da soli con `trackStep(id)` (evento `band:onboarding`) lanciato dopo l'azione riuscita; saltare o completare toglie il pallino, «Ricomincia» azzera. Test: `tests/frontend/{swipe,studioGroups,onboarding}.test.mjs`; l'e2e emula 360×780 con touch (swipe, guida, nome del gruppo, nessuno scorrimento orizzontale).

#### Temi e aspetto (spec `.kiro/specs/themes/`)

Ogni utente sceglie un tema (Profilo → Aspetto) e lo personalizza; vale per tutta l'app. **Meccanismo:** in `tailwind.config.js` le palette `gray`, `brand` (`purple` = alias di `brand`), `red`, `green`, `amber`, `yellow`, `blue`, `sky` sono variabili CSS `rgb(var(--<famiglia>-<gradino>) / <alpha-value>)`; `white` = `--ink` (testo più forte: bianco nei temi scuri, quasi nero nei chiari), `black` = `--scrim` (sempre nero), `on-accent` (testo sui pulsanti `bg-brand-*`), `on-solid`/`on-scrim` (sempre bianco: pieni di stato, sopra immagini/video, QR); `borderRadius` e `fontFamily.sans` sono variabili. Le classi esistenti non cambiano. **Motore:** `lib/theme.js` (puro, unica fonte; OKLCH) genera le variabili dalla config `{ v, preset, accent, tint{hue,amount}, contrast, font, scale, radius }`; i gradini hanno luminosità per **ruolo** (50–200 testo forte, 300–500 testo secondario, 600–700 pulsanti/bordi, 800–950 superfici/sfondo), così nei temi chiari `gray-950` è lo sfondo chiaro e `text-red-400` un rosso scuro. `contrastFailures` + correzione dell'accento (`resolveAccent`: testo bianco, oppure accento scurito, oppure testo scuro per accenti chiari) garantiscono AA. Preset in `lib/themePresets.js`: `sala` (predefinito = palette Tailwind letterale, pixel identici a prima), `palco`, `valvole`, `mezzanotte`, `spartito` e `giorno` (chiari), `auto` (`sala`/`giorno` secondo `prefers-color-scheme`). I valori di partenza in `index.css` (`:root`) devono coincidere con `buildVars(DEFAULT_THEME)` (lo verifica il test). **Runtime:** `lib/themeRuntime.js` (`applyTheme`: `setProperty` su `<html>` — non `cssText`, lì vive anche `--swipe-progress` —, `data-mode`/`data-theme`, `color-scheme`, `meta theme-color`, evento `band:theme`, caratteri `@fontsource` caricati a richiesta e in precache `woff2`); cache del dispositivo `band_theme` (config) e `band_theme_css` (variabili serializzate, con entrambe le varianti per `auto`) letta dallo **script inline in `index.html`** prima del bundle (niente lampi, anche al login). `context/ThemeContext.jsx`: anteprima immediata, salvataggio con debounce 800 ms su `PUT /auth/theme` (`saveState`, `retry`, salvataggio forzato su `visibilitychange`), rilettura di `/auth/me` all'avvio; utente senza tema sul server → `sala` (non il tema rimasto da un altro utente). Il canvas della `Timeline` legge le variabili e ridisegna su `band:theme`; `userColor` usa `--user-l`. Il manifest PWA resta statico. Backend: schema v8 (`user.theme` JSON), `php-api/src/Theme.php`, `userOut` espone `theme`. **Regola per il nuovo codice:** niente esadecimali né `text-white` su pulsanti pieni: palette + `text-on-accent` (accento) / `text-on-solid` (stati). Test: `tests/frontend/theme.test.mjs`, `tests/api/test_theme.py`, `tests/e2e/theme.e2e.mjs`.

#### Condivisione con link diretti (solo frontend; spec `.kiro/specs/share-links/`)

Ogni contenuto ha un'azione «Condividi» (icona `Share2`): pannello nativo (`navigator.share`) → appunti con toast «Link copiato» → dialog con il link da copiare a mano. I link valgono solo per i membri (nessun accesso pubblico, nessuna modifica al backend). **Formato** (URL assoluto da `location.origin + BASE_URL`): `/?cat=<categoria>`, `/studio?seg=inCorso|promossi|archivio`, `/songs/:id[?focus=lyrics|media|comments|audio-<id>|video-<id>|comment-<id>]`, `/studio/:pid[?tab=contenuti|testo|video|commenti | ?focus=take-<id>|video-<id>|comment-<id>]`, `/studio/:pid/takes/:tid[?t=<ms> | ?a=<ms>&b=<ms> | ?focus=marker-<id>|comment-<id>]`. **Moduli:** `lib/share.js` (puro e testato: `buildSharePath`, `shareUrl`, `parseFocus`, `parseTime`, `parseLoop`, `pickKey`, `safeNext`, `shareText`), `lib/useShare.js`, `lib/useDeepLink.js` (`useDeepLink` legge i parametri una volta al montaggio; `consume()` toglie `focus/t/a/b` con `replace`; `useViewParam` toglie `cat/seg/tab` dopo l'apertura, perché da lì vale la scelta in `sessionStorage`; `useFocusTarget` scorre fino a `[data-share-id="<kind>-<id>"]`, aggiunge la classe `share-flash` per 2 s, oppure mostra «Elemento non più disponibile»), `context/ToastContext.jsx` (`showToast`, `showLink`), `components/ShareButton.jsx` (`ShareButton` icona, `ShareAction` voce testuale). Nuovi elementi condivisibili: aggiungere `data-share-id` e attendere che i dati siano caricati prima di `useFocusTarget` (`onCount` di `VideoSection`/`CommentSection`, `onLoaded` di `SongMedia`). **Player:** `LoopPlayer` accetta `initial={ time | loop }` (applicato quando il motore è pronto, limitato alla durata; un istante fuori dal taglio dell'autore disattiva il loop), espone `getLoop()` e `onLoopChange`; attributi `data-status`, `data-loop`, `data-testid=player-time` per i test. **Login con ritorno:** `ProtectedRoute` e l'interceptor 401 mandano a `/login?next=<percorso>`; `Login` accetta solo `safeNext` (percorso interno, niente `//`, schemi o `/login`). Test: `node --test tests/frontend/share.test.mjs`, `ADMIN_PASSWORD=... E2E_SITE=http://localhost:8080/band node tests/e2e/share.e2e.mjs`.

#### Notifiche push e storico (solo PHP/Aruba; spec `.kiro/specs/push-notifications/`)

Schema v9 (`PRAGMA user_version=9`): `push_subscription` (endpoint unico, chiavi del browser, `fail_count`), `notification` (per destinatario: `kind` song_new|project_new|promoted|like|comment|media, `target_type`/`target_id`, `group_key`, `actors` JSON, `count`, `title` snapshot, `excerpt`, `url` route frontend, `read_at`, `pushed_at`), `user.notify_prefs`. **Eventi** (solo questi): nuovo brano, nuovo brano di prova, promozione, like, commenti (brano, brano di prova, take), video, audio, take; chi agisce non riceve nulla. `Notify::event(kind, targetType, targetId, actor, {title, url, owners, excerpt})` va chiamato **dopo** il salvataggio (e fuori da altre transazioni: apre la sua); non fa mai fallire l'azione. **Raggruppamento:** stesso `group_key` non letto e aggiornato da < 30 min (`GROUP_WINDOW`) → si fonde (attori, `count`, url all'elemento più recente); `promoted` mai; un like tolto esce dal gruppo (`retractLike`); al massimo una push ogni 3 min per gruppo (`PUSH_INTERVAL`), la push ha `tag` = `group_key` (sostituisce la precedente sul dispositivo, `renotify` solo per gruppi nuovi). Testi solo in `Notify::text()` (titolo tra «», il frontend lo evidenzia con `splitTitle`). `Notify::forget` nei delete di brano/progetto/take e in `moveSong`; `forgetUser` in `adminDeleteUser`; `purge` giornaliera (lette > 30 gg, tutte > 90 gg). Preferenze `all|mine|off` («mine» = proponente/creatore, autore del take, autore del commento a cui si risponde). **`Push.php`:** Web Push senza librerie: VAPID ES256 (chiave in `appsetting` `vapid_public`/`vapid_private` come scalare d, nascoste e non modificabili da Admin → Impostazioni), cifratura RFC 8291 `aes128gcm` con `openssl_pkey_derive` + `hash_hkdf`; allowlist host (FCM, Mozilla, Apple, Windows) solo https; invio con `curl_multi` nello shutdown. Su Aruba (`cgi-fcgi`) non c'è `fastcgi_finish_request`: `Http::send`, se ci sono push in coda, chiude la risposta con `Content-Length` + `Connection: close` + `flush()`; 404/410 eliminano la sottoscrizione, 5 errori di fila pure. **Modalità cattura** (`'push_capture' => true` in `config.php`: Docker locale e band-test, mai produzione): niente rete, le push vanno in `data/push_capture.jsonl`, lette da `GET /admin/push/capture`; host fittizio `push.test.invalid` (path con `/gone` → 410). **Frontend:** `public/push-sw.js` importato dal SW generato (`workbox.importScripts`; usa `registration.scope`, non conosce BASE): `push` → notifica (icona `icon-192.png`, badge monocromatico `badge-96.png`), `setAppBadge`, messaggio `band:notify` ai client; `notificationclick` → `band:open` alla finestra aperta (navigazione interna) o `openWindow(url?n=<id>)`. `lib/push.js` (`pushSupport`: ok/ios-install/denied/unsupported; `enablePush` solo da gesto dell'utente, `disablePush`, `syncPush` all'avvio), `lib/timeAgo.js`, `context/NotificationContext.jsx` (conteggio: avvio, primo piano, 60 s a pagina visibile, push; `?n=` → letta), `components/NotificationBell.jsx` (in `AppHeader`, prop `bell={false}` per toglierla), pagine `/notifications` e `/profile/notifications`. Il logout chiama `disablePush` prima di togliere il token. iPhone: push solo con la PWA nella schermata Home (iOS ≥ 16.4). Test: `docker exec -i local-web-1 php < tests/php/push_crypto_test.php` (vettori RFC 8291, ES256, allowlist), `tests/api/test_notifications.py` (le parti push richiedono `push_capture`), `node --test tests/frontend/push.test.mjs`, `tests/e2e/notifications.e2e.mjs` (l'attivazione push in Chrome headless di solito resta senza risposta: segnata SKIP).

#### API key storage

`groq_api_key` and `genius_api_key` are **not** in `.env` — they live in `AppSetting` and are set via the Admin UI. Read at runtime with `get_setting(session, key)`. `.env` holds only `SECRET_KEY`.

#### Song enrichment flow

`POST /api/songs` triggers `enrich_song_bg` as a `BackgroundTask`:
1. Groq validates and normalizes artist/title
2. Genius → `cover_url`; lyrics.ovh → `lyrics`
3. Songsterr → `chords_url`; YouTube Music URL auto-generated
4. If `chords_enabled`: Groq → `chords_text` (chord-over-lyrics format)
5. `validated = True`

Frontend polls `GET /api/songs/{id}` every 2 s until `validated = True`.

### Frontend (`frontend/src/`)

- **`api/client.js`** — axios instance; `baseURL = BASE_URL + 'api'` → `/band/api` in prod, `/api` in dev. 401 interceptor clears localStorage and redirects to login.
- **`context/AuthContext.jsx`** — JWT in `localStorage` as `band_token`; user object as `band_user`. `isAdmin()` checks `role === 'admin'`.
- **`version.js`** — exports `VERSION = __APP_VERSION__` (injected by Vite from `package.json` at build time — bump only `package.json`)

#### Routes

| Path | Component | Access |
|---|---|---|
| `/` | `Songs.jsx` (schede con swipe) | all |
| `/songs/:id` | `SongDetail.jsx` | all |
| `/add` | `AddEditSong.jsx` | all |
| `/songs/:id/edit` | `AddEditSong.jsx` | all |
| `/songs/:id/lyrics` | `LyricsEdit.jsx` | all |
| `/studio` | `Studio.jsx` | all |
| `/studio/new`, `/studio/:pid/edit` | `StudioProjectEdit.jsx` | all (modifica: creatore o admin) |
| `/studio/:pid` | `StudioProject.jsx` | all |
| `/studio/:pid/lyrics` | `LyricsEdit.jsx` | all (testo del brano di prova) |
| `/studio/:pid/takes/:tid` | `StudioTake.jsx` | all |
| `/studio/:pid/record` (`?over=<tid>`) | `StudioRecord.jsx` | all |
| `/songs/:id/record` (`?over=<tid>`) | `StudioRecord.jsx` (contenuti del brano) | all |
| `/songs/:id/takes/:tid` | `StudioTake.jsx` (contenuti del brano) | all |
| `/admin` | `Admin.jsx` | admin only |
| `/profile` | `Profile.jsx` | all |
| `/profile/appearance` | `Appearance.jsx` (temi) | all |
| `/profile/notifications` | `NotificationSettings.jsx` | all |
| `/notifications` | `Notifications.jsx` (storico) | all |

#### PWA

Configured via `vite-plugin-pwa` in `vite.config.js` with `registerType: 'autoUpdate'`. Icons in `public/`: `icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, `apple-touch-icon.png`. Manifest has `scope: "/band/"` and `id: "/band/"` to avoid conflict with the Strava PWA on the same domain (scope `/`). If Strava PWA is installed first, the user must uninstall and reinstall it for Chrome to recognize Band Manager as a separate app.
