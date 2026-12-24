// The drive itself: opens it with the password, keeps the index in step with other devices, and owns every change.
import type { Bytes, KeyRecord, Keys } from './crypto.ts'
import { CannotOpen, changePassword, changeRecoveryKey, createKeys, epoch, newId, openJson, openKeys, PART, PBKDF2_ITER, rand, seal, sealJson, text, unb64, unseal, utf8 } from './crypto.ts'
import type { Caption, FileData, Progress, Source, UploadState } from './files.ts'
import { captionBody, chunkCount, download, FileChanged, getRange, isCaption, newUpload, Reader, upload, VOLUME_CHUNKS } from './files.ts'
import type { Local } from './local.ts'
import type { Note, Transport } from './telegram.ts'
import { Thumbs } from './thumbs.ts'
import type { Item, Op } from './tree.ts'
import { ROOT, Tree } from './tree.ts'

// Messages in the index channel
const KEY = 'PD1K:' // locked master key
const OPS = 'PD1O:' // sealed list of changes
const BIG_OPS = 'PD1B' // the same, as a document, when it does not fit in a message
const SNAP = 'PD1S:' // document: the whole tree up to some message, so a new device need not replay everything
const MESSAGE_MAX = 4000
const SNAPSHOT_EVERY = 200

type Secret = { password: string } | { recoveryKey: string }
interface Snapshot { v: 1, upto: number, items: [string, Item][] }
interface Cache { record: KeyRecord, upto: number, box: string }

async function zip(b: Bytes, way: 'pack' | 'unpack'): Promise<Bytes> {
  const s = way === 'pack' ? new CompressionStream('gzip') : new DecompressionStream('gzip')
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer())
}
const parseKey = (s: string): KeyRecord | undefined => {
  try { const r = JSON.parse(s) as KeyRecord; return r.v === 1 && r.kid && r.p && r.r ? r : undefined } catch { return undefined }
}
const lockOf = (m: Note) => m.text.startsWith(KEY) ? parseKey(m.text.slice(KEY.length)) : m.text.startsWith(SNAP) ? parseKey(m.text.slice(SNAP.length)) : undefined

/** Reads the index channel from the newest message backwards and remembers what it has read. */
class Backwards {
  seen: Note[] = []
  private end = false
  private tx: Transport
  constructor(tx: Transport) { this.tx = tx }
  async more(): Promise<boolean> {
    if (this.end) return false
    const page = await this.tx.history('index', { before: this.seen.at(-1)?.id })
    this.seen.push(...page)
    this.end = !page.length
    return !this.end
  }
}
/**
 * The newest lock on the master key. Snapshots carry a copy, so this never has to read far. A snapshot that was on its
 * way while another PC changed the lock carries an old one, so the messages next to it are looked at as well.
 */
async function findKey(back: Backwards): Promise<KeyRecord | undefined> {
  for (let i = 0; ; i++) {
    if (i >= back.seen.length && !await back.more()) return undefined
    const first = lockOf(back.seen[i])
    if (first) return back.seen.slice(i + 1).reduce((best, m) => { const r = lockOf(m); return r?.kid === best.kid && epoch(r) > epoch(best) ? r : best }, first)
  }
}

/** Write the newest state once, however many times it changed while the previous write was running. */
function saver(write: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> = Promise.resolve(), queued: Promise<void> | undefined
  return () => queued ??= running = running.catch(() => {}).then(() => { queued = undefined; return write() })
}

export class Drive {
  tree = new Tree()
  /** Called after anything changed, here or on another device. */
  onChange: () => void = () => {}
  /** Another device set a new password. This device should ask for it and lock its saved login with it. */
  onNewPassword: () => void = () => {}
  /** Messages in the index that could not be read. Should stay 0. */
  unreadable = 0
  readonly tx: Transport
  readonly thumbs: Thumbs
  private local: Local
  private keys: Keys
  private record: KeyRecord
  private upto = 0
  private sinceSnapshot = 0
  private closed = false
  private saveCache = saver(async () => {
    const upto = this.upto
    const box = await sealJson(this.keys.local, 'cache', [...this.tree.items])
    await this.local.set('drive', { record: this.record, upto, box } satisfies Cache)
  })

