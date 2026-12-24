import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import * as C from '../src/crypto.ts'
import { Drive } from '../src/drive.ts'
import type { Source } from '../src/files.ts'
import { memoryLocal } from '../src/local.ts'
import { ROOT, Tree } from '../src/tree.ts'
import { forgetVault, hasVault, openVault, saveVault } from '../src/vault.ts'
import { Crash, FakeTelegram } from './fake.ts'

const FAST = 100_000 // fewer PBKDF2 rounds, only to keep the tests quick
const PW = 'correct horse battery'
const source = (size: number, name = 'a.bin', data: Uint8Array = randomBytes(size)): Source & { data: Uint8Array } => ({
  name, mime: 'application/octet-stream', size, mtime: 1, data, read: async (o, n) => new Uint8Array(data.subarray(o, o + n)),
})
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
async function fetchAll(d: Drive, id: string) {
  const h = createHash('sha256')
  await d.download(id, (b) => { h.update(b) })
  return h.digest('hex')
}
async function setup() {
  const tg = new FakeTelegram(), disk = new Map<string, unknown>()
  const { drive, recoveryKey } = await Drive.create(tg.device(), memoryLocal(disk), PW, FAST)
  return { tg, disk, drive, recoveryKey }
}
const join = (tg: FakeTelegram, disk = new Map<string, unknown>(), secret: { password: string } | { recoveryKey: string } = { password: PW }) => Drive.open(tg.device(), memoryLocal(disk), secret)
const shape = (d: Drive) => JSON.stringify([...d.tree.items].sort(([a], [b]) => a < b ? -1 : 1))

describe('saved login', () => {
  const login = { apiId: 12345678, apiHash: 'f00dcafe'.repeat(4), session: `SESSION-${randomBytes(200).toString('base64')}` }
  test('opens with the right password only', async () => {
    const local = memoryLocal()
    await saveVault(local, PW, login, FAST)
    assert.deepEqual(await openVault(local, PW), login)
    await assert.rejects(openVault(local, `${PW} `), C.CannotOpen)
    await assert.rejects(openVault(local, ''), C.CannotOpen)
  })
  test('nothing readable reaches the disk', async () => {
    const disk = new Map<string, unknown>()
    await saveVault(memoryLocal(disk), PW, login, FAST)
    const raw = JSON.stringify([...disk]), plain = JSON.stringify([...disk].map(([, v]) => Buffer.from((v as { d: string }).d, 'base64').toString('latin1')))
    for (const secret of [login.apiHash, String(login.apiId), login.session.slice(0, 24), PW]) assert.ok(!raw.includes(secret) && !plain.includes(secret))
  })
  test('same login and password, different ciphertext every time', async () => {
    const a = new Map<string, unknown>(), b = new Map<string, unknown>()
    await saveVault(memoryLocal(a), PW, login, FAST)
    await saveVault(memoryLocal(b), PW, login, FAST)
    assert.notEqual(JSON.stringify([...a]), JSON.stringify([...b]))
  })
  test('any changed character is noticed, and forgetting removes it', async () => {
    const disk = new Map<string, unknown>(), local = memoryLocal(disk)
    await saveVault(local, PW, login, FAST)
    const v = disk.get('vault') as { d: string }
    for (const i of [0, 20, v.d.length >> 1, v.d.length - 6]) {
      disk.set('vault', { ...v, d: v.d.slice(0, i) + (v.d[i] === 'A' ? 'B' : 'A') + v.d.slice(i + 1) })
      await assert.rejects(openVault(local, PW), C.CannotOpen)
    }
    disk.set('vault', { ...v, i: 1 }) // weakening the lock is refused
    await assert.rejects(openVault(local, PW), C.CannotOpen)
    await forgetVault(local)
    assert.equal(await hasVault(local), false)
  })
})

