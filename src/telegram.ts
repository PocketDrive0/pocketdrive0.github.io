import type { Message } from '@mtcute/web'
import type { Bytes } from './crypto.ts'
import { Chat, InputMedia, Long, MemoryStorage, networkMiddlewares, TelegramClient, tl, User } from '@mtcute/web'

export type Channel = 'files' | 'index'
export interface Note { id: number, text: string, file?: { name: string, size: number } }
/** Where the two channels are, so that a later visit can go straight there. */
export type Places = Record<Channel, { id: number, hash: string }>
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
  /** How many others can reach the two channels. Infinity when one of them is public. */
  outsiders(): Promise<number>
  /** For the encrypted vault only, like the login. */
  places(): Places | undefined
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
  /** Telegram wants a pause. Everything goes on by itself afterwards. */
  onWait(seconds: number): void
  /** false while Telegram cannot be reached. Everything waits and continues by itself afterwards. */
  onLine(connected: boolean): void
  /** Log in with the phone number instead of a QR code. */
  phone?: PhoneUi
  /** The person went back. */
  signal?: AbortSignal
}
/** Where Telegram sent the code. */
export type CodeWay = 'app' | 'sms' | 'call' | 'email' | 'fragment'
export interface PhoneUi {
  /** `problem`: what was wrong with the last answer. */
  number(problem?: string): Promise<string>
  code(way: CodeWay, phone: string, problem?: string): Promise<string>
}
/** The saved login was ended from another device or by Telegram. */
export class SessionEnded extends Error { constructor() { super('This login is no longer valid at Telegram, please log in again') } }

export const errText = (e: unknown): string =>
  tl.RpcError.is(e) ? e.text : e instanceof Error ? e.message || e.name : String(e)

/** How many seconds Telegram asks to wait, if that is what this error says. The library keeps the number apart from the text. */
export function waitOf(e: unknown): number | undefined {
  const t = errText(e)
  return /^FLOOD_(?:PREMIUM_)?WAIT_/.test(t) ? (e as { seconds?: number }).seconds ?? (Number(/\d+/.exec(t)?.[0]) || undefined) : undefined
}
/** Telegram gives a new QR code every 30 seconds. Nobody there after five minutes: stop asking for more. */
const QR_CODES = 10
const QR_GAP = 3000
/** Never ask for QR codes in quick succession, for example when the clock of this PC is wrong. Telegram would lock the login for a while. */
export const qrPace = (gap = QR_GAP) => {
  let last = -Infinity
  return async <C extends { request: { _: string } }, R>(ctx: C, next: (ctx: C) => Promise<R>): Promise<R> => {
    if (ctx.request._ === 'auth.exportLoginToken') {
      const wait = last + gap - performance.now()
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
      last = performance.now()
    }
    return next(ctx)
  }
}

const latin = (s: string) => s.replace(/[০-৯]/g, c => String(c.charCodeAt(0) - 0x9E6))
/**
 * A phone number with its country code, or nothing. The plus sign is required: without it "1712345678" would be a number
 * in another country, and a stranger would get the code.
 */
export const phoneOf = (typed: string): string | undefined => /^\+[1-9]\d{7,14}$/.exec(latin(typed).replace(/[\s().-]/g, '').replace(/^00/, '+'))?.[0]
/** The code as Telegram wants it. People copy it with spaces or a dash. */
export const codeOf = (typed: string): string | undefined => /^\d{3,10}$/.exec(latin(typed).replace(/[\s-]/g, ''))?.[0]

const WAYS: Partial<Record<tl.auth.TypeSentCodeType['_'], CodeWay>> = {
  'auth.sentCodeTypeApp': 'app', 'auth.sentCodeTypeSms': 'sms', 'auth.sentCodeTypeCall': 'call', 'auth.sentCodeTypeEmailCode': 'email', 'auth.sentCodeTypeFragmentSms': 'fragment',
}
const CODE_TRIES = 5
/** Telegram blocks a number for hours when it asks for many codes. */
const CODE_GAP = 60_000
let codeAt = -Infinity
/** For things that should happen, but that nobody has to wait for when Telegram cannot be reached. */
const quietly = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => {}), new Promise(r => setTimeout(r, ms))])