  private constructor(tx: Transport, local: Local, keys: Keys, record: KeyRecord) {
    this.tx = tx
    this.local = local
    this.keys = keys
    this.record = record
    this.thumbs = new Thumbs(tx, local, keys, id => this.tree.items.get(id)?.f)
  }

  // ---------- open and create ----------
  static async exists(tx: Transport): Promise<boolean> { return tx.ready() && await findKey(new Backwards(tx)) !== undefined }

  /** Only call after the user confirmed that a new, empty drive is wanted. The recovery key is shown once and stored nowhere. */
  static async create(tx: Transport, local: Local, password: string, iterations = PBKDF2_ITER): Promise<{ drive: Drive, recoveryKey: string }> {
    await tx.prepare()
    if (await Drive.exists(tx)) throw new Error('a drive already exists')
    if (await tx.outsiders()) throw new Error('Somebody else can reach the channels "PocketDrive Files" and "PocketDrive Index" on Telegram. Rename or delete them there, then try again.')
    const { keys, record, recoveryKey } = await createKeys(password, iterations)
    const id = await tx.sendNote(KEY + JSON.stringify(record))
    // Two devices may do this at the same moment. The first record in the channel wins.
    const back = new Backwards(tx)
    while (await back.more());
    const first = back.seen.filter(m => m.text.startsWith(KEY)).at(-1)
    if (first && first.id !== id) {
      await tx.remove('index', [id])
      throw new Error('a drive already exists')
    }
    await Drive.forgetLocal(local)
    const drive = new Drive(tx, local, keys, record)
    await drive.start()
    return { drive, recoveryKey }
  }

  /** Throws CannotOpen if the password or recovery key is wrong. */
  static async open(tx: Transport, local: Local, secret: Secret): Promise<Drive> {
    const back = new Backwards(tx)
    const cache = await local.get<Cache>('drive')
    let record: KeyRecord | undefined
    if (cache) {
      // Only what arrived since the last visit can hold a newer lock.
      const news = await newer(tx, cache.upto)
      record = news.reduce((best, m) => { const r = m.text.startsWith(KEY) ? lockOf(m) : undefined; return r?.kid === best.kid && epoch(r) >= epoch(best) ? r : best }, cache.record)
    } else record = await findKey(back)
    if (!record) throw new Error('no drive found')
    const drive = new Drive(tx, local, await openKeys(record, secret), record)
    let cached = false
    if (cache) {
      try {
        drive.tree = new Tree(await openJson<[string, Item][]>(drive.keys.local, 'cache', cache.box))
        drive.upto = cache.upto
        cached = true
      } catch { /* damaged cache: read everything from Telegram instead */ }
    }
    if (!cached) await drive.load(back)
    await drive.start()
    return drive
  }

  private async start() {
    await this.refresh()
    this.tx.onNote(n => void this.heard(n).catch(() => {}))
    void this.finishRemovals().catch(() => {})
    void this.finishRelock().catch(() => {})
    void this.thumbs.sweep().catch(() => {})
    try { this.places = new Map(await openJson<[string, [number, number]][]>(this.keys.local, 'places', await this.local.get<string>('places') ?? '')) } catch { /* none yet */ }
  }
  close() {
    this.closed = true
    clearTimeout(this.cacheTimer)
  }
  /** The cache only saves time at the next start, so it need not follow every single change. */
  private cacheTimer?: ReturnType<typeof setTimeout>
  private saveCacheSoon() {
    this.cacheTimer ??= setTimeout(() => {
      this.cacheTimer = undefined
      if (!this.closed) void this.saveCache().catch(() => {})
    }, 1500)
  }
  static async forgetLocal(local: Local) {
    for (const k of ['drive', 'places', 'relock']) await local.del(k)
    for (const p of ['up:', 'rm:', 'th:']) for (const k of await local.keys(p)) await local.del(k)
  }

  /** First visit from this device: newest readable snapshot plus everything after it. */
  private async load(back: Backwards) {
    let snap: Snapshot | undefined
    for (let i = 0; !snap; i++) {
      if (i >= back.seen.length && !await back.more()) break
      const m = back.seen[i]
      if (!m.text.startsWith(SNAP) || !m.file) continue
      try { snap = JSON.parse(text(await zip(await this.document(m, 'snapshot'), 'unpack'))) as Snapshot } catch { /* use an older one */ }
    }
    if (snap) {
      this.tree = new Tree(snap.items)
      this.upto = snap.upto
    }
  }

