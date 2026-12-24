// Moving file data to and from Telegram. A file is cut into volumes (one Telegram document each) of encrypted chunks.
import { sha256 as hasher } from '@noble/hashes/sha2.js'
import type { Bytes, Keys } from './crypto.ts'
import { b64, CannotOpen, CT, decChunk, encChunk, fileKey, hex, newId, PART, PT, rand, seal, sealJson, sha256, unb64, utf8 } from './crypto.ts'
import { typeOf } from './kind.ts'
import type { Transport } from './telegram.ts'

export const VOLUME_CHUNKS = 1024 // 256 MB per Telegram document
const PARALLEL = 6
const BIG = 10 * 1024 * 1024 // Telegram: files above 10 MB use the "big" upload method

/** `thumb` makes a small picture of it, or nothing when that is not possible. */
export interface Source { name: string, mime: string, size: number, mtime: number, read(off: number, len: number): Promise<Bytes>, thumb?(): Promise<Bytes | undefined> }
/** `mt` is when the file was last changed on the PC it came from, `th` how many bytes its sealed small picture has. */
export interface FileData { size: number, mime: string, fk: string, sha: string, vols: number[], mt?: number, th?: number }
export type Progress = (bytes: number, total: number) => void
interface Volume {
  name: string // random document name, also how we find it again after a crash
  fileId: string, rnd: string
  /** Fingerprint of every part, written down BEFORE the part is sent. */
  h: Record<number, string>
  done: number[]
  /** Fingerprint of the finished volume. */
  sum?: string
  sending?: boolean
  msg?: number
}
export interface UploadState { v: 1, id: string, name: string, mime: string, size: number, mtime: number, parent: string, fk: string, at: number, vols: Volume[], file?: FileData
  /** The sealed small picture. Empty: there is none. Fixed before the last volume starts, because a retry must send the same bytes. */
  th?: string }
/** What each Telegram document says about itself (encrypted), enough to rebuild the index from nothing. */
export interface Caption { f: string, v: number, n: number, s: number, k: string, c: string, m: string, a: number, h?: string, t?: number }

const long = () => new DataView(rand(8).buffer).getBigInt64(0).toString()
export const chunkCount = (size: number) => Math.ceil(size / PT)
export const cipherSize = (size: number) => size + chunkCount(size) * 16
/** The last chunk is shorter, and the small picture may follow it. */
const chunkSize = (size: number, i: number) => Math.min(CT, size - i * PT + 16)

// The small picture travels at the end of the file's last document: no extra message, and it disappears with the file.
export const THUMB_MAX = 32 * 1024
export const thumbLabel = (id: string) => `thumb|${id}`
const MB = 1024 * 1024
/** Placed so that one request can fetch it: Telegram wants multiples of 4 KB that do not cross a full megabyte. */
export function thumbPlace(cipher: number, bytes: number): { off: number, limit: number } {
  let limit = 4096, off = Math.ceil(cipher / 4096) * 4096
  while (limit < bytes) limit *= 2
  if (off % MB + limit > MB) off = Math.ceil(off / MB) * MB
  return { off, limit }
}
/** Which message holds the small picture, and where. */
export function thumbOf(f: FileData): { msg: number, off: number, limit: number } | undefined {
  if (!f.th || !f.vols.length) return undefined
  return { msg: f.vols.at(-1)!, ...thumbPlace(cipherSize(f.size - (f.vols.length - 1) * VOLUME_CHUNKS * PT), f.th) }
}
const newVolume = (): Volume => ({ name: `${newId()}${newId()}.bin`, fileId: long(), rnd: long(), h: {}, done: [] })
const message = (e: unknown) => String((e as { text?: string })?.text ?? (e as Error)?.message ?? e)

export function newUpload(src: Source, parent: string): UploadState {
  return {
    v: 1, id: newId(), name: src.name, mime: src.mime, size: src.size, mtime: src.mtime, parent, fk: b64(rand(32)), at: Date.now(),
    vols: Array.from({ length: Math.ceil(chunkCount(src.size) / VOLUME_CHUNKS) }, newVolume),
  }
}

/** The bytes on disk are not the ones we started with. Continuing would mix two files and reuse a nonce. */
export class FileChanged extends Error { constructor() { super('The file changed after the upload started') } }

/**
 * Encrypt and upload, or continue. `save` must store the state durably before it resolves.
 * Safe to stop at any instruction: calling again with the last saved state finishes the same file exactly once.
 */
