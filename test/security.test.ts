import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Chat, Long, networkMiddlewares, tl, User } from '@mtcute/web'
import type { KeyRecord } from '../src/crypto.ts'
import { CannotOpen, epoch } from '../src/crypto.ts'
import { Drive } from '../src/drive.ts'
import { memoryLocal } from '../src/local.ts'
import { strength, weak } from '../src/password.ts'
import { codeOf, phoneLogin, phoneOf, allChats, findChannels, qrPace, waitOf } from '../src/telegram.ts'
import { Crash, FakeTelegram } from './fake.ts'

const PW = 'correct horse battery staple', NEW = 'marble window under seven rivers', FAST = 100_000, wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function two() {
  const tg = new FakeTelegram(), diskA = new Map<string, unknown>(), diskB = new Map<string, unknown>(), first = await Drive.create(tg.device(), memoryLocal(diskA), PW, FAST)
  const b = await Drive.open(tg.device(), memoryLocal(diskB), { password: PW })
  return { tg, a: first.drive, b, key: first.recoveryKey, diskA, diskB }
}
const opens = (tg: FakeTelegram, s: { password: string } | { recoveryKey: string }) => Drive.open(tg.device(), memoryLocal(), s).then((d) => { d.close(); return true }, (e) => { if (e instanceof CannotOpen) return false; throw e })
const locks = (tg: FakeTelegram) => tg.channels.index.filter(m => /^PD1[KS]:/.test(m.text)).map(m => epoch(JSON.parse(m.text.slice(5)) as KeyRecord))