describe('keys', () => {
  test('recovery key survives sloppy typing', () => {
    for (let i = 0; i < 200; i++) {
      const b = C.rand(20), s = C.showCode(b)
      assert.match(s, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/)
      assert.deepEqual(C.readCode(` ${s.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `), b)
    }
    assert.throws(() => C.readCode('ABC'), C.CannotOpen)
  })
  test('password, recovery key and password change', async () => {
    const { tg, disk, drive, recoveryKey } = await setup()
    const s = source(700_000)
    const { id } = await drive.upload(s)
    await assert.rejects(join(tg, undefined, { password: 'wrong wrong' }), C.CannotOpen)
    await assert.rejects(join(tg, undefined, { recoveryKey: C.showCode(C.rand(20)) }), C.CannotOpen)
    assert.equal(await fetchAll(await join(tg, undefined, { recoveryKey }), id), sha(s.data))

    const other = new Map<string, unknown>(), b = await join(tg, other)
    let told = 0
    b.onNewPassword = () => { told++ }
    await assert.rejects(drive.setPassword({ password: 'wrong wrong' }, 'new password 1', FAST), C.CannotOpen)
    await drive.setPassword({ password: PW }, 'new password 1', FAST)
    await b.refresh()
    assert.equal(told, 1)
    for (const d of [undefined, disk, other]) { // a new device and both known ones
      await assert.rejects(join(tg, d), C.CannotOpen)
      assert.equal(await fetchAll(await join(tg, d, { password: 'new password 1' }), id), sha(s.data))
    }
    assert.equal(await fetchAll(await join(tg, undefined, { recoveryKey }), id), sha(s.data))
  })
  test('chunks cannot be swapped, cut or moved between files', async () => {
    const k = await C.fileKey(C.rand(32)), pt = C.rand(1000), ct = await C.encChunk(k, 'f1', 3, 9999, pt)
    assert.deepEqual(await C.decChunk(k, 'f1', 3, 9999, ct), pt)
    for (const [f, i, n] of [['f1', 4, 9999], ['f2', 3, 9999], ['f1', 3, 9998]] as const) await assert.rejects(C.decChunk(k, f, i, n, ct), C.CannotOpen)
  })
})

describe('files', () => {
  test('edge sizes come back exactly', async () => {
    const { tg, drive } = await setup()
    for (const n of [0, 1, C.PT - 1, C.PT, C.PT + 1, 2 * C.PT, 2 * C.PT + 1, 10 * 1024 * 1024 - 640, 10 * 1024 * 1024, 11_000_001]) {
      const s = source(n, `f${n}`)
      assert.equal(await fetchAll(drive, (await drive.upload(s)).id), sha(s.data), String(n))
    }
    assert.deepEqual(tg.broken, [])
  })
  test('nothing readable on Telegram, including names', async () => {
    const { tg, drive } = await setup()
    const name = 'আমার গোপন ফাইল secret-name.pdf'
    await drive.mkdir('private folder')
    await drive.upload(source(600_000, name, Buffer.alloc(600_000, 'readable text ')))
    const all = Object.values(tg.channels).flat()
    const bodies = all.map(m => m.text + (m.name ?? '') + Buffer.from(m.data ?? []).toString('latin1'))
    const sealed = all.map(m => Buffer.from(m.text.slice(5), 'base64').toString('utf8'))
    for (const x of [...bodies, ...sealed]) for (const w of ['secret-name', 'গোপন', 'private folder', 'readable text', 'application/']) assert.ok(!x.includes(w))
  })
  test('a damaged file is refused', async () => {
    const { tg, drive } = await setup()
    const { id } = await drive.upload(source(900_000))
    tg.channels.files[0].data![400_000] ^= 1
    await assert.rejects(fetchAll(drive, id), C.CannotOpen)
  })
  test('very long Bengali name: caption fits, index keeps it whole', async () => {
    const { tg, drive } = await setup()
    const name = `${'বাংলা নাম '.repeat(60)}.mp4`
    const { id } = await drive.upload(source(10, name))
    assert.equal(drive.tree.items.get(id)!.n, name)
    assert.deepEqual(tg.broken, [])
  })
})

