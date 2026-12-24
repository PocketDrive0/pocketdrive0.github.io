import type { Chat, Message } from '@mtcute/web'
import type { Bytes } from './crypto.ts'
import { InputMedia, Long, MemoryStorage, networkMiddlewares, TelegramClient, tl } from '@mtcute/web'

export type Channel = 'files' | 'index'
export interface Note { id: number, text: string, file?: { name: string, size: number } }
export interface Stats { waits: Record<string, number>, waitSeconds: number, dc: number | null, premium: boolean | null }

/** What the drive needs from Telegram. The automated tests use another implementation. */
export interface Transport {
  stats: Stats
  /** Do both channels exist? */
  ready(): boolean
  /** Create the channels that are missing. */
  prepare(): Promise<void>
  putPart(fileId: string, index: number, total: number, big: boolean, bytes: Bytes, signal?: AbortSignal): Promise<void>
  commit(channel: Channel, fileId: string, parts: number, big: boolean, size: number, name: string, caption: string, randomId: string): Promise<number>
  getRange(channel: Channel, messageId: number, offset: number, limit: number, signal?: AbortSignal): Promise<Bytes>
  /** Look up many files with one question, before they are read one by one. */
  locate(channel: Channel, messageIds: number[]): Promise<void>
  sendNote(text: string): Promise<number>
  /** One page, newest first, between two message ids (both exclusive). Empty when there is nothing more. */
  history(channel: Channel, range: { after?: number, before?: number }): Promise<Note[]>
  /** A new message in the index channel, as it arrives. */
  onNote(cb: (n: Note) => void): void
  remove(channel: Channel, ids: number[]): Promise<void>
  /** The login, for the encrypted vault only. */
  session(): Promise<string>
  close(): Promise<void>
  logout(): Promise<void>
}

// The automated run uses its own channels, so it never touches a real drive.
const TITLES: Record<Channel, string> = import.meta.env?.VITE_AUTO
  ? { files: `PocketDrive Files (AutoTest ${import.meta.env.VITE_AUTO})`, index: `PocketDrive Index (AutoTest ${import.meta.env.VITE_AUTO})` }
  : { files: 'PocketDrive Files', index: 'PocketDrive Index' }

export interface LoginUi {
  onQr(url: string): void
  askPassword(retry: boolean): Promise<string>
  onStatus(s: string): void
  /** false while Telegram cannot be reached. Everything waits and continues by itself afterwards. */
  onLine(connected: boolean): void
}
/** The saved login was ended from another device or by Telegram. */
export class SessionEnded extends Error { constructor() { super('This login is no longer valid at Telegram, please log in with the QR code again') } }

export const errText = (e: unknown): string =>
  tl.RpcError.is(e) ? e.text : e instanceof Error ? e.message || e.name : String(e)

