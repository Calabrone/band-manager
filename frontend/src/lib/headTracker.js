// Rilevatore dell'inclinazione della testa dalla fotocamera frontale (Fase 2 della spec teleprompter-sync).
// Caricato con import() solo quando si attivano i Gesti: MediaPipe non entra nel bundle principale.
// Le immagini restano nel browser: nessun fotogramma viene salvato o inviato.
import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision'
import { rollFromEyes } from './headGesture.js'

const BASE = import.meta.env.BASE_URL
const WASM = `${BASE}mediapipe/wasm`
const MODEL = `${BASE}mediapipe/blaze_face_short_range.tflite`

let detectorPromise = null

async function getDetector() {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const files = await FilesetResolver.forVisionTasks(WASM)
      const make = (delegate) =>
        FaceDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: MODEL, delegate },
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.5,
        })
      try {
        return await make('GPU')
      } catch {
        return await make('CPU')
      }
    })()
    detectorPromise.catch(() => {
      detectorPromise = null
    })
  }
  return detectorPromise
}

function errorCode(err) {
  const n = err?.name
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'denied'
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'NotReadableError') return 'no-camera'
  return 'model-error'
}

/**
 * Avvia fotocamera e rilevatore; onRoll(gradi | null, ms) a circa `fps` fotogrammi al secondo.
 * Errori: lancia { code: 'unsupported' | 'denied' | 'no-camera' | 'model-error' }.
 * Per i test: window.__BAND_FAKE_ROLL__ = (ms) => gradi | null sostituisce fotocamera e modello.
 */
export async function startHeadTracker({ onRoll, fps = 15 }) {
  const interval = 1000 / fps

  if (typeof window !== 'undefined' && typeof window.__BAND_FAKE_ROLL__ === 'function') {
    const t = setInterval(() => {
      const now = performance.now()
      onRoll(window.__BAND_FAKE_ROLL__(now), now)
    }, interval)
    return { video: null, stop: () => clearInterval(t) }
  }

  if (!navigator.mediaDevices?.getUserMedia) throw { code: 'unsupported' }

  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: fps } },
      audio: false,
    })
  } catch (err) {
    throw { code: errorCode(err) }
  }

  let detector
  try {
    detector = await getDetector()
  } catch {
    stream.getTracks().forEach((tr) => tr.stop())
    throw { code: 'model-error' }
  }

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.setAttribute('playsinline', '')
  video.srcObject = stream
  await video.play().catch(() => {})

  let stopped = false
  let lastRun = 0
  let lastVideoTime = -1
  let handle = 0
  const useRvfc = typeof video.requestVideoFrameCallback === 'function'

  const tick = () => {
    if (stopped) return
    const now = performance.now()
    if (now - lastRun >= interval - 2 && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastRun = now
      lastVideoTime = video.currentTime
      let roll = null
      try {
        const res = detector.detectForVideo(video, now)
        const kp = res.detections?.[0]?.keypoints
        // Punti chiave di BlazeFace: 0 e 1 sono gli occhi
        if (kp && kp.length >= 2) roll = rollFromEyes(kp[0], kp[1])
      } catch {
        roll = null
      }
      onRoll(roll, now)
    }
    handle = useRvfc ? video.requestVideoFrameCallback(tick) : setTimeout(tick, interval / 2)
  }
  tick()

  return {
    video,
    stop() {
      stopped = true
      if (useRvfc) video.cancelVideoFrameCallback?.(handle)
      else clearTimeout(handle)
      stream.getTracks().forEach((tr) => tr.stop())
      video.srcObject = null
    },
  }
}