export async function upload(tx: Transport, keys: Keys, src: Source, st: UploadState, save: () => Promise<void>, opt: { progress?: Progress, signal?: AbortSignal } = {}): Promise<{ file: FileData, sent: number, skipped: number }> {
  if (src.size !== st.size) throw new FileChanged()
  if (st.file) return { file: st.file, sent: 0, skipped: 0 }
  const key = await fileKey(unb64(st.fk))
  const whole = hasher.create()
  const chunks = chunkCount(st.size), total = cipherSize(st.size)
  let finished = 0, sent = 0, skipped = 0
  const progress = (n: number) => opt.progress?.(Math.min(n, total), total)
  // Made while the data is already on its way. An upload whose last volume was begun without a picture stays without.
  const end = st.vols.at(-1)
  const thumb = st.th === undefined && end && !end.sum && !Object.keys(end.h).length ? src.thumb?.().catch(() => undefined) : undefined

  for (let v = 0; v < st.vols.length; v++) {
    const first = v * VOLUME_CHUNKS
    const n = Math.min(VOLUME_CHUNKS, chunks - first)
    const cipher = cipherSize(Math.min(st.size - first * PT, n * PT)), last = v === st.vols.length - 1
    if (last && st.th === undefined) {
      const b = await thumb
      st.th = b && b.length <= THUMB_MAX - 28 ? b64(await seal(keys.meta, thumbLabel(st.id), b)) : ''
      opt.signal?.throwIfAborted()
    }
    const tail = last && st.th ? unb64(st.th) : undefined, tailAt = tail ? thumbPlace(cipher, tail.length).off : cipher
    const size = tailAt + (tail?.length ?? 0)
    const parts = Math.ceil(size / PART)
    const big = size > BIG

    for (let attempt = 0; ; attempt++) {
      const vol = st.vols[v]
      const done = new Set(vol.done)
      const prints: string[] = []
      const stop = new AbortController()
      const signal = opt.signal ? AbortSignal.any([opt.signal, stop.signal]) : stop.signal
      const active = new Set<Promise<void>>()
      let failure: unknown, moved = 0
      try {
        for (let p = 0; p < parts && !failure; p++) {
          signal.throwIfAborted()
          const c = first + p * 2
          const want = Math.max(0, Math.min(Math.min(2, first + n - c) * PT, st.size - c * PT)) // nothing left: only the small picture
          const plain = want ? await src.read(c * PT, want) : new Uint8Array(0)
          if (plain.length !== want) throw new FileChanged()
          const print = hex(await sha256(plain)).slice(0, 24)
          prints.push(print)
          if (!vol.sum && vol.h[p] !== undefined && vol.h[p] !== print) throw new FileChanged()
          if (attempt === 0) whole.update(plain)
          const bytes = Math.min(PART, size - p * PART)
          if (vol.sum || done.has(p)) { skipped++; moved += bytes; continue }
          if (vol.h[p] === undefined) { vol.h[p] = print; await save() }
          const enc = await Promise.all([0, 1].filter(j => j * PT < plain.length).map(j => encChunk(key, st.id, c + j, st.size, plain.slice(j * PT, (j + 1) * PT))))
          const body = new Uint8Array(bytes)
          enc.forEach((e, j) => body.set(e, j * CT))
          const to = tailAt - p * PART
          if (tail && to < bytes) body.set(tail.subarray(Math.max(0, -to), bytes - to), Math.max(0, to))
          const job: Promise<void> = tx.putPart(vol.fileId, p, parts, big, body, signal).then(() => {
            sent++
            moved += bytes
            vol.done.push(p)
            progress(finished + moved)
            return save()
          }).catch((e) => { failure ??= e; stop.abort() }).finally(() => active.delete(job))
          active.add(job)
          if (active.size >= PARALLEL) await Promise.race(active)
        }
      } catch (e) { failure ??= e; stop.abort() }
      await Promise.all(active)
      if (failure) { opt.signal?.throwIfAborted(); throw failure }

      const sum = hex(await sha256(utf8(prints.join()))).slice(0, 32)
      if (vol.sum && vol.sum !== sum) throw new FileChanged()
      if (vol.msg === undefined) {
        // After a crash the document may already be there although we never heard back.
        if (vol.sending) vol.msg = await findVolume(tx, vol.name)
        if (vol.msg === undefined) {
          vol.sending = true
          await save()
          const caption = await sealCaption(keys, { f: st.id, v, n: st.vols.length, s: st.size, k: st.fk, c: st.name, m: st.mime, a: st.at, ...(last && { h: b64(whole.clone().digest()) }), ...(tail && { t: tail.length }) })
          opt.signal?.throwIfAborted()
          try {
            vol.msg = await tx.commit('files', vol.fileId, parts, big, size, vol.name, caption, vol.rnd)
          } catch (e) {
            if (/RANDOM_ID_DUPLICATE/.test(message(e))) vol.msg = await findVolume(tx, vol.name)
            // Telegram keeps unfinished parts for minutes to hours only. If they are gone, send this volume again.
            else if (attempt < 2 && /FILE_(PART|ID)/.test(message(e))) { st.vols[v] = { ...newVolume(), h: vol.h }; await save(); continue }
            if (vol.msg === undefined) throw e
          }
        }
        st.vols[v] = { ...vol, sum, h: {}, done: [], sending: undefined }
        await save()
      }
      finished += size
      break
    }
  }
  st.file = { size: st.size, mime: st.mime, fk: st.fk, sha: hex(whole.digest()), vols: st.vols.map(x => x.msg!), ...(st.mtime && { mt: st.mtime }), ...(st.th && { th: unb64(st.th).length }) }
  await save()
  return { file: st.file, sent, skipped }
}