describe('interrupted uploads', () => {
  const data = randomBytes(11_000_000), want = sha(data)
  test('parts already sent are not sent again', async () => {
    const { tg, disk } = await setup()
    let n = 0
    const d1 = await Drive.open(tg.device((op, w) => { if (op === 'part' && w === 'before' && ++n > 12) throw new Crash() }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.upload(source(data.length, 'v.bin', data)))
    const r = await (await join(tg, disk)).upload(source(data.length, 'v.bin', data))
    assert.equal(r.skipped, 12)
    assert.equal(tg.resent, 0)
  })
  test('Telegram dropped the unfinished parts', async () => {
    const { tg, disk } = await setup()
    let n = 0
    const d1 = await Drive.open(tg.device((op, w) => { if (op === 'part' && w === 'before' && ++n > 12) throw new Crash() }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.upload(source(data.length, 'v.bin', data)))
    tg.parts.clear()
    const d2 = await join(tg, disk)
    assert.equal(await fetchAll(d2, (await d2.upload(source(data.length, 'v.bin', data))).id), want)
  })
  test('file edited between the attempts: starts over with a new key', async () => {
    const { tg, disk } = await setup()
    let n = 0
    const d1 = await Drive.open(tg.device((op, w) => { if (op === 'part' && w === 'before' && ++n > 12) throw new Crash() }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.upload(source(data.length, 'v.bin', data)))
    const old = (await d1.unfinished())[0].fk
    const edited = Buffer.from(data)
    edited[3_000_000] ^= 1
    const d2 = await join(tg, disk), r = await d2.upload(source(data.length, 'v.bin', edited))
    assert.equal(r.restarted, true)
    assert.notEqual(d2.tree.items.get(r.id)!.f!.fk, old)
    assert.equal(await fetchAll(d2, r.id), sha(edited))
    assert.equal((await d2.unfinished()).length, 0)
  })
  test('cancelled upload leaves nothing behind', async () => {
    const { tg, disk } = await setup()
    const d1 = await Drive.open(tg.device((op) => { if (op === 'note') throw new Crash() }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.upload(source(data.length, 'v.bin', data)))
    const d2 = await join(tg, disk)
    await d2.cancelUpload((await d2.unfinished())[0].id)
    assert.equal(tg.channels.files.length, 0)
    assert.equal((await d2.unfinished()).length, 0)
  })
})

describe('several devices', () => {
  test('changes made at the same time end the same everywhere', async () => {
    const { tg, drive } = await setup()
    const devices = [drive, await join(tg), await join(tg)]
    let seed = 7
    const R = (n: number) => { seed = seed * 1103515245 + 12345 & 0x7fffffff; return (seed >> 8) % n }
    const count: Record<string, number> = {}
    for (let i = 0; i < 260; i++) {
      await Promise.all(devices.map(async (d) => {
        const ids = [...d.tree.items.keys()], one = () => ids.length ? ids[R(ids.length)] : ROOT
        const dirs = [ROOT, ...ids.filter(x => d.tree.isDir(x))], dir = () => dirs[R(dirs.length)]
        const k = ['mkdir', 'mkdir', 'mkdir', 'move', 'move', 'rename', 'trash', 'restore', 'purge'][R(9)]
        count[k] = (count[k] ?? 0) + 1
        if (k === 'mkdir') await d.mkdir(`d${i}`, dir())
        else if (k === 'move') await d.move([one(), one()], dir())
        else if (k === 'rename') await d.rename(one(), `r${i}`)
        else if (k === 'trash') await d.trash([one()])
        else if (k === 'restore') await d.restore([one()])
        else if (R(4) === 0) await d.purge([one()])
      }))
    }
    await Promise.all(devices.map(d => d.refresh()))
    const fresh = await join(tg)
    for (const d of [...devices, fresh]) { assert.equal(shape(d), shape(drive)); assert.equal(d.unreadable, 0) }
    for (const id of drive.tree.items.keys()) assert.ok(drive.tree.within(id, ROOT) && (drive.tree.all(ROOT).includes(id)), 'reachable from the top')
    assert.ok(drive.tree.items.size > 20 && Object.keys(count).length === 6, JSON.stringify(count))
    assert.ok(tg.channels.index.filter(m => m.text.startsWith('PD1S:')).length > 1, 'snapshots were written')
    assert.deepEqual(tg.broken, [])
  })
  for (const gaps of [false, true]) {
    test(`live messages are enough${gaps ? ', also when numbers are missing' : ', the channel is hardly read'}`, async () => {
      const { tg, drive } = await setup()
      const b = await join(tg), c = await join(tg)
      tg.gaps = gaps
      tg.reads = 0
      for (let i = 0; i < 60; i++) await [drive, b, c][i % 3].mkdir(`d${i}`)
      await Promise.all([1, 2, 3].map(i => b.mkdir(`x${i}`)))
      await new Promise(r => setTimeout(r, 100))
      if (!gaps) assert.ok(tg.reads <= 3, `${tg.reads} reads`)
      assert.equal(shape(b), shape(drive))
      assert.equal(shape(c), shape(drive))
    })
  }
  test('a device that missed live messages catches up in the right order', async () => {
    const { tg, drive } = await setup()
    const b = await join(tg), n = 2 // third device() call
    tg.deaf.add(n)
    tg.deaf.add(n - 1)
    const x = await drive.mkdir('x')
    await drive.rename(x, 'first')
    await drive.rename(x, 'second')
    assert.equal(b.tree.items.size, 0)
    tg.deaf.clear()
    await drive.rename(x, 'third') // b hears only this one, notices the gap and reads the rest
    await new Promise(r => setTimeout(r, 60))
    assert.equal(b.tree.items.get(x)?.n, 'third')
    tg.deaf.add(n)
    tg.deaf.add(n - 1)
    await drive.mkdir('y')
    await b.refresh() // the safety net, when nothing is heard at all
    assert.equal(shape(b), shape(drive))
  })
  test('a new device reads a snapshot, not the whole history', async () => {
    const { tg, drive } = await setup()
    for (let i = 0; i < 450; i++) await drive.mkdir(`d${i}`)
    let pages = 0
    const d = await Drive.open(tg.device((op, w) => { if (op === 'history' && w === 'before') pages++ }), memoryLocal(), { password: PW })
    assert.equal(shape(d), shape(drive))
    assert.ok(pages <= 6, `${pages} pages`)
  })
  test('many changes at once share a few messages', async () => {
    const { tg, drive } = await setup()
    const before = tg.channels.index.length
    await Promise.all(Array.from({ length: 60 }, (_, i) => drive.mkdir(`d${i}`)))
    assert.equal(drive.tree.list(ROOT).length, 60)
    assert.ok(tg.channels.index.length - before <= 5, `${tg.channels.index.length - before} messages`)
    assert.equal(shape(await join(tg)), shape(drive))
  })
  test('a failed change is reported to everyone who waited for it, and only then', async () => {
    const { tg, disk } = await setup()
    let fail = false
    const d = await Drive.open(tg.device((op, w) => { if (fail && op === 'note' && w === 'before') throw new Error('offline') }), memoryLocal(disk), { password: PW })
    fail = true
    const r = await Promise.allSettled([d.mkdir('a'), d.mkdir('b')])
    assert.ok(r.every(x => x.status === 'rejected'))
    fail = false
    await d.mkdir('c')
    assert.deepEqual(d.tree.list(ROOT).map(id => d.tree.items.get(id)!.n), ['c'])
  })
  test('20,000 files stay quick', async () => {
    const { tg, disk, drive } = await setup()
    const dirs = await Promise.all(Array.from({ length: 200 }, (_, i) => drive.mkdir(`folder ${i}`)))
    for (let i = 0; i < 20_000; i++) drive.tree.apply({ t: 'file', id: C.newId(), p: dirs[i % 200], n: `ছবি ${i}.jpg`, at: i, f: { size: 1e6 + i, mime: 'image/jpeg', fk: C.b64(C.rand(32)), sha: C.hex(C.rand(32)), vols: [i] } })
    const time = async (f: () => unknown) => { const t = performance.now(); await f(); return Math.round(performance.now() - t) }
    const ms = { rename: await time(() => drive.rename(dirs[0], 'x')), list: await time(() => drive.tree.list(dirs[5])), snapshot: await time(() => drive.snapshot()), newDevice: 0 }
    let d!: Drive
    ms.newDevice = await time(async () => { d = await join(tg) })
    assert.equal(d.tree.items.size, 20_200)
    console.log(`    20,000 files, ms: ${JSON.stringify(ms)}, snapshot ${(tg.channels.index.at(-1)!.data!.length / 1e6).toFixed(1)} MB`)
    assert.ok(ms.rename < 500 && ms.list < 200 && ms.snapshot < 3000 && ms.newDevice < 5000)
    void disk
  })
  test('damaged cache or snapshot: falls back, loses nothing', async () => {
    const { tg, disk, drive } = await setup()
    for (let i = 0; i < 230; i++) await drive.mkdir(`d${i}`)
    for (let i = 0; i < 100 && !disk.has('drive'); i++) await new Promise(r => setTimeout(r, 100)) // the cache is written with a delay
    const c = disk.get('drive') as { box: string }
    disk.set('drive', { ...c, box: `${c.box.slice(0, 50)}AAAA${c.box.slice(54)}` })
    assert.equal(shape(await join(tg, disk)), shape(drive))
    for (const m of tg.channels.index) if (m.data) m.data[60] ^= 1
    assert.equal(shape(await join(tg)), shape(drive))
  })
  test('strangers and garbage in the channel are ignored', async () => {
    const { tg, drive } = await setup()
    tg.note('hello')
    tg.note('PD1O:not base64 !!')
    tg.note(`PD1O:${Buffer.from(randomBytes(80)).toString('base64')}`)
    await drive.mkdir('x')
    assert.equal(drive.tree.list(ROOT).length, 1)
    assert.equal(drive.unreadable, 2)
  })
  test('a lost connection while reading never skips a change', async () => {
    const { tg, drive } = await setup()
    const big = Array.from({ length: 120 }, (_, i) => `folder with a rather long name ${i}`)
    for (const n of big.slice(0, 40)) await drive.mkdir(n)
    await drive.trash([...drive.tree.items.keys()].flatMap(x => Array<string>(8).fill(x))) // too long for a message, goes as a document
    assert.ok(tg.channels.index.some(m => m.text === 'PD1B'))
    let fail = true
    const d = await Drive.open(tg.device((op) => { if (op === 'get' && fail) throw new Error('file message not found: offline') }), memoryLocal(), { password: PW }).catch(() => undefined)
    assert.equal(d, undefined)
    fail = false
    assert.equal(shape(await join(tg)), shape(drive))
  })
  test('two devices creating a drive at once: one drive', async () => {
    const tg = new FakeTelegram()
    const wait = () => new Promise<void>(r => setTimeout(r, 5))
    const r = await Promise.allSettled([1, 2].map(() => Drive.create(tg.device(wait), memoryLocal(), PW, FAST)))
    assert.equal(r.filter(x => x.status === 'fulfilled').length, 1)
    assert.equal(tg.channels.index.filter(m => m.text.startsWith('PD1K:')).length, 1)
  })
})

describe('deleting and recovering', () => {
  test('purge deletes exactly the right documents, also after a crash in between', async () => {
    const { tg, disk, drive } = await setup()
    const dir = await drive.mkdir('old'), keep = await drive.upload(source(5000, 'keep')), a = await drive.upload(source(5000, 'a'), dir)
    await drive.upload(source(5000, 'b'), dir)
    let dead = false
    const d1 = await Drive.open(tg.device((op) => { if (op === 'remove' || dead) { dead = true; throw new Crash() } }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.purge([dir]))
    d1.close()
    assert.equal(tg.channels.files.length, 3)
    const d2 = await join(tg, disk)
    for (let i = 0; i < 50 && tg.channels.files.length > 1; i++) await new Promise(r => setTimeout(r, 10))
    assert.deepEqual(tg.channels.files.map(m => m.id), d2.tree.items.get(keep.id)!.f!.vols)
    assert.ok(!d2.tree.items.has(a.id) && !d2.tree.items.has(dir))
  })
  test('a file added elsewhere to a deleted folder is kept', () => {
    const t = new Tree()
    t.apply({ t: 'dir', id: 'd', p: ROOT, n: 'd', at: 1 })
    t.apply({ t: 'dir', id: 'late', p: 'd', n: 'late', at: 2 })
    t.apply({ t: 'gone', ids: ['d'] })
    assert.equal(t.items.get('late')!.p, ROOT)
  })
  test('index lost completely: files come back from their captions', async () => {
    const { tg, drive, recoveryKey } = await setup()
    const s = [source(5000, 'এক.txt'), source(11_000_000, 'two.mp4'), source(300_000, 'three.jpg')]
    for (const x of s) await drive.upload(x)
    tg.channels.index = tg.channels.index.filter(m => m.text.startsWith('PD1K:')) // only the key record is left
    const d = await join(tg, undefined, { recoveryKey })
    assert.equal(d.tree.items.size, 0)
    assert.equal((await d.check()).lost.length, 3)
    assert.equal(await d.recover(), 3)
    const got = new Map([...d.tree.items].filter(([, x]) => x.f).map(([id, x]) => [x.n, id]))
    for (const x of s) assert.equal(await fetchAll(d, got.get(x.name)!), sha(x.data))
    assert.equal(await d.recover(), 0)
  })
  test('check reports missing documents', async () => {
    const { tg, drive } = await setup()
    const { id } = await drive.upload(source(5000))
    tg.channels.files = []
    assert.deepEqual((await drive.check()).missing, [id])
  })
})