/**
 * Login with the phone number and the code that Telegram sends. The library has the same, but there an expired code is asked
 * for again without end, and a code that came by email is not accepted. Neither the number nor the code is kept anywhere.
 */
export async function phoneLogin(tg: Pick<TelegramClient, 'call' | 'checkPassword' | 'notifyLoggedIn'>, api: { apiId: number, apiHash: string }, ui: Pick<LoginUi, 'askPassword' | 'signal'> & { phone: PhoneUi }, gap = CODE_GAP): Promise<User> {
  const opt = { abortSignal: ui.signal }
  const password = async () => {
    for (let retry = false; ; retry = true) {
      const word = await ui.askPassword(retry)
      try { return await tg.checkPassword({ password: word, ...opt }) } catch (e) { if (!tl.RpcError.is(e, 'PASSWORD_HASH_INVALID')) throw e }
    }
  }
  let phone = '', sent: tl.auth.TypeSentCode | undefined
  for (let why: string | undefined; !sent;) {
    phone = await ui.phone.number(why)
    const rest = Math.ceil((codeAt + gap - performance.now()) / 1000)
    if (rest > 0) { why = `The last code was asked for less than a minute ago. Please try again in ${rest} seconds. Telegram blocks a number that asks for too many codes.`; continue }
    try {
      sent = await tg.call({ _: 'auth.sendCode', phoneNumber: phone.slice(1), ...api, settings: { _: 'codeSettings' } }, opt)
      codeAt = performance.now()
    } catch (e) {
      if (tl.RpcError.is(e, 'SESSION_PASSWORD_NEEDED')) return password()
      if (!tl.RpcError.is(e, 'PHONE_NUMBER_INVALID')) throw e
      why = 'Telegram does not know this number. Check it, with the country code.'
    }
  }
  if (sent._ === 'auth.sentCodeSuccess') return new User(await tg.notifyLoggedIn(sent.authorization))
  const way = sent._ === 'auth.sentCode' ? WAYS[sent.type._] : undefined
  if (sent._ !== 'auth.sentCode' || !way) throw new Error('Telegram does not send a code for this login. Use the QR code.')
  const to = { phoneNumber: phone.slice(1), phoneCodeHash: sent.phoneCodeHash }
  let used = false
  try {
    for (let left = CODE_TRIES, why: string | undefined; ;) {
      const code = await ui.phone.code(way, phone, why)
      try {
        const r = await tg.call({ _: 'auth.signIn', ...to, ...(way === 'email' ? { emailVerification: { _: 'emailVerificationCode', code } } : { phoneCode: code }) }, opt)
        used = true
        if (r._ === 'auth.authorizationSignUpRequired') throw new Error('PHONE_NUMBER_UNOCCUPIED')
        return new User(await tg.notifyLoggedIn(r))
      } catch (e) {
        if (tl.RpcError.is(e, 'SESSION_PASSWORD_NEEDED')) { used = true; return await password() }
        if (tl.RpcError.is(e, 'PHONE_CODE_EXPIRED')) used = true
        if (!(tl.RpcError.is(e, 'PHONE_CODE_INVALID') || tl.RpcError.is(e, 'PHONE_CODE_EMPTY')) || !--left) throw e
        why = `This code is not right. ${left === 1 ? 'One more try' : `${left} more tries`}.`
      }
    }
  } catch (e) {
    if (!used) await quietly(tg.call({ _: 'auth.cancelCode', ...to }), 3000) // nobody else can use it now
    throw e
  }
}

/** Longer pauses than this are not waited for in silence, the person is told instead. */
const WAIT_MOST = 5 * 60_000

