// Browser side of the stand-in for Telegram (see fake.ts and server.mjs). Only in the automated test build, never in the real page.
import type { connectTelegram, Note, Transport } from '../src/telegram.ts'
import { tl } from '@mtcute/web'
import { phoneLogin, SessionEnded } from '../src/telegram.ts'

let line: (up: boolean) => void = () => {}
async function post(path: string, body?: BodyInit, signal?: AbortSignal) {
  let r: Response
  for (;;) {
    try { r = await fetch(`./mock/${path}`, { method: 'POST', body, signal }); line(true); break } catch (e) {
      if (signal?.aborted) throw e
      line(false)
      await new Promise(ok => setTimeout(ok, 500)) // like the real library: wait for the line, never give up
    }
  }
  if (!r.ok) {
    const t = await r.text()
    throw /^(FLOOD|PHONE|SESSION|PASSWORD|UPDATE)_/.test(t) ? tl.RpcError.fromTl({ _: 'mt_rpc_error', errorCode: /^FLOOD_/.test(t) ? 420 : 400, errorMessage: t }) : new Error(t) // as the real library does
  }
  return r
}
export const connectMock: typeof connectTelegram = async (login, ui) => {
  line = up => ui.onLine(up)
  if (!login.session && ui.phone) { // the real steps, only the other side is a stand-in
    const ask = async (m: object) => (await post('tg', JSON.stringify(m))).json(), user = { _: 'user', id: 1, firstName: 'Test' }
    await phoneLogin({ call: ask, checkPassword: async (p: object) => { await ask({ _: 'auth.checkPassword', ...p }); return user }, notifyLoggedIn: async () => user } as unknown as Parameters<typeof phoneLogin>[0], login, { ...ui, phone: ui.phone }, 3000)
  } else if (!login.session) ui.onQr('tg://login?token=mock')
  if (!login.session && !ui.phone) await post('scan', undefined, ui.signal)
  if (!login.session) ui.onStatus('Looking for your drive...')
  const { exists, session } = await (await post('hello', JSON.stringify({ hash: login.apiHash, session: login.session, places: login.places }))).json() as { exists: boolean, session: string | null }
  if (!session) throw new SessionEnded()
  let ready = exists, last = Number(await (await post('last')).text()), sentAt = -1e9
  const cbs: ((n: Note) => void)[] = []
  setInterval(async () => { for (const n of await (await post(`live?after=${last}`)).json() as Note[]) { last = n.id; cbs.forEach(c => c(n)) } }, 300)
  const tx: Transport = {
    stats: { waits: {}, waitSeconds: 0, dc: 0, premium: false },
    ready: () => ready,
    prepare: async () => { await post('prepare'); ready = true },
    putPart: async (f, i, t, big, b, s) => { await post(`part?f=${f}&i=${i}&t=${t}&big=${big}`, b, s) },
    commit: async (ch, f, p, big, size, name, caption, rnd) => Number(await (await post(`commit?ch=${ch}&f=${f}&p=${p}&big=${big}&size=${size}&name=${name}&rnd=${rnd}`, caption)).text()),
    getRange: async (ch, m, o, l, s) => {
      const gap = performance.now() - sentAt
      sentAt = performance.now()
      return new Uint8Array(await (await post(`get?ch=${ch}&m=${m}&o=${o}&l=${l}&gap=${gap.toFixed(1)}`, undefined, s)).arrayBuffer())
    },
    locate: async (ch, ids) => { await post(`locate?ch=${ch}`, JSON.stringify(ids)) },
    sendNote: async t => Number(await (await post('note', t)).text()),
    history: async (ch, r) => await (await post(`history?ch=${ch}&after=${r.after ?? 0}&before=${r.before ?? 1e15}`)).json() as Note[],
    onNote: (c) => { cbs.push(c) },
    remove: async (ch, ids) => { await post(`remove?ch=${ch}`, JSON.stringify(ids)) },
    outsiders: async () => {
      const wait = Number(await (await post('pause')).text())
      if (wait) ui.onWait(wait)
      return Number(await (await post('outsiders')).text())
    },
    places: () => ({ files: { id: 11, hash: '111' }, index: { id: 22, hash: '222' } }),
    session: async () => session,
    close: async () => {},
    logout: async () => { await post('logout', session) },
  }
  return tx
}
