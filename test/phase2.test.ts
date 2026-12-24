import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { crc32 as nodeCrc } from 'node:zlib'
import type { KeyRecord } from '../src/crypto.ts'
import { CannotOpen, newId, openKeys } from '../src/crypto.ts'
import { Drive } from '../src/drive.ts'
import type { Source } from '../src/files.ts'
import { memoryLocal } from '../src/local.ts'
import { freeName, Queue } from '../src/queue.ts'
import { ROOT } from '../src/tree.ts'
import type { ZipEntry } from '../src/zip.ts'
import { crc32, safeName, writeZip, zipSize } from '../src/zip.ts'
import { FakeTelegram } from './fake.ts'

const PW = 'correct horse battery', FAST = 100_000
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const source = (size: number, name: string, mtime = 1, data: Uint8Array = randomBytes(size)): Source & { data: Uint8Array } =>
  ({ name, mime: 'x/y', size, mtime, data, read: async (o, n) => new Uint8Array(data.subarray(o, o + n)) })
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
async function setup(step?: Parameters<FakeTelegram['device']>[0]) {
  const tg = new FakeTelegram(), disk = new Map<string, unknown>()
  ;(await Drive.create(tg.device(), memoryLocal(disk), PW, FAST)).drive.close()
  return { tg, disk, drive: await Drive.open(tg.device(step), memoryLocal(disk), { password: PW }) }
}
const idle = async (q: Queue, ms = 20000) => { for (let i = 0; i < ms / 10 && q.busy; i++) await sleep(10); assert.ok(!q.busy, 'queue finished') }
const names = (d: Drive, p = ROOT) => d.tree.list(p).map(id => d.tree.items.get(id)!.n).sort()

