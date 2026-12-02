// Ridimensionamento delle immagini nel browser (copertine e scansioni): puro nel calcolo, canvas nell'esecuzione.

/** Dimensioni che stanno in `maxSide` sul lato lungo, senza mai ingrandire. */
export function fitSize(width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Immagine non leggibile'))
    }
    img.src = url
  })
}

/**
 * Ridisegna l'immagine con il lato lungo ≤ maxSide e la ricodifica in JPEG (sfondo bianco per i PNG trasparenti),
 * abbassando la qualità finché pesa ≤ maxBytes.
 */
export async function resizeImage(file, { maxSide, maxBytes, qualities = [0.85, 0.7, 0.5] }) {
  const img = await loadImage(file)
  const { width, height } = fitSize(img.naturalWidth, img.naturalHeight, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)
  for (const quality of qualities) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (blob && blob.size <= maxBytes) return blob
  }
  throw new Error('Immagine troppo grande')
}