  // ---------- staying in step ----------
  /** Apply everything Telegram has that we have not seen, strictly in Telegram's order. */
  private sync = saver(() => this.pull()) // always starts after the call, shared by callers that arrive together
  /** Ask Telegram whether anything was missed. For the first look, and now and then as a safety net. */
  refresh = saver(() => this.line = this.line.catch(() => {}).then(() => this.sync()).then(() => this.pull(true)))
  private line: Promise<void> = Promise.resolve()
  /**
   * Telegram numbers the messages of a channel one by one. The very next number can be applied as it is; only a gap
   * means that something was missed and the channel has to be read. Reading after every change made Telegram answer
   * "slow down" on the real account.
   */
  private async heard(n: Note) {
    this.early.set(n.id, n)
    await this.sync()
  }
  private early = new Map<number, Note>()
  private async pull(look = false) {
    if (this.closed) return
    const news: Note[] = []
    for (let n = this.early.get(this.upto + 1); n; n = this.early.get(n.id + 1)) news.push(n)
    const last = news.at(-1)?.id ?? this.upto
    const known = [...this.early.keys()]
    look ||= known.some(id => id > last)
    if (look) news.push(...await newer(this.tx, last))
    await this.take(news)
    // After reading the channel every note up to now is either applied or deleted there, so none is kept waiting.
    for (const id of known) if (look || id <= this.upto) this.early.delete(id)
  }
  private async take(news: Note[]) {
    let changed = false
    for (const m of news) {
      const ops = await this.read(m)
      for (const op of ops) this.tree.apply(op)
      changed ||= ops.length > 0
      this.sinceSnapshot = m.text.startsWith(SNAP) ? 0 : this.sinceSnapshot + (ops.length ? 1 : 0)
      // Written by a PC that had not heard of the newest password or recovery key yet. It would bring the old one back.
      const lock = m.text.startsWith(SNAP) ? lockOf(m) : undefined
      if (lock?.kid === this.record.kid && epoch(lock) < epoch(this.record)) await this.tx.remove('index', [m.id]).catch(() => {})
      this.upto = m.id
    }
    if (!news.length || this.closed) return
    this.saveCacheSoon()
    if (changed) this.onChange()
    if (this.sinceSnapshot >= SNAPSHOT_EVERY) await this.snapshot().catch(() => {}) // not essential, tried again later
  }
  private async read(m: Note): Promise<Op[]> {
    try {
      if (m.text.startsWith(OPS)) return await openJson<Op[]>(this.keys.index, 'ops', m.text.slice(OPS.length))
      if (m.text === BIG_OPS && m.file) return JSON.parse(text(await this.document(m, 'ops'))) as Op[]
      if (m.text.startsWith(KEY)) {
        const r = parseKey(m.text.slice(KEY.length))
        if (r && r.kid === this.record.kid && epoch(r) >= epoch(this.record)) {
          const password = r.p !== this.record.p
          this.record = r // also when only the recovery key is new
          if (password) this.onNewPassword()
        }
      }
    } catch (e) {
      if (!(e instanceof CannotOpen)) throw e // a network problem: stop here and retry, never skip a change
      this.unreadable++
    }
    return []
  }
  /** Changes made while an earlier message is still on its way travel together in the next one. */
  private waiting: Op[] = []
  private flush = saver(async () => {
    const ops = this.waiting.splice(0)
    if (ops.length) await this.write(ops)
  })
  private async change(ops: Op[], gather = 0) {
    this.waiting.push(...ops)
    if (gather) await new Promise(r => setTimeout(r, gather))
    await this.flush()
    await this.sync()
  }
  private async write(ops: Op[]) {
    const s = OPS + await sealJson(this.keys.index, 'ops', ops)
    if (s.length <= MESSAGE_MAX) { const id = await this.tx.sendNote(s); this.early.set(id, { id, text: s }) } else {
      const b = await seal(this.keys.index, 'ops', utf8(JSON.stringify(ops))), id = await this.putDocument(b, BIG_OPS)
      this.early.set(id, { id, text: BIG_OPS, file: { name: '', size: b.length } })
    }
  }
  async snapshot() {
    const snap: Snapshot = { v: 1, upto: this.upto, items: [...this.tree.items] }
    const body = await seal(this.keys.index, 'snapshot', await zip(utf8(JSON.stringify(snap)), 'pack'))
    const text = SNAP + JSON.stringify(this.record), id = await this.putDocument(body, text)
    this.early.set(id, { id, text, file: { name: '', size: body.length } })
    this.sinceSnapshot = 0
  }
  private async document(m: Note, purpose: string): Promise<Bytes> {
    const out = new Uint8Array(m.file!.size)
    for (let o = 0; o < out.length; o += PART) out.set(await getRange(this.tx, 'index', m.id, o, PART), o)
    return unseal(this.keys.index, purpose, out)
  }
  private async putDocument(b: Bytes, caption: string) {
    const long = () => new DataView(rand(8).buffer).getBigInt64(0).toString()
    const id = long(), parts = Math.ceil(b.length / PART), big = b.length > 10 * 1024 * 1024
    for (let p = 0; p < parts; p++) await this.tx.putPart(id, p, parts, big, b.slice(p * PART, (p + 1) * PART))
    return this.tx.commit('index', id, parts, big, b.length, `${newId()}.bin`, caption, long())
  }