/**
 * Every chat of a folder (1 is the archive). The library has the same, but it can ask for one page again and again
 * without end when the last chat of a page has no message. On a real account that made Telegram lock the login.
 */
export async function* allChats(tg: Pick<TelegramClient, 'call'>, folderId: number): AsyncGenerator<tl.TypeChat> {
  const seen = new Set<string>()
  const name = (p: tl.TypePeer) => p._ === 'peerUser' ? `u${p.userId}` : p._ === 'peerChat' ? `g${p.chatId}` : `c${p.channelId}`
  let from: { offsetDate: number, offsetId: number, offsetPeer: tl.TypeInputPeer } = { offsetDate: 0, offsetId: 0, offsetPeer: { _: 'inputPeerEmpty' } }
  for (;;) {
    const r = await tg.call({ _: 'messages.getDialogs', folderId, ...from, limit: 100, hash: Long.ZERO })
    if (r._ === 'messages.dialogsNotModified') return
    yield* r.chats
    const before = seen.size, page = r.dialogs.filter(d => d._ === 'dialog')
    for (const d of page) seen.add(name(d.peer))
    if (r._ === 'messages.dialogs' || seen.size === before) return // that was all, or nothing new came
    // The next page starts after the last chat whose newest message is known.
    const last = page.findLast(d => r.messages.some(m => m._ !== 'messageEmpty' && m.id === d.topMessage && name(m.peerId) === name(d.peer)))
    if (!last) return
    const m = r.messages.find(m => m._ !== 'messageEmpty' && m.id === last.topMessage && name(m.peerId) === name(last.peer)) as tl.RawMessage, p = last.peer
    const user = p._ === 'peerUser' ? r.users.find(u => u.id === p.userId) : undefined, chat = p._ === 'peerChannel' ? r.chats.find(c => c.id === p.channelId) : undefined
    from = { offsetDate: m.date, offsetId: m.id, offsetPeer:
      p._ === 'peerChat' ? { _: 'inputPeerChat', chatId: p.chatId }
      : p._ === 'peerUser' ? (user?._ === 'user' && user.accessHash ? { _: 'inputPeerUser', userId: user.id, accessHash: user.accessHash } : { _: 'inputPeerEmpty' })
      : chat && 'accessHash' in chat && chat.accessHash ? { _: 'inputPeerChannel', channelId: p.channelId, accessHash: chat.accessHash } : { _: 'inputPeerEmpty' } }
  }
}

/**
 * The two channels: where they were last time, or by Telegram's own search. Only when that does not find them, all chats
 * are gone through. Somebody with many chats would otherwise be told to slow down at every login.
 */
export async function findChannels(tg: Pick<TelegramClient, 'getChat' | 'call'>, known?: Places): Promise<Partial<Record<Channel, Chat>>> {
  if (known) {
    const both = await Promise.all((['files', 'index'] as const).map(k => tg.getChat({ _: 'inputPeerChannel', channelId: known[k].id, accessHash: Long.fromString(known[k].hash) }).catch((e) => { if (waitOf(e)) throw e; return undefined })))
    if (both.every(c => c?.isCreator)) return { files: both[0]!, index: both[1]! }
  }
  const found: Partial<Record<Channel, Chat>> = {}
  const consider = (p: Chat) => {
    if (p.chatType !== 'channel' || !p.isCreator) return
    for (const k of ['files', 'index'] as const) {
      // If there are ever two with the same name, every device picks the same one: the oldest.
      if (p.title === TITLES[k] && !(found[k] && Math.abs(found[k].id) < Math.abs(p.id))) found[k] = p
    }
  }
  const r = await tg.call({ _: 'contacts.search', q: 'PocketDrive', limit: 100 }).catch((e) => { if (waitOf(e)) throw e; return undefined })
  for (const c of r?.chats ?? []) if (c._ === 'channel') consider(new Chat(c))
  if (found.files && found.index) return found
  for (const folderId of [0, 1]) for await (const c of allChats(tg, folderId)) if (c._ === 'channel') consider(new Chat(c))
  return found
}

