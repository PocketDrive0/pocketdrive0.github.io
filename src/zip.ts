// Writes a ZIP while the files arrive, without compression, so a folder of any size needs almost no memory.
// The total size is known beforehand, which lets the browser show real progress.
import type { Bytes } from './crypto.ts'
import { utf8 } from './crypto.ts'

export interface ZipEntry { path: string, size: number, at: number, read?: (sink: (b: Bytes) => Promise<void>, signal?: AbortSignal) => Promise<void> }

const TABLE = (() => {
  const t = Array.from({ length: 8 }, () => new Uint32Array(256))
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ c >>> 1 : c >>> 1
    t[0][i] = c
  }
  for (let i = 0; i < 256; i++) for (let k = 1; k < 8; k++) t[k][i] = t[k - 1][i] >>> 8 ^ t[0][t[k - 1][i] & 255]
  return t
})()
export function crc32(b: Uint8Array, crc = 0): number {
  const [a0, a1, a2, a3, a4, a5, a6, a7] = TABLE
  let c = ~crc, i = 0
  for (const end = b.length - 7; i < end; i += 8) {
    c ^= b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24
    c = a7[c & 255] ^ a6[c >>> 8 & 255] ^ a5[c >>> 16 & 255] ^ a4[c >>> 24] ^ a3[b[i + 4]] ^ a2[b[i + 5]] ^ a1[b[i + 6]] ^ a0[b[i + 7]]
  }
  for (; i < b.length; i++) c = a0[(c ^ b[i]) & 255] ^ c >>> 8
  return ~c >>> 0
}

const MAX32 = 0xFFFFFFFF
class Out {
  b = new Uint8Array(256)
  v = new DataView(this.b.buffer)
  n = 0
  u16(x: number) { this.v.setUint16(this.n, x, true); this.n += 2; return this }
  u32(x: number) { this.v.setUint32(this.n, x, true); this.n += 4; return this }
  u64(x: number) { this.v.setBigUint64(this.n, BigInt(x), true); this.n += 8; return this }
  done(...more: Bytes[]): Bytes {
    const out = new Uint8Array(this.n + more.reduce((s, m) => s + m.length, 0))
    out.set(this.b.subarray(0, this.n))
    let o = this.n
    for (const m of more) { out.set(m, o); o += m.length }
    return out
  }
}
function dosTime(at: number): [number, number] {
  const d = new Date(Math.max(at || 0, Date.UTC(1980, 0, 2)))
  return [d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, (d.getFullYear() - 1980) << 9 | d.getMonth() + 1 << 5 | d.getDate()]
}
const huge = (e: ZipEntry) => e.size >= MAX32
const FLAGS = 0x0808 // names are UTF-8, checksum follows the data

function localHeader(e: ZipEntry, name: Bytes): Bytes {
  const [t, d] = dosTime(e.at), z = huge(e), dir = !e.read
  const o = new Out().u32(0x04034b50).u16(z ? 45 : 20).u16(dir ? 0x0800 : FLAGS).u16(0).u16(t).u16(d).u32(0)
    .u32(z ? MAX32 : 0).u32(z ? MAX32 : 0).u16(name.length).u16(z ? 20 : 0)
  return z ? o.done(name, new Out().u16(1).u16(16).u64(0).u64(0).done()) : o.done(name)
}
const descriptor = (e: ZipEntry, crc: number): Bytes =>
  huge(e) ? new Out().u32(0x08074b50).u32(crc).u64(e.size).u64(e.size).done() : new Out().u32(0x08074b50).u32(crc).u32(e.size).u32(e.size).done()
function centralHeader(e: ZipEntry, name: Bytes, crc: number, at: number): Bytes {
  const [t, d] = dosTime(e.at), z = huge(e), far = at >= MAX32, dir = !e.read
  const extra = new Out()
  if (z || far) {
    extra.u16(1).u16((z ? 16 : 0) + (far ? 8 : 0))
    if (z) extra.u64(e.size).u64(e.size)
    if (far) extra.u64(at)
  }
  const x = extra.done()
  return new Out().u32(0x02014b50).u16(45).u16(z || far ? 45 : 20).u16(dir ? 0x0800 : FLAGS).u16(0).u16(t).u16(d).u32(crc)
    .u32(z ? MAX32 : e.size).u32(z ? MAX32 : e.size).u16(name.length).u16(x.length).u16(0).u16(0).u16(0).u32(dir ? 0x10 : 0).u32(far ? MAX32 : at).done(name, x)
}
function ending(count: number, size: number, at: number): Bytes {
  const z = count >= 0xFFFF || size >= MAX32 || at >= MAX32
  const zip64 = z
    ? new Out().u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0).u64(count).u64(count).u64(size).u64(at).u32(0x07064b50).u32(0).u64(at + size).u32(1).done()
    : new Uint8Array(0)
  return new Out().done(zip64, new Out().u32(0x06054b50).u16(0).u16(0).u16(Math.min(count, 0xFFFF)).u16(Math.min(count, 0xFFFF)).u32(Math.min(size, MAX32)).u32(Math.min(at, MAX32)).u16(0).done())
}

export function zipSize(entries: ZipEntry[]): number {
  let at = 0, dir = 0
  for (const e of entries) {
    const name = utf8(e.path)
    dir += centralHeader(e, name, 0, at).length
    at += localHeader(e, name).length + (e.read ? e.size + descriptor(e, 0).length : 0)
  }
  return at + dir + ending(entries.length, dir, at).length
}

export async function writeZip(entries: ZipEntry[], sink: (b: Bytes) => Promise<void>, signal?: AbortSignal): Promise<void> {
  const dir: Bytes[] = []
  let at = 0
  for (const e of entries) {
    const name = utf8(e.path), head = localHeader(e, name)
    let crc = 0, got = 0
    await sink(head)
    if (e.read) {
      await e.read(async (b) => { crc = crc32(b, crc); got += b.length; await sink(b) }, signal)
      if (got !== e.size) throw new Error(`${e.path}: ${got} of ${e.size} bytes`)
      await sink(descriptor(e, crc))
    }
    dir.push(centralHeader(e, name, crc, at))
    at += head.length + (e.read ? got + descriptor(e, crc).length : 0)
  }
  let size = 0
  for (const d of dir) { await sink(d); size += d.length }
  await sink(ending(entries.length, size, at))
}

/** Windows does not allow these characters in file names. */
export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || '_'