  // ---------- folders and names ----------
  async mkdir(name: string, parent = ROOT): Promise<string> {
    const id = newId()
    await this.change([{ t: 'dir', id, p: parent, n: name, at: Date.now() }])
    return id
  }
  /** Several folders in one step. Ids are chosen by the caller, so a folder can be the parent of a later one. */
  mkdirs(list: { id: string, name: string, parent: string }[]) {
    const at = Date.now()
    return this.change(list.map(x => ({ t: 'dir', id: x.id, p: x.parent, n: x.name, at })))
  }
  rename(id: string, name: string) { return this.change([{ t: 'name', id, n: name }]) }
  move(ids: string[], parent: string) { return this.change([{ t: 'move', ids, p: parent }]) }
  trash(ids: string[]) { return this.change([{ t: 'bin', ids, at: Date.now() }]) }
  restore(ids: string[]) { return this.change([{ t: 'back', ids }]) }

  /** For ever. The index forgets the files first, then Telegram deletes them; an interrupted deletion is finished next time. */
  async purge(ids: string[]) {
    const all = [...new Set(ids.flatMap(id => this.tree.all(id)))].filter(id => this.tree.items.has(id))
    const vols = all.flatMap(id => this.tree.items.get(id)!.f?.vols ?? [])
    const job = `rm:${newId()}`
    if (vols.length) await this.local.set(job, await sealJson(this.keys.local, 'removal', { all, vols }))
    await this.change([{ t: 'gone', ids: all }])
    if (vols.length) await this.finishRemovals()
    await this.thumbs.forget(all).catch(() => {})
  }
  private async finishRemovals() {
    for (const k of await this.local.keys('rm:')) {
      let r: { all: string[], vols: number[] }
      try { r = await openJson(this.keys.local, 'removal', (await this.local.get<string>(k))!) } catch { await this.local.del(k); continue }
      // Delete only what the index really gave up, never something that is still listed.
      const kept = new Set([...this.tree.items.values()].flatMap(x => x.f?.vols ?? []))
      if (!r.all.some(id => this.tree.items.has(id))) await this.tx.remove('files', r.vols.filter(v => !kept.has(v)))
      await this.local.del(k)
    }
  }