export async function connectTelegram(login: { apiId: number, apiHash: string, session?: string }, ui: LoginUi): Promise<Transport> {
  const stats: Stats = { waits: {}, waitSeconds: 0, dc: null, premium: null }
  const tg = new TelegramClient({
    apiId: login.apiId,
    apiHash: login.apiHash,
    // Memory only. The library's own disk storage is not encrypted, so it is never used. See vault.ts.
    storage: new MemoryStorage(),
    initConnectionOptions: { deviceModel: 'PocketDrive (web)', appVersion: '0.1.0' },
    network: {
      // Notice a silently dead connection (Wi-Fi change, PC woke up) in seconds. The library's default is one minute.
      pingInterval: 10_000,
      // One download connection on purpose. With two or more, a full internet line starves one of them, and the
      // video waits for seconds on whichever chunk landed there. Measured on a 20 Mbps line: same speed, but the
      // slowest answer took 1.5 s with one connection, 4 s with two (the library default) and 6.5 s with four.
      connectionCount: (kind, dc, premium) =>
        kind === 'main' ? 0 : kind === 'download' ? 1 : kind === 'downloadSmall' ? 2 : premium || (dc !== 2 && dc !== 4) ? 8 : 4,
      middlewares: [
        ...networkMiddlewares.basic(),
        // Count every "slow down" answer from Telegram. We always obey it, never work around it.
        async (ctx, next) => {
          const res = await next(ctx) as { _?: string, errorMessage?: string } | undefined
          const m = res?._ === 'mt_rpc_error' && /^(FLOOD_(?:PREMIUM_)?WAIT)_(\d+)/.exec(res.errorMessage ?? '')
          if (m) {
            const k = `${ctx.request._} ${m[1]}`
            stats.waits[k] = (stats.waits[k] ?? 0) + 1
            stats.waitSeconds += Number(m[2])
          }
          return res
        },
      ],
    },
  })
  if (import.meta.env.VITE_AUTO) (globalThis as { pdConnecting?: (t: TelegramClient) => void }).pdConnecting?.(tg) // tests only
  tg.onConnectionState.add(s => ui.onLine(s === 'connected' || s === 'updating'))
  try {
    ui.onStatus('Connecting to Telegram...')
    let retry = false
    const me = await tg.start({
      ...(login.session && { session: login.session, sessionForce: true }),
      qrCodeHandler: (url) => {
        if (login.session) throw new SessionEnded() // the saved login should have been enough
        ui.onQr(url)
      },
      password: () => ui.askPassword(retry),
      invalidCodeCallback: () => { retry = true },
    })
    stats.premium = me.isPremium
    stats.dc = await tg.getPrimaryDcId()
    const t = new Telegram(tg, stats)
    ui.onStatus('Looking for your drive...')
    await t.find()
    return t
  } catch (e) {
    await tg.destroy().catch(() => {})
    if (login.session && tl.RpcError.is(e) && /AUTH_KEY|SESSION_|USER_DEACTIVATED/.test(e.text)) throw new SessionEnded()
    throw e
  }
}

function note(m: Message): Note {
  const d = m.media?.type === 'document' ? m.media : undefined
  return { id: m.id, text: m.text, ...(d && { file: { name: d.fileName ?? '', size: d.fileSize ?? 0 } }) }
}

class Telegram implements Transport {
  stats: Stats
  private tg: TelegramClient
  private chats: Partial<Record<Channel, Chat>> = {}
  private docs = new Map<string, Promise<{ location: any, dcId: number, size: number }>>()
  constructor(tg: TelegramClient, stats: Stats) { this.tg = tg; this.stats = stats }

  async find() {
    for await (const d of this.tg.iterDialogs({ archived: 'keep' })) {
      const p = d.peer
      if (p.type !== 'chat' || p.chatType !== 'channel' || !p.isCreator) continue
      for (const k of ['files', 'index'] as const) {
        // If there are ever two with the same name, every device picks the same one: the oldest.
        if (p.title === TITLES[k] && !(this.chats[k] && Math.abs(this.chats[k].id) < Math.abs(p.id))) this.chats[k] = p
      }
    }
  }
  ready() { return !!(this.chats.files && this.chats.index) }
  async prepare() {
    for (const k of ['files', 'index'] as const) {
      this.chats[k] ??= await this.tg.createChannel({ title: TITLES[k], description: 'Encrypted storage of PocketDrive. Do not delete or post here.' })
    }
  }
  private peer(k: Channel) {
    const c = this.chats[k]
    if (!c) throw new Error('drive channels are missing')
    return c.inputPeer
  }

  async putPart(fileId: string, index: number, total: number, big: boolean, bytes: Bytes, signal?: AbortSignal) {
    const id = Long.fromString(fileId)
    const ok = await this.tg.call(
      big
        ? { _: 'upload.saveBigFilePart', fileId: id, filePart: index, fileTotalParts: total, bytes }
        : { _: 'upload.saveFilePart', fileId: id, filePart: index, bytes },
      { kind: 'upload', maxRetryCount: Infinity, floodSleepThreshold: Infinity, abortSignal: signal })
    signal?.throwIfAborted()
    if (!ok) throw new Error(`part ${index} rejected`)
  }

