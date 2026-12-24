// Makes the small picture of a file, in the browser, from the file on this PC. Nothing is sent anywhere here.
import type { Bytes } from './crypto.ts'
import { THUMB_MAX } from './files.ts'
import { kindOf, typeOf } from './kind.ts'

const SIDE = 320
const TIME = 10_000 // an upload never waits longer than this for its picture
const BIGGEST = 60_000_000

/** Resolves to nothing when the browser cannot show the file. An upload never fails because of its picture. */
export async function makeThumb(file: File): Promise<Bytes | undefined> {
  const kind = kindOf(file.name, file.type), stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TIME)
  const late = new Promise<undefined>(r => stop.signal.addEventListener('abort', () => r(undefined)))
  const make = kind === 'picture' && file.size < BIGGEST ? import('./preview/decode.ts').then(async m => ofImage(await m.decodePicture(file.name, new Uint8Array(await file.arrayBuffer()))))
    : kind === 'image' && file.size < BIGGEST && typeOf(file.name, file.type) !== 'image/svg+xml' ? ofImage(file)
    : kind === 'video' ? ofVideo(file, stop.signal)
    : kind === 'pdf' ? import('./pdf.ts').then(m => m.thumbOfPdf(file.size, async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()), stop.signal))
    : undefined
  try { return await Promise.race([make, late]) } catch { return undefined } finally { clearTimeout(timer); stop.abort() }
}

async function ofImage(file: Blob) {
  const b = await createImageBitmap(file)
  try { return await shrink(b, b.width, b.height) } finally { b.close() }
}

async function ofVideo(file: Blob, signal: AbortSignal) {
  const v = document.createElement('video'), url = URL.createObjectURL(file)
  const next = (name: string) => new Promise<void>((ok, no) => {
    v.addEventListener(name, () => ok(), { once: true, signal })
    v.addEventListener('error', () => no(new Error('cannot show')), { once: true, signal })
  })
  try {
    v.muted = true
    v.preload = 'auto'
    const open = next('loadeddata')
    v.src = url
    await open
    if (!v.videoWidth) return undefined
    const seek = next('seeked')
    v.currentTime = Number.isFinite(v.duration) ? Math.min(v.duration * 0.1, 20) : 0 // the very first picture is often black
    await seek
    return await shrink(v, v.videoWidth, v.videoHeight)
  } finally {
    v.removeAttribute('src')
    v.load()
    URL.revokeObjectURL(url)
  }
}

export async function shrink(from: CanvasImageSource, w: number, h: number): Promise<Bytes | undefined> {
  if (!w || !h) return undefined
  const k = Math.min(1, SIDE / Math.max(w, h)), c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), g = c.getContext('2d')!
  g.imageSmoothingQuality = 'high'
  g.drawImage(from, 0, 0, c.width, c.height)
  for (const quality of [0.75, 0.5, 0.25]) {
    let b = await c.convertToBlob({ type: 'image/webp', quality })
    if (b.type !== 'image/webp') b = await c.convertToBlob({ type: 'image/jpeg', quality }) // Safari
    if (b.size <= THUMB_MAX - 28) return new Uint8Array(await b.arrayBuffer())
  }
  return undefined
}