  // ---------- files ----------
  private uploading = new Set<string>()
  /**
   * Upload a file, or continue an earlier attempt at the same file. `opt.name` is the name it gets in the drive,
   * `opt.started` tells which unfinished upload this is, for `cancelUpload`. `opt.sent` is called when all data is on
   * Telegram and only the entry in the index is missing, so the next file can start already.
   */
  async upload(src: Source, parent = ROOT, opt: { progress?: Progress, signal?: AbortSignal, name?: () => string, started?: (id: string) => void, sent?: () => void } = {}): Promise<{ id: string, sent: number, skipped: number, restarted: boolean }> {
    // Two uploads of the same file at the same moment must not share one state, that would mix them up.
    let st = (await this.unfinished()).find(u => u.name === src.name && u.size === src.size && u.mtime === src.mtime && u.parent === parent && !this.uploading.has(u.id))
    let restarted = false
    for (;;) {
      const state = st ??= newUpload(src, parent)
      this.uploading.add(state.id)
      opt.started?.(state.id)
      const save = saver(async () => { await this.local.set(`up:${state.id}`, await sealJson(this.keys.local, 'upload', state)) })
      try {
        const r = await upload(this.tx, this.keys, src, state, save, opt)
        opt.sent?.()
        // Telegram limits how many messages one account sends. With many small files their entries share one message.
        if (!this.tree.items.has(state.id)) await this.change([{ t: 'file', id: state.id, p: parent, n: opt.name?.() ?? src.name, at: Date.now(), f: r.file }], this.uploading.size > 1 ? 1200 : 0)
        await this.local.del(`up:${state.id}`)
        if (state.th) await this.thumbs.keep(state.id, unb64(state.th)).catch(() => {})
        return { id: state.id, sent: r.sent, skipped: r.skipped, restarted }
      } catch (e) {
        if (!(e instanceof FileChanged) || restarted) throw e
        await this.cancelUpload(state.id)
        st = undefined
        restarted = true
      } finally { this.uploading.delete(state.id) }
    }
  }
  async unfinished(): Promise<UploadState[]> {
    const out: UploadState[] = []
    for (const k of await this.local.keys('up:')) {
      try { out.push(await openJson<UploadState>(this.keys.local, 'upload', (await this.local.get<string>(k))!)) } catch { await this.local.del(k) }
    }
    return out
  }
  /** Forget an unfinished upload and delete the parts of it that already reached Telegram. */
  async cancelUpload(id: string) {
    const u = (await this.unfinished()).find(x => x.id === id)
    if (u && !this.tree.items.has(id)) await this.tx.remove('files', u.vols.flatMap(v => v.msg ?? []))
    await this.local.del(`up:${id}`)
  }
  private file(id: string): FileData {
    const f = this.tree.items.get(id)?.f
    if (!f) throw new Error('no such file')
    return f
  }
  reader(id: string) { return new Reader(this.tx, id, this.file(id), this.tree.items.get(id)!.n) }
  /** Where a video was left: second and time of day. Written on this PC while it plays, and to the index when it is closed. */
  private places = new Map<string, [number, number]>()
  private savePlaces = saver(async () => { await this.local.set('places', await sealJson(this.keys.local, 'places', [...this.places].slice(-200))) })
  place(id: string): number {
    const here = this.places.get(id), there = this.tree.items.get(id)?.s
    return (here && (!there || here[1] >= there[1]) ? here : there)?.[0] ?? 0
  }
  async setPlace(id: string, second: number, share: boolean) {
    const at = Date.now()
    this.places.delete(id)
    this.places.set(id, [second, at])
    await this.savePlaces()
    if (share && this.tree.items.has(id) && Math.abs((this.tree.items.get(id)!.s?.[0] ?? 0) - second) > 5) await this.change([{ t: 'seen', id, s: second, at }])
  }
  download(id: string, sink: (b: Bytes) => void | Promise<void>, opt?: { progress?: Progress, signal?: AbortSignal }) { return download(this.tx, id, this.file(id), sink, opt) }

