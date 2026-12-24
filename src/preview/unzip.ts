// Reads ZIP files by parts: the list at the end first, then only the files that are asked for.
import type { Bytes } from '../crypto.ts'
import { crc32 } from '../zip.ts'
import { CannotShow } from './doc.ts'

export interface Entry { name: string, size: number, dir: boolean, locked: boolean, read(): Promise<Bytes> }
const BIGGEST = 400_000_000
const BAD = 'This archive is damaged, or not a ZIP file.'

export async function readZip(size: number, range: (a: number, b: number) => Promise<Bytes>): Promise<Entry[]> {
  const tailAt = Math.max(0, size - 65557), tail = await range(tailAt, size), t = new DataView(tail.buffer, tail.byteOffset, tail.length)
  let e = tail.length - 22
  while (e >= 0 && t.getUint32(e, true) !== 0x06054b50) e--
  if (e < 0) throw new CannotShow(BAD)
  let count = t.getUint16(e + 10, true), length = t.getUint32(e + 12, true), at = t.getUint32(e + 16, true)
  if (e >= 20 && t.getUint32(e - 20, true) === 0x07064b50) { // more than 4 GB or 65,535 files
    const p = Number(t.getBigUint64(e - 12, true)), b = await range(p, p + 56), v = new DataView(b.buffer, b.byteOffset, b.length)
    if (v.getUint32(0, true) !== 0x06064b50) throw new CannotShow(BAD)
    count = Number(v.getBigUint64(32, true)); length = Number(v.getBigUint64(40, true)); at = Number(v.getBigUint64(48, true))
  }
  if (at + length > size) throw new CannotShow(BAD)
  const list = await range(at, at + length), v = new DataView(list.buffer, list.byteOffset, list.length), out: Entry[] = []
  for (let p = 0, i = 0; i < count && p + 46 <= list.length && v.getUint32(p, true) === 0x02014b50; i++) {
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true)
    let packed = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true), where = v.getUint32(p + 42, true)
    const n = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), note = v.getUint16(p + 32, true)
    for (let x = p + 46 + n, end = x + extra; x + 4 <= end;) {
      const id = v.getUint16(x, true), len = v.getUint16(x + 2, true)
      if (id === 1) {
        let q = x + 4
        const big = () => { const r = Number(v.getBigUint64(q, true)); q += 8; return r }
        if (full === 0xffffffff) full = big()
        if (packed === 0xffffffff) packed = big()
        if (where === 0xffffffff) where = big()
      }
      x += 4 + len
    }
    const raw = list.subarray(p + 46, p + 46 + n)
    let name: string
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw) } catch { name = new TextDecoder('windows-1252').decode(raw) }
    out.push({
      name, size: full, dir: name.endsWith('/'), locked: !!(flags & 1),
      async read() {
        if (flags & 1) throw new CannotShow('This file is locked with a password.')
        if (full > BIGGEST) throw new CannotShow('This file is too big to open inside the archive. Download the archive instead.')
        const head = await range(where, where + 30), hv = new DataView(head.buffer, head.byteOffset, head.length)
        if (head.length < 30 || hv.getUint32(0, true) !== 0x04034b50) throw new CannotShow(BAD)
        const from = where + 30 + hv.getUint16(26, true) + hv.getUint16(28, true), data = packed ? await range(from, from + packed) : new Uint8Array(0)
        if (method !== 0 && method !== 8) throw new CannotShow('This ZIP uses a rare kind of compression that a browser cannot open.')
        const b = method ? await inflate(data, 'deflate-raw', full) : data
        if (b.length !== full || crc32(b) !== crc) throw new CannotShow(BAD)
        return b
      },
    })
    p += 46 + n + extra + note
  }
  return out
}
/** Stops when there is more than announced, so a tiny file cannot fill the memory. */
export async function inflate(b: Bytes, kind: 'deflate-raw' | 'gzip', most: number): Promise<Bytes> {
  const parts: Uint8Array[] = [], reader = new Blob([b]).stream().pipeThrough(new DecompressionStream(kind)).getReader()
  let n = 0
  for (;;) {
    const r = await reader.read()
    if (r.done) break
    n += r.value.length
    if (n > most) { await reader.cancel(); throw new CannotShow(BAD) }
    parts.push(r.value)
  }
  const out = new Uint8Array(n)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