describe('upload queue', () => {
  test('names never collide', () => {
    const t = new Set(['a.txt', 'a (1).txt', 'readme', '.env'])
    assert.equal(freeName(t, 'A.txt'), 'A (2).txt')
    assert.equal(freeName(t, 'readme'), 'readme (1)')
    assert.equal(freeName(t, '.env'), '.env (1)')
    assert.equal(freeName(t, 'b.txt'), 'b.txt')
  })
  test('many files: all arrive, small ones side by side, big ones alone', async () => {
    let now = 0, most = 0, withBig = 0
    const sizes = new Map<string, number>()
    const { tg, drive } = await setup()
    const list = [...Array.from({ length: 30 }, (_, i) => source(1000 + i, `s${i}.txt`)), source(9_000_000, 'big1'), source(9_000_001, 'big2')]
    const original = drive.upload.bind(drive)
    drive.upload = async (s, p, o) => {
      sizes.set(s.name, s.size)
      now++
      most = Math.max(most, now)
      if (s.size > 8e6) withBig = Math.max(withBig, now)
      await sleep(5)
      let sending = true
      const end = () => { if (sending) now--; sending = false }
      try { return await original(s, p, { ...o, sent: () => { end(); o?.sent?.() } }) } finally { end() } // waiting for the index entry is not sending
    }
    const q = new Queue(drive)
    q.add(list.map(src => ({ src, parent: ROOT })))
    await idle(q)
    assert.ok(q.jobs.every(j => j.state === 'done'))
    assert.equal(most, 3)
    assert.equal(withBig, 1)
    assert.deepEqual(names(drive), list.map(s => s.name).sort())
    for (const j of q.jobs) { const h = createHash('sha256'); await drive.download(j.item!, (b) => { h.update(b) }); assert.equal(h.digest('hex'), sha((j.src as unknown as { data: Uint8Array }).data)) }
    assert.deepEqual(tg.broken, [])
  })
  test('entries of small files share messages', async () => {
    const { tg, drive } = await setup(async (op, w) => { if (w === 'before' && op !== 'history') await sleep(15) })
    const q = new Queue(drive), n = tg.channels.index.length
    q.add(Array.from({ length: 40 }, (_, i) => ({ src: source(500 + i, `f${i}`), parent: ROOT })))
    await idle(q)
    assert.equal(names(drive).length, 40)
    assert.ok(tg.channels.index.length - n <= 8, `${tg.channels.index.length - n} messages`)
    assert.equal((await drive.unfinished()).length, 0)
    const again = await Drive.open(tg.device(), memoryLocal(), { password: PW })
    assert.deepEqual(names(again), names(drive))
  })
  test('same file again is recognised, another file with that name gets a number', async () => {
    const { tg, drive } = await setup()
    const a = source(5000, 'a.txt'), q = new Queue(drive)
    q.add([{ src: a, parent: ROOT }])
    await idle(q)
    q.add([{ src: a, parent: ROOT }, { src: source(5000, 'a.txt', 2), parent: ROOT }, { src: source(6000, 'a.txt', 3), parent: ROOT }])
    await idle(q)
    assert.deepEqual(names(drive), ['a (1).txt', 'a (2).txt', 'a.txt'])
    assert.equal(q.jobs[1].already, true)
    assert.equal(tg.channels.files.length, 3)
  })
  test('the same file twice at the very same moment does not mix them up', async () => {
    const { drive } = await setup()
    const a = source(3_000_000, 'x.bin')
    const r = await Promise.all([drive.upload(a), drive.upload(a), drive.upload(a)])
    assert.equal(new Set(r.map(x => x.id)).size, 3)
    for (const { id } of r) { const h = createHash('sha256'); await drive.download(id, (b) => { h.update(b) }); assert.equal(h.digest('hex'), sha(a.data)) }
  })
  test('pause keeps what was sent, resume continues, cancel leaves nothing', async () => {
    const { tg, drive } = await setup(async (op, w) => { if (op === 'part' && w === 'before') await sleep(8) })
    const q = new Queue(drive), a = source(20_000_000, 'a'), b = source(20_000_000, 'b')
    q.add([{ src: a, parent: ROOT }, { src: b, parent: ROOT }])
    while (tg.sent < 12) await sleep(5)
    q.pause(q.jobs[0])
    await sleep(100)
    assert.equal(q.jobs[0].state, 'paused')
    assert.equal(q.jobs[1].state, 'running') // the next one uses the free line
    while (q.jobs[1].bytes < 5e6) await sleep(5)
    await q.cancel(q.jobs[1])
    assert.equal(q.jobs.length, 1)
    q.resume(q.jobs[0])
    await idle(q)
    assert.equal(tg.resent <= 6, true, `${tg.resent} parts sent twice`) // only what was in the air when it paused
    assert.deepEqual(names(drive), ['a'])
    assert.equal(tg.channels.files.length, 1)
    assert.equal((await drive.unfinished()).length, 0)
  })
  test('errors: retried by itself, then reported, then retried by hand', async () => {
    let bad = 2
    const { drive } = await setup((op, w) => { if (op === 'part' && w === 'before' && bad > 0) { bad--; throw new Error('line broke') } })
    const q = new Queue(drive, e => (e as Error).message, [10, 10])
    q.add([{ src: source(400_000, 'a'), parent: ROOT }])
    await idle(q)
    assert.equal(q.jobs[0].state, 'done')
    bad = 1e9
    q.add([{ src: source(400_000, 'b'), parent: ROOT }])
    await idle(q)
    assert.equal(q.jobs[1].state, 'failed')
    assert.equal(q.jobs[1].error, 'line broke')
    bad = 0
    q.resume(q.jobs[1])
    await idle(q)
    assert.equal(q.jobs[1].state, 'done')
    assert.deepEqual(names(drive), ['a', 'b'])
  })
})

