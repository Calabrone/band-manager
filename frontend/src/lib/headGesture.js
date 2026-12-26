// Gesti con la testa per il teleprompter (Fase 2 della spec teleprompter-sync). Logica pura, testata con
// node --test: riceve l'inclinazione laterale della testa (roll, in gradi) fotogramma per fotogramma e decide
// quando scatta un comando. Nessun accesso a fotocamera o modello qui (vedi headTracker.js).

export const SENSITIVITY = { bassa: 22, media: 16, alta: 11 } // soglia in gradi
export const DEFAULTS = { thresholdDeg: SENSITIVITY.media, holdMs: 400, repeatMs: 600, calibMs: 1000, alpha: 0.4, noFaceMs: 500 }

/** Differenza d'angolo in (-180, 180]. */
function wrap(deg) {
  let d = deg % 360
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  return d
}

/** Roll in gradi dalla retta fra i due occhi (coordinate normalizzate del fotogramma). */
export function rollFromEyes(a, b) {
  if (!a || !b) return null
  // Occhio più a sinistra nell'immagine come primo punto: l'angolo non dipende dall'ordine dei punti
  const [l, r] = a.x <= b.x ? [a, b] : [b, a]
  return (Math.atan2(r.y - l.y, r.x - l.x) * 180) / Math.PI
}

/**
 * Macchina a stati del gesto.
 * - calibrating: media del roll nel primo secondo con la faccia presente = posizione neutra
 * - idle: testa entro la soglia
 * - charging: oltre la soglia, si aspetta holdMs (progress 0..1)
 * - fired: comando eseguito; si ripete ogni repeatMs finché la testa resta oltre la soglia;
 *          un nuovo gesto vale solo dopo il ritorno verso il neutro (metà soglia)
 * - noface: faccia non trovata da più di noFaceMs
 * update() restituisce { phase, dir, progress, angle, command?, repeat? } con command 'fwd' | 'back';
 * repeat = true se il comando viene dalla ripetizione (testa tenuta inclinata).
 * sign = -1 inverte destra/sinistra (fotocamera specchiata).
 */
export function createGestureDetector(opts = {}) {
  const o = { ...DEFAULTS, sign: 1, ...opts }
  let calibrated = false
  let calibStart = null
  let calibSum = 0
  let calibN = 0
  let neutral = 0
  let ema = 0
  let lastFace = -Infinity
  let chargeDir = null
  let chargeStart = 0
  let holding = null // direzione del comando in corso (ripetizione)
  let lastFire = 0
  let armed = true

  function resetCharge() {
    chargeDir = null
    holding = null
    armed = true
  }

  return {
    get thresholdDeg() {
      return o.thresholdDeg
    },
    setThreshold(deg) {
      o.thresholdDeg = deg
    },
    recalibrate() {
      calibrated = false
      calibStart = null
      calibSum = 0
      calibN = 0
      ema = 0
      resetCharge()
    },
    update(roll, now) {
      if (roll === null || roll === undefined || !Number.isFinite(roll)) {
        if (now - lastFace > o.noFaceMs) {
          resetCharge()
          return { phase: 'noface', dir: null, progress: 0, angle: 0 }
        }
        return { phase: calibrated ? (holding ? 'fired' : chargeDir ? 'charging' : 'idle') : 'calibrating', dir: chargeDir, progress: 0, angle: ema }
      }
      lastFace = now

      if (!calibrated) {
        if (calibStart === null) calibStart = now
        calibSum += roll
        calibN++
        const p = (now - calibStart) / o.calibMs
        if (p < 1) return { phase: 'calibrating', dir: null, progress: p, angle: 0 }
        neutral = calibSum / calibN
        calibrated = true
        ema = 0
        return { phase: 'idle', dir: null, progress: 0, angle: 0 }
      }

      const rel = wrap(roll - neutral) * o.sign
      ema += o.alpha * (rel - ema)
      const th = o.thresholdDeg
      const dir = ema >= th ? 'fwd' : ema <= -th ? 'back' : null

      if (!armed) {
        if (Math.abs(ema) < th * 0.5) {
          resetCharge()
          return { phase: 'idle', dir: null, progress: 0, angle: ema }
        }
        // Sotto la soglia la ripetizione finisce; per un nuovo comando serve il ritorno al neutro
        if (dir !== holding) holding = null
        if (holding && now - lastFire >= o.repeatMs) {
          lastFire = now
          return { phase: 'fired', dir, progress: 1, angle: ema, command: dir, repeat: true }
        }
        return { phase: 'fired', dir: holding, progress: 1, angle: ema }
      }

      if (!dir) {
        chargeDir = null
        return { phase: 'idle', dir: null, progress: 0, angle: ema }
      }
      if (chargeDir !== dir) {
        chargeDir = dir
        chargeStart = now
      }
      const progress = Math.min(1, (now - chargeStart) / o.holdMs)
      if (progress < 1) return { phase: 'charging', dir, progress, angle: ema }
      armed = false
      holding = dir
      lastFire = now
      chargeDir = null
      return { phase: 'fired', dir, progress: 1, angle: ema, command: dir }
    },
  }
}