for (const [what, act] of [
  ['writes a snapshot', (b: Drive) => b.snapshot()],
  ['changes the password', (b: Drive) => b.setPassword({ password: PW }, NEW, FAST)],
] as const) test(`a new recovery key survives when another PC ${what}`, async () => {
  const { tg, a, b, key } = await two(), fresh = await a.newRecoveryKey(PW)
  await wait(50)
  await act(b)
  assert.deepEqual([await opens(tg, { recoveryKey: key }), await opens(tg, { recoveryKey: fresh })], [false, true])
})
test('the same when the other PC was offline, was closed, and opens from its own copy', async () => {
  const { tg, a, b, key, diskB } = await two()
  await wait(1600) // its copy is on the disk
  b.close()
  const fresh = await a.newRecoveryKey(PW), again = await Drive.open(tg.device(), memoryLocal(diskB), { password: PW })
  await again.setPassword({ password: PW }, NEW, FAST)
  assert.deepEqual([await opens(tg, { recoveryKey: key }), await opens(tg, { recoveryKey: fresh }), await opens(tg, { password: PW }), await opens(tg, { password: NEW })], [false, true, false, true])
})
test('a late snapshot does not bring the old password back, and is removed', async () => {
  const { tg, a, b } = await two()
  tg.deaf.add(1)
  await a.setPassword({ password: PW }, NEW, FAST)
  await b.snapshot()
  assert.deepEqual([await opens(tg, { password: PW }), await opens(tg, { password: NEW })], [false, true])
  await wait(50)
  assert.ok(locks(tg).every(e => e === 1), `no old lock is left on Telegram: ${locks(tg)}`)
})
test('interrupted at any moment, a password change is finished later and no old lock stays', async () => {
  for (let stop = 1; stop <= 12; stop++) {
    const { tg, a, diskA } = await two()
    a.close()
    let n = -1e9
    const c = await Drive.open(tg.device((_, when) => { if (when === 'after' && ++n === stop) throw new Crash() }), memoryLocal(diskA), { password: PW })
    await wait(30)
    n = 0
    const done = await c.setPassword({ password: PW }, NEW, FAST).then(() => true, () => false)
    c.close()
    n = -1e9
    const word = await opens(tg, { password: NEW }) ? NEW : PW
    assert.ok(done ? word === NEW : await opens(tg, { password: word }), 'one of the two always opens')
    const again = await Drive.open(tg.device(), memoryLocal(diskA), { password: word }).catch(() => Drive.open(tg.device(), memoryLocal(diskA), { password: PW }))
    await wait(120)
    again.close()
    assert.equal(new Set(locks(tg)).size, 1, `stopped after request ${stop}: ${locks(tg)}`)
  }
})
test('a changed or foreign record never opens', async () => {
  const { tg } = await two(), m = tg.channels.index.find(x => x.text.startsWith('PD1K:'))!, r = JSON.parse(m.text.slice(5)) as KeyRecord
  for (const k of ['s', 'p'] as const) {
    const bad = Buffer.from(r[k], 'base64')
    bad[bad.length - 1] ^= 1
    m.text = `PD1K:${JSON.stringify({ ...r, [k]: bad.toString('base64') })}`
    tg.channels.index = tg.channels.index.filter(x => !x.text.startsWith('PD1S:'))
    assert.equal(await opens(tg, { password: PW }), false)
  }
  m.text = `PD1K:${JSON.stringify({ ...r, i: 1 })}` // a lock made cheap to guess is refused
  assert.equal(await opens(tg, { password: PW }), false)
})
test('no drive is made in a channel that others can reach', async () => {
  const tg = new FakeTelegram()
  tg.outsiders = 1
  await assert.rejects(Drive.create(tg.device(), memoryLocal(), PW, FAST), /Somebody else/)
  assert.equal(tg.channels.index.length, 0)
})
test('passwords that are tried first are refused, good ones are not', () => {
  for (const w of ['1234567890', '123456789012', 'password1234', 'aaaaaaaaaaaaaa', 'qwertyuiop123', 'Bangladesh2026', 'P@ssw0rd1234', 'pocketdrive2026', 'abcdefghijklmn', 'iloveyou12345', 'telegramdrive1', 'abcabcabcabc', 'admin@123456', '1qaz2wsx3edc', 'mypassword2026!', 'Dhaka@123456']) assert.ok(weak(w, w), `${w} ${strength(w).toFixed(0)}`)
  for (const w of [PW, NEW, 'green teapot runs sideways', 'কমলা নৌকা উড়ে যায় পাহাড়ে']) assert.equal(weak(w, w), undefined, `${w} ${strength(w).toFixed(0)}`)
  let refused = 0
  for (let i = 0; i < 2000; i++) { const w = randomBytes(12).toString('base64url'); if (weak(w, w)) refused++ }
  assert.ok(refused < 20, `random passwords of 16 signs refused: ${refused} of 2000`)
  assert.match(weak(PW, `${PW}x`)!, /not the same/)
})
test('the waiting time that Telegram asks for is understood, QR codes are not asked for in a rush', async () => {
  const real = (errorMessage: string) => tl.RpcError.fromTl({ _: 'mt_rpc_error', errorCode: 420, errorMessage })
  assert.deepEqual(['FLOOD_WAIT_754', 'FLOOD_PREMIUM_WAIT_9', 'AUTH_KEY_UNREGISTERED'].map(t => waitOf(real(t))), [754, 9, undefined])
  const pace = qrPace(100), at: number[] = [], ask = (_: string) => pace({ request: { _ } }, async () => { at.push(performance.now()) })
  for (let i = 0; i < 4; i++) await ask('auth.exportLoginToken')
  assert.ok(at.slice(1).every((t, i) => t - at[i] > 90), String(at))
  const t = performance.now()
  for (let i = 0; i < 20; i++) await ask('upload.getFile')
  assert.ok(performance.now() - t < 50, 'everything else is not slowed down')
})
const channel = (id: number, title: string, creator = true) => ({ _: 'channel', id, title, creator, broadcast: true, accessHash: Long.fromNumber(id * 7), date: 1, photo: { _: 'chatPhotoEmpty' } }) as unknown as tl.RawChannel
test('the channels are found without going through all chats, and never a stranger\'s', async () => {
  const F = 'PocketDrive Files', I = 'PocketDrive Index'
  let chats = 0, asked = 0
  const tg = (search: tl.RawChannel[], all: tl.RawChannel[], known: tl.RawChannel[] = []) => ({
    getChat: async (p: { channelId: number }) => { asked++; const c = known.find(x => x.id === p.channelId); if (!c) throw new Error('CHANNEL_INVALID'); return new Chat(c) },
    call: async (m: { _: string, folderId?: number }) => m._ === 'contacts.search' ? { chats: search } : (chats++, { _: 'messages.dialogs', dialogs: [], messages: [], users: [], chats: m.folderId ? [] : all }),
  }) as unknown as Parameters<typeof findChannels>[0]
  const ids = (r: Awaited<ReturnType<typeof findChannels>>) => [r.files, r.index].map(c => c && (c.inputPeer as { channelId: number }).channelId)
  const mine = [channel(5, F), channel(6, I)], other = Array.from({ length: 50 }, (_, i) => channel(100 + i, `chat ${i}`)), places = { files: { id: 5, hash: '35' }, index: { id: 6, hash: '42' } }
  assert.deepEqual(ids(await findChannels(tg([], [], mine), places)), [5, 6])
  assert.deepEqual(ids(await findChannels(tg([channel(1, F, false), channel(2, I, false), channel(9, F), ...mine], other))), [5, 6], 'the oldest of my own, not the one of a stranger')
  assert.equal(chats, 0, 'no chat had to be looked at')
  assert.deepEqual(ids(await findChannels(tg(mine, other), places)), [5, 6], 'known places are gone: search')
  assert.deepEqual(ids(await findChannels(tg([mine[0]], [...other, ...mine]))), [5, 6], 'the search missed one: all chats')
  assert.deepEqual(ids(await findChannels(tg([channel(1, F, false)], other))), [undefined, undefined])
  assert.ok(asked)
})
test('a pause that Telegram asks for is waited out, not turned into an error', async () => {
  const told: number[] = [], run = networkMiddlewares.basic({ floodWaiter: { maxWait: 300_000, onBeforeWait: (_, s) => told.push(s) } })
  let n = 0
  const ctx = { request: { _: 'messages.getDialogs' }, manager: { teardownSignal: new AbortController().signal, _log: { warn() {} } }, params: {} }
  const go = (i: number): Promise<unknown> => i < run.length ? run[i](ctx as never, () => go(i + 1) as never) as Promise<unknown> : Promise.resolve(++n === 1 ? { _: 'mt_rpc_error', errorCode: 420, errorMessage: 'FLOOD_WAIT_1' } : { _: 'ok' })
  assert.deepEqual([await go(0), told], [{ _: 'ok' }, [1]])
})
test('going through all chats ends, sees every one, and gets past chats without a message', async () => {
  // 250 chats, newest first. Numbers 95 to 99 have lost their last message: the library's own loop never got past them.
  const all = Array.from({ length: 250 }, (_, i) => ({ id: i + 1, date: 10_000 - i, empty: i >= 95 && i < 100 }))
  let asked = 0
  const tg = { call: async (m: { offsetDate: number, folderId: number }) => {
    if (++asked > 20) throw new Error('endless')
    if (m.folderId) return { _: 'messages.dialogsSlice', count: 0, dialogs: [], messages: [], chats: [], users: [] }
    const page = all.filter(c => !m.offsetDate || c.date < m.offsetDate).slice(0, 100)
    return { _: 'messages.dialogsSlice', count: 250, users: [], chats: page.map(c => channel(c.id, `chat ${c.id}`)),
      dialogs: page.map(c => ({ _: 'dialog', peer: { _: 'peerChannel', channelId: c.id }, topMessage: 7 })), messages: page.filter(c => !c.empty).map(c => ({ _: 'message', id: 7, date: c.date, peerId: { _: 'peerChannel', channelId: c.id } })) }
  } } as unknown as Parameters<typeof allChats>[0]
  const got = new Set<number>()
  for await (const c of allChats(tg, 0)) got.add(c.id)
  assert.equal(got.size, 250)
  assert.ok(asked <= 5, String(asked))
  asked = 0
  const same = { call: async () => { asked++; return { _: 'messages.dialogsSlice', count: 9, users: [], chats: [channel(1, 'x')], messages: [{ _: 'message', id: 7, date: 5, peerId: { _: 'peerChannel', channelId: 1 } }], dialogs: [{ _: 'dialog', peer: { _: 'peerChannel', channelId: 1 }, topMessage: 7 }] } } } as unknown as Parameters<typeof allChats>[0]
  for await (const _ of allChats(same, 0)); // always the same page, as on the real account
  assert.equal(asked, 2)
})