describe('zip', () => {
  test('checksum', () => {
    for (const n of [0, 1, 7, 8, 9, 1000, 65537]) { const b = randomBytes(n); assert.equal(crc32(b), nodeCrc(b)); assert.equal(crc32(b.subarray(3), crc32(b.subarray(0, 3))), nodeCrc(b)) }
  })
  test('names that Windows refuses', () => {
    assert.equal(safeName('a/b:c?.txt'), 'a_b_c_.txt')
    assert.equal(safeName('dots...'), 'dots')
    assert.equal(safeName('...'), '_')
    assert.equal(safeName('বাংলা নাম.pdf'), 'বাংলা নাম.pdf')
  })
  test('another program opens it: folders, Bengali names, empty files', async () => {
    const files = [['ছবি/নদী.jpg', randomBytes(300_000)], ['ছবি/খালি.txt', Buffer.alloc(0)], ['b.bin', randomBytes(70_001)]] as const
    const entries: ZipEntry[] = [{ path: 'ছবি/', size: 0, at: Date.now() }, { path: 'ফাঁকা folder/', size: 0, at: Date.now() },
      ...files.map(([p, d]) => ({ path: p, size: d.length, at: Date.UTC(2026, 5, 1), read: async (sink: (b: Uint8Array<ArrayBuffer>) => Promise<void>) => { for (let i = 0; i < d.length; i += 50_000) await sink(new Uint8Array(d.subarray(i, i + 50_000))) } }))]
    const parts: Uint8Array[] = []
    await writeZip(entries, async (b) => { parts.push(b) })
    const zip = Buffer.concat(parts)
    assert.equal(zip.length, zipSize(entries))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdzip-')), f = path.join(dir, 't.zip')
    fs.writeFileSync(f, zip)
    try {
      const py = `import zipfile,hashlib,json,sys\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nprint(json.dumps({i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.is_dir()}|{i.filename:'dir' for i in z.infolist() if i.is_dir()}))`
      const got = JSON.parse(execFileSync('python', ['-I', '-X', 'utf8', '-c', py, f], { encoding: 'utf8' }))
      assert.deepEqual(got, { 'ছবি/': 'dir', 'ফাঁকা folder/': 'dir', ...Object.fromEntries(files.map(([p, d]) => [p, sha(d)])) })
    } finally { fs.rmSync(dir, { recursive: true }) }
  })
  test('more than 4 GB: size and structure still agree', async () => {
    const block = new Uint8Array(16 * 1024 * 1024), big = 4.5 * 1024 ** 3
    const e = (p: string, size: number): ZipEntry => ({ path: p, size, at: 1, read: async (sink) => { for (let i = 0; i < size; i += block.length) await sink(i + block.length > size ? block.subarray(0, size - i) as typeof block : block) } })
    const entries = [e('big', big), e('after', 10)]
    let n = 0
    const tail: Uint8Array[] = []
    await writeZip(entries, async (b) => { n += b.length; if (b.length < 1000) tail.push(b.slice()) })
    assert.equal(n, zipSize(entries))
    const end = Buffer.from(tail.at(-1)!)
    assert.equal(end.readUInt32LE(0), 0x06064b50) // ZIP64 record present
    assert.equal(Number(end.readBigUInt64LE(32)), 2)
  })
})

describe('locks', () => {
  test('after a password change nothing on Telegram opens with the old password or the old recovery key', async () => {
    const tg = new FakeTelegram(), { drive, recoveryKey } = await Drive.create(tg.device(), memoryLocal(), PW, FAST)
    await drive.mkdir('x')
    await drive.snapshot()
    await drive.setPassword({ password: PW }, 'second password', FAST)
    await drive.mkdir('y')
    const locks = () => tg.channels.index.filter(m => /^PD1[KS]:/.test(m.text)).map(m => JSON.parse(m.text.slice(5)) as KeyRecord)
    assert.ok(locks().length >= 2)
    for (const r of locks()) { await assert.rejects(openKeys(r, { password: PW }), CannotOpen); await openKeys(r, { password: 'second password' }); await openKeys(r, { recoveryKey }) }
    const fresh = await drive.newRecoveryKey('second password')
    for (const r of locks()) { await assert.rejects(openKeys(r, { recoveryKey }), CannotOpen); await openKeys(r, { recoveryKey: fresh }) }
    const d = await Drive.open(tg.device(), memoryLocal(), { recoveryKey: fresh })
    assert.deepEqual(names(d), ['x', 'y'])
  })
  test('several folders in one message', async () => {
    const { tg, drive } = await setup()
    const a = newId(), b = newId(), n = tg.channels.index.length
    await drive.mkdirs([{ id: a, name: 'a', parent: ROOT }, { id: b, name: 'b', parent: a }])
    assert.equal(tg.channels.index.length, n + 1)
    assert.deepEqual(names(drive, a), ['b'])
  })
})