export async function connectTelegram(login: { apiId: number, apiHash: string, session?: string, places?: Places }, ui: LoginUi): Promise<Transport> {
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
        qrPace(),
        ...networkMiddlewares.basic({ floodWaiter: { maxWait: WAIT_MOST, onBeforeWait: (_, s) => ui.onWait(s) } }),
        // Count every "slow down" answer from Telegram. We always obey it, never work around it.
        async (ctx, next) => {
          if (import.meta.env.VITE_AUTO) { const g = globalThis as { pdCalls?: Record<string, number> }, c = g.pdCalls ??= {}; c[ctx.request._] = (c[ctx.request._] ?? 0) + 1 } // tests only
          const res = await next(ctx) as { _?: string, errorMessage?: string } | undefined
          const m = res?._ === 'mt_rpc_error' && /^(FLOOD_(?:PREMIUM_)?WAIT)_(\d+)/.exec(res.errorMessage ?? '')
          if (m) {
            const k = `${ctx.request._} ${m[1]}`
            stats.waits[k] = (stats.waits[k] ?? 0) + 1
            stats.waitSeconds += Number(m[2])
            if (import.meta.env.VITE_AUTO) Object.assign(globalThis, { pdWait: { what: ctx.request._, seconds: Number(m[2]), until: Date.now() + Number(m[2]) * 1000 } }) // tests only
          }
          return res
        },
      ],
    },
  })
  if (import.meta.env.VITE_AUTO) (globalThis as { pdConnecting?: (t: TelegramClient) => void }).pdConnecting?.(tg) // tests only
  tg.onConnectionState.add(s => ui.onLine(s === 'connected' || s === 'updating'))
  let fresh = false // a new login was made just now
  try {
    ui.onStatus('Connecting to Telegram...')
    let retry = false, codes = 0
    const me = ui.phone && !login.session ? await phoneLogin(tg, { apiId: login.apiId, apiHash: login.apiHash }, { ...ui, phone: ui.phone }) : await tg.start({
      abortSignal: ui.signal,
      ...(login.session && { session: login.session, sessionForce: true }),
      qrCodeHandler: (url) => {
        if (login.session) throw new SessionEnded() // the saved login should have been enough
        if (++codes > QR_CODES) throw new Error('nobody scanned the QR code. Press the button to get a new one.')
        ui.onQr(url)
      },
      password: () => ui.askPassword(retry),
      invalidCodeCallback: () => { retry = true },
    })
    fresh = !login.session
    ui.signal?.throwIfAborted()
    stats.premium = me.isPremium
    stats.dc = await tg.getPrimaryDcId()
    const t = new Telegram(tg, stats)
    ui.onStatus('Looking for your drive...')
    await t.find(login.places)
    return t
  } catch (e) {
    // Never leave a login behind that nobody can use or see. Who goes back at the last moment may be logged in already.
    if (fresh || ui.signal?.aborted) await quietly(tg.logOut(), 8000)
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

  async find(known?: Places) { this.chats = await findChannels(this.tg, known) }
  places(): Places | undefined {
    const at = (k: Channel) => { const p = this.chats[k]?.inputPeer; return p?._ === 'inputPeerChannel' ? { id: p.channelId, hash: p.accessHash.toString() } : undefined }
    const files = at('files'), index = at('index')
    return files && index && { files, index }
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

  async outsiders() {
    const both = await Promise.all((['files', 'index'] as const).map(k => this.tg.getFullChat(this.peer(k))))
    return Math.max(...both.map(c => c.username || c.usernames?.length ? Infinity : c.membersCount - 1), 0)
  }

  session() { return this.tg.exportSession() }
  async close() { await this.tg.destroy() }
  async logout() {
    await this.tg.logOut()
    await this.tg.destroy()
  }
}