export async function findVolume(tx: Transport, name: string): Promise<number | undefined> {
  let before: number | undefined
  for (let page = 0; page < 10; page++) {
    const list = await tx.history('files', { before })
    const hit = list.find(m => m.file?.name === name)
    if (hit) return hit.id
    if (!list.length) return undefined
    before = list[list.length - 1].id
  }
  return undefined
}

const FILE_TAG = 'PD1F:'
export async function sealCaption(keys: Keys, c: Caption): Promise<string> {
  // Telegram allows 1024 characters. Long names are shortened here only, the index keeps the full name.
  for (let n = 240; ; n = Math.floor(n * 0.7)) {
    const s = FILE_TAG + await sealJson(keys.meta, 'caption', { ...c, c: [...c.c].slice(0, n).join(''), m: c.m.slice(0, 80) })
    if (s.length <= 1000) return s
  }
}
export const isCaption = (s: string) => s.startsWith(FILE_TAG)
export const captionBody = (s: string) => s.slice(FILE_TAG.length)

// ---------- download ----------
/**
 * Telegram freezes a connection for 10 to 35 seconds when several download requests reach it in the same instant,
 * which is exactly what a jump in a video causes. A short gap between requests avoids it completely.
 * Found and measured on a real account in phase 0.
 */
class Pace {
  private last = -Infinity
  private gap = 0
  private line: Promise<void> = Promise.resolve()
  async send<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const before = this.line
    let next!: () => void
    this.line = new Promise((r) => { next = r })
    await before
    let answer: Promise<T>
    try {
      signal?.throwIfAborted() // a cancelled request gives up its place without using a gap
      const idle = performance.now() - this.last
      this.gap = idle > 1000 ? 50 : Math.max(15, this.gap * 0.8)
      if (idle < this.gap) await new Promise(r => setTimeout(r, this.gap - idle))
      signal?.throwIfAborted()
      answer = job()
      this.last = performance.now() // counted from the real moment of sending, so a busy computer cannot shrink the gap
    } finally { next() }
    return answer
  }
}
const paces = new WeakMap<Transport, Pace>()
/** Paced, and tolerant: one failed request must not end a film or a two-hour download. */
export async function getRange(tx: Transport, channel: 'files' | 'index', msg: number, off: number, limit: number, signal?: AbortSignal): Promise<Bytes> {
  let p = paces.get(tx)
  if (!p) paces.set(tx, p = new Pace())
  for (let attempt = 0; ; attempt++) {
    try { return await p.send(() => tx.getRange(channel, msg, off, limit, signal), signal) } catch (e) {
      if (signal?.aborted || attempt >= 4 || /not found/.test(message(e))) throw e
      await new Promise(r => setTimeout(r, 300 * 2 ** attempt))
      signal?.throwIfAborted()
    }
  }
}

/** Fetch, decrypt and hand over the file in order. Resolves only if the whole file is exactly the original. */
export async function download(tx: Transport, id: string, f: FileData, sink: (b: Bytes) => void | Promise<void>, opt: { progress?: Progress, signal?: AbortSignal } = {}): Promise<void> {
  const key = await fileKey(unb64(f.fk))
  const whole = hasher.create()
  const n = chunkCount(f.size), pairs = Math.ceil(n / 2), total = cipherSize(f.size)
  const stop = new AbortController()
  const signal = opt.signal ? AbortSignal.any([opt.signal, stop.signal]) : stop.signal
  const queue: Promise<Bytes[]>[] = []
  let next = 0, got = 0
  const start = () => {
    const c = next++ * 2
    const job = getRange(tx, 'files', f.vols[Math.floor(c / VOLUME_CHUNKS)], (c % VOLUME_CHUNKS) * CT, PART, signal).then((raw) => {
      got += raw.length
      opt.progress?.(Math.min(got, total), total)
      return Promise.all([0, 1].filter(j => c + j < n).map(j => decChunk(key, id, c + j, f.size, raw.slice(j * CT, j * CT + chunkSize(f.size, c + j)))))
    })
    job.catch(() => {})
    queue.push(job)
  }
  try {
    while (next < pairs || queue.length) {
      while (next < pairs && queue.length < PARALLEL) start()
      for (const plain of await queue.shift()!) { whole.update(plain); await sink(plain) }
    }
  } finally { stop.abort() }
  if (hex(whole.digest()) !== f.sha) throw new CannotOpen('SHA-256 does not match')
}