  // ---------- safety ----------
  async setPassword(old: Secret, password: string, iterations = PBKDF2_ITER) {
    await this.newestLock()
    await this.relock(await changePassword(this.record, old, password, iterations))
  }
  async newRecoveryKey(password: string): Promise<string> {
    await this.newestLock()
    const { record, recoveryKey } = await changeRecoveryKey(this.record, password)
    await this.relock(record)
    return recoveryKey
  }
  /** A new lock is made from the newest one, so a change on another PC is never undone. */
  private async newestLock() {
    await this.refresh()
    const there = await findKey(new Backwards(this.tx))
    if (there?.kid === this.record.kid && epoch(there) >= epoch(this.record)) this.record = there
  }
  /** Put a new lock on the master key and remove every older one, so an old password is worth nothing any more. */
  private async relock(record: KeyRecord) {
    await this.local.set('relock', true)
    this.record = record
    const id = await this.tx.sendNote(KEY + JSON.stringify(record))
    this.early.set(id, { id, text: KEY + JSON.stringify(record) })
    await this.sync()
    await this.saveCache()
    await this.finishRelock()
  }
  /** Runs again at the next start when it was interrupted, otherwise an old lock could stay for ever. */
  private async finishRelock() {
    if (!await this.local.get('relock')) return
    await this.snapshot() // carries the new lock; the older snapshots carry the old one
    const back = new Backwards(this.tx), mine = JSON.stringify(this.record)
    while (await back.more());
    if (!back.seen.some(m => m.text === KEY + mine) || !back.seen.some(m => m.text === SNAP + mine)) return // never remove the old before the new is really there
    const old = back.seen.filter((m) => { const r = lockOf(m); return r?.kid === this.record.kid && epoch(r) < epoch(this.record) }).map(m => m.id)
    if (old.length) await this.tx.remove('index', old)
    await this.local.del('relock')
  }

  /** Compare the index with what is really on Telegram. Reads only, changes nothing. */
  async check(): Promise<{ missing: string[], unlisted: number[], lost: { id: string, name: string, file: FileData }[] }> {
    const there = new Map<number, Note>()
    for (let before: number | undefined; ;) {
      const page = await this.tx.history('files', { before })
      if (!page.length) break
      for (const m of page) if (m.file) there.set(m.id, m)
      before = page.at(-1)!.id
    }
    const listed = new Set<number>(), missing: string[] = []
    for (const [id, x] of this.tree.items) {
      x.f?.vols.forEach(v => listed.add(v))
      if (x.f?.vols.some(v => !there.has(v))) missing.push(id)
    }
    const busy = new Set((await this.unfinished()).map(u => u.id))
    const found = new Map<string, { c: Caption, vols: (number | undefined)[], sha?: string, th?: number }>()
    const unlisted: number[] = []
    for (const [msg, m] of there) {
      if (listed.has(msg)) continue
      try {
        const c = await openJson<Caption>(this.keys.meta, 'caption', isCaption(m.text) ? captionBody(m.text) : '')
        if (busy.has(c.f) || this.tree.items.has(c.f)) continue
        unlisted.push(msg)
        const g = found.get(c.f) ?? { c, vols: Array<number | undefined>(c.n).fill(undefined) }
        g.vols[c.v] ??= msg
        if (c.h) g.sha = [...unb64(c.h)].map(x => x.toString(16).padStart(2, '0')).join('')
        g.th ??= c.t
        found.set(c.f, g)
      } catch { /* not ours */ }
    }
    const lost = [...found].filter(([, g]) => g.sha && g.vols.every(v => v !== undefined) && g.vols.length === Math.ceil(chunkCount(g.c.s) / VOLUME_CHUNKS))
      .map(([id, g]) => ({ id, name: g.c.c, file: { size: g.c.s, mime: g.c.m, fk: g.c.k, sha: g.sha!, vols: g.vols as number[], ...(g.th && { th: g.th }) } }))
    return { missing, unlisted, lost }
  }
  /** Put complete files that the index does not know back into a "Recovered" folder. */
  async recover(): Promise<number> {
    const { lost } = await this.check()
    if (!lost.length) return 0
    const dir = newId(), at = Date.now()
    const ops: Op[] = [{ t: 'dir', id: dir, p: ROOT, n: 'Recovered', at }, ...lost.map(l => ({ t: 'file' as const, id: l.id, p: dir, n: l.name, at, f: l.file }))]
    for (let i = 0; i < ops.length; i += 500) await this.change(ops.slice(i, i + 500))
    return lost.length
  }
}

/** Everything after message `after`, oldest first. */
async function newer(tx: Transport, after: number): Promise<Note[]> {
  const out: Note[] = []
  for (;;) {
    const page = await tx.history('index', { after, before: out.at(-1)?.id })
    out.push(...page)
    // Read on until the oldest one is the direct successor, or nothing is left.
    if (!page.length || page.at(-1)!.id === after + 1) return out.reverse()
  }
}