// ---------- login by phone number ----------
const rpc = (text: string) => tl.RpcError.fromTl({ _: 'mt_rpc_error', errorCode: 400, errorMessage: text })
/** Telegram's side: `answers` are given one after the other, an Error is thrown. */
function telegram(answers: Record<string, unknown[]>) {
  const log: { _: string, [k: string]: unknown }[] = [], user = { _: 'user', id: 1, firstName: 'x' }
  const next = (m: { _: string }) => { log.push(m); const a = answers[m._]?.shift(); if (a === undefined) throw new Error(`not expected: ${m._}`); if (a instanceof Error) throw a; return a }
  const tg = { call: async (m: { _: string }) => next(m), checkPassword: async (p: object) => { next({ _: 'password', ...p }); return new User(user as never) }, notifyLoggedIn: async () => user } as unknown as Parameters<typeof phoneLogin>[0]
  return { tg, log, names: () => log.map(m => m._).join() }
}
const sent = (type = 'auth.sentCodeTypeApp') => ({ _: 'auth.sentCode', type: { _: type, length: 5 }, phoneCodeHash: 'H' })
/** The person: gives the answers in this order. */
function person(numbers: string[], codes: string[], words: string[] = []) {
  const problems: (string | undefined)[] = []
  return { problems, ui: { askPassword: async () => words.shift()!, phone: { number: async (p?: string) => { problems.push(p); const n = numbers.shift(); if (!n) throw new Error('nobody there'); return n }, code: async (_: unknown, __: string, p?: string) => { problems.push(p); const c = codes.shift(); if (!c) throw new Error('nobody there'); return c } } } }
}
const API = { apiId: 1, apiHash: 'h' }, IN = { _: 'auth.authorization' }