const AHEAD_SECONDS = 20
const AHEAD_MIN = 2 * 1024 * 1024
const AHEAD_MAX = 40 * 1024 * 1024
const CACHE_CHUNKS = 320 // 80 MB, larger than the read-ahead window
const STREAM_PARALLEL = 8

/** Random access for the video player: small encrypted chunks, read ahead, cache and cancellation. */
export class Reader {
  readonly id: string
  readonly file: FileData
  /** What it is, for the browser. */
  readonly type: string
  fetched = 0
  /** How long each chunk took to arrive, in ms. */
  waits: number[] = []
  /** Video bytes per second, set once the duration is known. */
  rate = 0
  private tx: Transport
  private key: Promise<CryptoKey>
  private cache = new Map<number, Bytes>()
  private flight = new Map<number, { users: Set<string>, stop: AbortController, job: Promise<Bytes> }>()
  /** Where each open player request currently is, and the last chunk it may need. */
  private at = new Map<string, { i: number, last: number }>()

  constructor(tx: Transport, id: string, file: FileData, name = '') {
    this.tx = tx
    this.id = id
    this.file = file
    this.type = typeOf(name, file.mime)
    this.key = fileKey(unb64(file.fk))
  }

  private closed = false
  /** The player is gone. Waiting for the browser to say so can take long, and reading ahead would go on meanwhile. */
  close() {
    this.closed = true
    this.at.clear()
    for (const f of this.flight.values()) f.stop.abort()
    this.cache.clear()
  }

  chunk(i: number, last: number, user: string): Promise<Bytes> {
    if (this.closed) return Promise.reject(new Error('closed'))
    const fresh = !this.at.has(user)
    this.at.set(user, { i, last })
    const job = this.load(i, user)
    // After a jump the first chunk gets the whole line to itself, then reading ahead starts.
    if (fresh) job.then(() => this.fill(user), () => {})
    else this.fill(user)
    return job
  }

  /** Any part of the original, for the PDF viewer, which jumps around in the file. */
  async range(begin: number, end: number): Promise<Bytes> {
    const out = new Uint8Array(end - begin), stop = Math.ceil(end / PT)
    let next = Math.floor(begin / PT)
    await Promise.all(Array.from({ length: Math.min(STREAM_PARALLEL, stop - next) }, async () => {
      while (next < stop) {
        const i = next++
        if (this.closed) throw new Error('closed')
        const b = await this.load(i, 'range'), at = i * PT - begin
        out.set(b.subarray(Math.max(0, -at), end - i * PT), Math.max(0, at))
      }
    }))
    return out
  }

  /** Keep about 20 seconds of video ready, so a short pause on Telegram's side is not noticed. */
  private fill(user: string) {
    const p = this.at.get(user)
    if (!p) return
    const bytes = Math.min(AHEAD_MAX, Math.max(AHEAD_MIN, this.rate * AHEAD_SECONDS))
    const end = Math.min(p.last, p.i + Math.ceil(bytes / CT))
    for (let k = p.i + 1; k <= end && this.flight.size < STREAM_PARALLEL; k++) {
      if (!this.cache.has(k) && !this.flight.has(k)) this.load(k, user).then(() => this.fill(user), () => {})
    }
  }

  private load(i: number, user: string): Promise<Bytes> {
    const hit = this.cache.get(i)
    if (hit) {
      this.cache.delete(i) // move to the "recently used" end
      this.cache.set(i, hit)
      return Promise.resolve(hit)
    }
    const f = this.flight.get(i)
    if (f && !f.stop.signal.aborted) { f.users.add(user); return f.job }
    const stop = new AbortController()
    const job = (async () => {
      const t = performance.now()
      const raw = await getRange(this.tx, 'files', this.file.vols[Math.floor(i / VOLUME_CHUNKS)], (i % VOLUME_CHUNKS) * CT, CT, stop.signal)
      this.fetched += raw.length
      this.waits.push(performance.now() - t)
      const plain = await decChunk(await this.key, this.id, i, this.file.size, raw.slice(0, chunkSize(this.file.size, i)))
      if (!this.closed) this.cache.set(i, plain)
      if (this.cache.size > CACHE_CHUNKS) this.cache.delete(this.cache.keys().next().value!)
      return plain
    })().finally(() => { if (this.flight.get(i)?.stop === stop) this.flight.delete(i) })
    this.flight.set(i, { users: new Set([user]), stop, job })
    return job
  }

  /** The player jumped elsewhere or finished: drop downloads nobody is waiting for any more. */
  cancel(user: string) {
    this.at.delete(user)
    for (const f of this.flight.values()) if (f.users.delete(user) && !f.users.size) f.stop.abort()
  }
}
