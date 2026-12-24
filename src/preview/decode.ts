// Pictures that browsers do not know: iPhone HEIC, TIFF, Photoshop, camera raw files.
import type { Bytes } from '../crypto.ts'
import { extOf } from '../kind.ts'
import { CannotShow, starts } from './doc.ts'

const canvas = (w: number, h: number) => new OffscreenCanvas(w, h)
const jpeg = (c: OffscreenCanvas) => c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })

/** A picture that every browser shows. */
export async function decodePicture(name: string, b: Bytes): Promise<Blob> {
  const e = extOf(name)
  try {
    if (b[0] === 0xff && b[1] === 0xd8) return new Blob([b], { type: 'image/jpeg' }) // named wrongly, some phones do that
    if (/^(heic|heif|hif)$/.test(e)) { const { heicTo } = await import('heic-to/csp'); return await heicTo({ blob: new Blob([b]), type: 'image/jpeg', quality: 0.92 }) }
    if (starts(b, '8BPS')) {
      const { readPsd } = await import('ag-psd'), p = readPsd(b, { skipLayerImageData: true, skipThumbnail: true, useImageData: true }), d = p.imageData
      if (!d) throw new CannotShow('This Photoshop file was saved without a full picture inside.')
      const c = canvas(d.width, d.height)
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(d.data), d.width, d.height), 0, 0)
      return await c.convertToBlob({ type: 'image/png' })
    }
    if (/^tiff?$/.test(e)) return await tiff(b)
    return await raw(b)
  } catch (x) { throw x instanceof CannotShow ? x : new CannotShow('This picture is damaged, or of a kind that cannot be shown here.') }
}
async function tiff(b: Bytes): Promise<Blob> {
  const { default: UTIF } = await import('utif2'), pages = UTIF.decode(b.buffer), p = pages[0]
  UTIF.decodeImage(b.buffer, p)
  const c = canvas(p.width, p.height)
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(UTIF.toRGBA8(p)), p.width, p.height), 0, 0)
  return jpeg(c)
}
/** Cameras put a finished JPEG into their raw files. The biggest one is the full picture. */
async function raw(b: Bytes): Promise<Blob> {
  let best: Bytes | undefined
  for (let i = 0; i + 4 < b.length; i++) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8 || b[i + 2] !== 0xff) continue
    const end = jpegEnd(b, i)
    if (!end) continue
    if (!best || end - i > best.length) best = b.slice(i, end)
    i = end - 1
  }
  if (!best || best.length < 20_000) throw new CannotShow('There is no finished picture inside this raw file.')
  const turn = turned(b), pic = await createImageBitmap(new Blob([best], { type: 'image/jpeg' }), { imageOrientation: 'none' })
  if (turn === 1) return new Blob([best], { type: 'image/jpeg' })
  const side = turn === 6 || turn === 8, c = canvas(side ? pic.height : pic.width, side ? pic.width : pic.height), g = c.getContext('2d')!
  g.translate(c.width / 2, c.height / 2)
  g.rotate({ 3: Math.PI, 6: Math.PI / 2, 8: -Math.PI / 2 }[turn as 3 | 6 | 8] ?? 0)
  g.drawImage(pic, -pic.width / 2, -pic.height / 2)
  return jpeg(c)
}
/** Where this JPEG ends, or 0 when it is the raw data itself, which browsers cannot show. */
export function jpegEnd(b: Uint8Array, at: number): number {
  let p = at + 2
  for (;;) {
    if (p + 4 > b.length || b[p] !== 0xff) return 0
    const m = b[p + 1]
    if (m === 0xff) { p++; continue }
    if (m === 0xc3 || (m >= 0xc5 && m <= 0xcf && m !== 0xc8 && m !== 0xcc)) return 0
    p += 2 + (b[p + 2] << 8 | b[p + 3])
    if (m !== 0xda) continue
    for (; p + 1 < b.length; p++) {
      if (b[p] !== 0xff || b[p + 1] === 0 || (b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7) || b[p + 1] === 0xff) continue
      if (b[p + 1] === 0xd9) return p + 2
      break // the next part of a progressive picture
    }
  }
}
/** The orientation mark in the first directory of a TIFF-like raw file. */
function turned(b: Bytes): number {
  const v = new DataView(b.buffer, b.byteOffset, b.length), little = b[0] === 0x49
  if (!(starts(b, 'II') || starts(b, 'MM')) || b.length < 16) return 1
  const at = v.getUint32(4, little)
  if (at + 2 > b.length) return 1
  for (let i = 0, n = v.getUint16(at, little); i < n && at + 14 + i * 12 <= b.length; i++) if (v.getUint16(at + 2 + i * 12, little) === 0x112) { const o = v.getUint16(at + 10 + i * 12, little); return [3, 6, 8].includes(o) ? o : 1 }
  return 1
}