  async commit(channel: Channel, fileId: string, parts: number, big: boolean, size: number, name: string, caption: string, randomId: string) {
    const id = Long.fromString(fileId)
    const msg = await this.tg.sendMedia(this.peer(channel), InputMedia.document({
      inputFile: big ? { _: 'inputFileBig', id, parts, name } : { _: 'inputFile', id, parts, name, md5Checksum: '' },
      size,
      mime: 'application/octet-stream',
    }, { fileName: name }), { caption, randomId: Long.fromString(randomId), silent: true })
    const doc = this.docOf(msg)
    if (doc.size !== size) throw new Error(`Telegram stored ${doc.size} bytes, expected ${size}`)
    this.docs.set(`${channel}/${msg.id}`, Promise.resolve(doc))
    return msg.id
  }

  private docOf(msg: Message | null) {
    const m = msg?.media
    if (!m || m.type !== 'document' || m.dcId === undefined) throw new Error('file message not found')
    return { location: typeof m.location === 'function' ? m.location() : m.location, dcId: m.dcId, size: m.fileSize ?? -1 }
  }
  private doc(channel: Channel, messageId: number, refresh = false) {
    const k = `${channel}/${messageId}`
    let d = this.docs.get(k)
    if (!d || refresh) {
      d = this.tg.getMessages(this.peer(channel), messageId).then(r => this.docOf(r[0]))
      d.catch(() => this.docs.delete(k))
      this.docs.set(k, d)
    }
    return d
  }

  async locate(channel: Channel, messageIds: number[]) {
    const ids = [...new Set(messageIds)].filter(id => !this.docs.has(`${channel}/${id}`))
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100), got = this.tg.getMessages(this.peer(channel), part)
      part.forEach((id, k) => {
        const key = `${channel}/${id}`, d = got.then(r => this.docOf(r[k]))
        d.catch(() => this.docs.delete(key))
        this.docs.set(key, d)
      })
      await got
    }
  }

  async getRange(channel: Channel, messageId: number, offset: number, limit: number, signal?: AbortSignal): Promise<Bytes> {
    for (let attempt = 0; ; attempt++) {
      const { location, dcId } = await this.doc(channel, messageId, attempt > 0)
      try {
        const r = await this.tg.call({ _: 'upload.getFile', location, offset, limit },
          { dcId, kind: 'download', maxRetryCount: Infinity, floodSleepThreshold: Infinity, abortSignal: signal })
        signal?.throwIfAborted()
        if (r._ !== 'upload.file') throw new Error('Telegram CDN redirect, not supported')
        return r.bytes as Bytes
      } catch (e) {
        if (attempt < 2 && tl.RpcError.is(e) && e.text.startsWith('FILE_REFERENCE')) continue
        throw e
      }
    }
  }

  async sendNote(text: string) {
    return (await this.tg.sendText(this.peer('index'), text, { silent: true, disableWebPreview: true })).id
  }
  async history(channel: Channel, { after = 0, before }: { after?: number, before?: number }) {
    const page = await this.tg.getHistory(this.peer(channel), { limit: 100, minId: after, ...(before && { offset: { id: before, date: 0 } }) })
    return page.map(note)
  }
  onNote(cb: (n: Note) => void) { this.tg.onNewMessage.add((m) => { if (m.chat.id === this.chats.index?.id) cb(note(m)) }) }
  async remove(channel: Channel, ids: number[]) {
    for (let i = 0; i < ids.length; i += 100) await this.tg.deleteMessagesById(this.peer(channel), ids.slice(i, i + 100))
  }

  session() { return this.tg.exportSession() }
  async close() { await this.tg.destroy() }
  async logout() {
    await this.tg.logOut()
    await this.tg.destroy()
  }
}