test('only a full phone number is accepted, so that no stranger gets the code', () => {
  for (const [typed, n] of [['+12025550143', '+12025550143'], ['+1 202-555-0143', '+12025550143'], [' 0012025550143 ', '+12025550143'], ['+১২০২৫৫৫০১৪৩', '+12025550143'], ['+1 (202) 555-0143', '+12025550143']]) assert.equal(phoneOf(typed), n, typed)
  for (const typed of ['', '+', '02025550143', '2025550143', '12025550143', '+02025550143', '+880', '+120255501431234567', '+880179x000417', '+12025550143;1']) assert.equal(phoneOf(typed), undefined, typed)
  assert.deepEqual(['73915', '739 15', '739-15', '৭৩৯১৫', '7391', '', 'abcde', '12345678901'].map(codeOf), ['73915', '73915', '73915', '73915', '7391', undefined, undefined, undefined])
})
test('phone login: number, code and 2-Step password, each asked for again when wrong', async () => {
  const t = telegram({ 'auth.sendCode': [rpc('PHONE_NUMBER_INVALID'), sent()], 'auth.signIn': [rpc('PHONE_CODE_INVALID'), rpc('SESSION_PASSWORD_NEEDED')], 'password': [rpc('PASSWORD_HASH_INVALID'), {}] })
  const p = person(['+12025550199', '+12025550143'], ['11111', '73915'], ['no', 'yes'])
  assert.equal((await phoneLogin(t.tg, API, p.ui, 0)).id, 1)
  assert.equal(t.names(), 'auth.sendCode,auth.sendCode,auth.signIn,auth.signIn,password,password')
  assert.deepEqual({ ...t.log[3] }, { _: 'auth.signIn', phoneNumber: '12025550143', phoneCodeHash: 'H', phoneCode: '73915' })
  assert.match(p.problems[1]!, /does not know this number/)
  assert.match(p.problems[3]!, /4 more tries/)
})
test('phone login ends when it should: expired, wrong five times, nobody there. An unused code is cancelled', async () => {
  const run = async (signIn: unknown[], codes: string[], type?: string) => {
    const t = telegram({ 'auth.sendCode': [sent(type)], 'auth.signIn': signIn, 'auth.cancelCode': [true] })
    const e = await phoneLogin(t.tg, API, person(['+12025550143'], codes).ui, 0).then(() => 'in', (e: Error) => (e as { text?: string }).text ?? e.message)
    return [e, t.log.filter(m => m._ === 'auth.signIn').length, t.names().endsWith('auth.cancelCode')]
  }
  assert.deepEqual(await run([rpc('PHONE_CODE_EXPIRED')], ['1234']), ['PHONE_CODE_EXPIRED', 1, false])
  assert.deepEqual(await run(Array.from({ length: 9 }, () => rpc('PHONE_CODE_INVALID')), Array(9).fill('1234')), ['PHONE_CODE_INVALID', 5, true])
  assert.deepEqual(await run([], []), ['nobody there', 0, true])
  assert.deepEqual(await run([{ _: 'auth.authorizationSignUpRequired' }], ['1234']), ['PHONE_NUMBER_UNOCCUPIED', 1, false])
  assert.deepEqual(await run([rpc('FLOOD_WAIT_900')], ['1234']), ['FLOOD_WAIT_%d', 1, true])
  assert.deepEqual(await run([], ['1234'], 'auth.sentCodeTypeSetUpEmailRequired'), ['Telegram does not send a code for this login. Use the QR code.', 0, false])
})
test('phone login: a code that came by email is given back as one', async () => {
  const t = telegram({ 'auth.sendCode': [sent('auth.sentCodeTypeEmailCode')], 'auth.signIn': [IN] })
  await phoneLogin(t.tg, API, person(['+12025550143'], ['73915']).ui, 0)
  assert.deepEqual(t.log[1].emailVerification, { _: 'emailVerificationCode', code: '73915' })
  assert.equal(t.log[1].phoneCode, undefined)
})
test('phone login: a second code is not asked for right away', async () => {
  const t = telegram({ 'auth.sendCode': [sent(), sent()], 'auth.signIn': [IN, IN] })
  await phoneLogin(t.tg, API, person(['+12025550143'], ['73915']).ui, 0)
  const p = person(['+12025550143'], ['73915'])
  await assert.rejects(phoneLogin(t.tg, API, p.ui, 60_000), /nobody there/)
  assert.match(p.problems[1]!, /try again in (60|59) seconds/)
  assert.equal(t.names(), 'auth.sendCode,auth.signIn')
})
