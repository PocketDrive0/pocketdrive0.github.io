import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import { CT, PT } from '../src/crypto.ts'
import { Drive } from '../src/drive.ts'
import type { Source } from '../src/files.ts'
import { cipherSize, thumbOf, thumbPlace, VOLUME_CHUNKS } from '../src/files.ts'
import { kindOf, servedType, typeOf } from '../src/kind.ts'
import { memoryLocal } from '../src/local.ts'
import { belongsTo, parseSubtitles } from '../src/subtitles.ts'
import { ROOT } from '../src/tree.ts'
import { Crash, FakeTelegram } from './fake.ts'

const PW = 'correct horse battery', FAST = 100_000
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
/** A stand-in for a real picture: recognisable, and it starts like WebP. */
const picture = (n: number) => new Uint8Array(Buffer.concat([Buffer.from('RIFF'), randomBytes(n - 4)]))
const source = (size: number, name = 'a.jpg', pic?: Uint8Array<ArrayBuffer>, data: Uint8Array = randomBytes(size)): Source & { data: Uint8Array } =>
  ({ name, mime: 'image/jpeg', size, mtime: 1, data, read: async (o, n) => new Uint8Array(data.subarray(o, o + n)), ...(pic && { thumb: async () => pic }) })
async function setup(step?: Parameters<FakeTelegram['device']>[0]) {
  const tg = new FakeTelegram(), disk = new Map<string, unknown>()
  ;(await Drive.create(tg.device(), memoryLocal(disk), PW, FAST)).drive.close()
  return { tg, disk, drive: await Drive.open(tg.device(step), memoryLocal(disk), { password: PW }) }
}
const join = (tg: FakeTelegram, disk = new Map<string, unknown>()) => Drive.open(tg.device(), memoryLocal(disk), { password: PW })
async function whole(d: Drive, id: string) { const h = createHash('sha256'); await d.download(id, (b) => { h.update(b) }); return h.digest('hex') }
async function shown(d: Drive, ids: string[]) {
  d.thumbs.want(ids)
  for (let i = 0; i < 400 && ids.some(id => !d.thumbs.get(id)); i++) await sleep(5)
  return ids.map(id => d.thumbs.get(id))
}
const url = (b: Uint8Array) => `data:image/webp;base64,${Buffer.from(b).toString('base64')}`

describe('small pictures', () => {
  test('place: one request, whatever the size', () => {
    for (let i = 0; i < 20_000; i++) {
      const cipher = Math.floor(Math.random() * 270e6), n = 1 + Math.floor(Math.random() * 32768), { off, limit } = thumbPlace(cipher, n)
      assert.ok(off >= cipher && off % 4096 === 0 && limit >= n && 1048576 % limit === 0 && Math.floor(off / 1048576) === Math.floor((off + limit - 1) / 1048576), `${cipher} ${n}`)
    }
  })
  test('file and picture both come back exactly, for every awkward size', async () => {
    const { tg, drive } = await setup()
    // around chunk, part, "big file" and megabyte borders
    const sizes = [1, 5000, PT - 1, PT, PT + 1, 2 * PT - 20_000, 2 * PT - 100, 2 * PT, 2 * PT + 1, 4 * PT - 5000, 10 * 1024 * 1024 - 20_000, 10 * 1024 * 1024, 11_000_001]
    const made = []
    for (const [i, n] of sizes.entries()) { const pic = picture([20, 4000, 9000, 32700][i % 4]), s = source(n, `f${n}`, pic); made.push({ s, pic, id: (await drive.upload(s)).id }) }
    const other = await join(tg)
    const urls = await shown(other, made.map(m => m.id))
    for (const [i, m] of made.entries()) {
      assert.equal(urls[i], url(m.pic), `picture of ${m.s.size}`)
      assert.equal(await whole(other, m.id), sha(m.s.data), `file of ${m.s.size}`)
      const r = other.reader(m.id), last = Math.ceil(m.s.size / PT) - 1
      assert.deepEqual(Buffer.from(await r.chunk(last, last, 'x')), Buffer.from(m.s.data.subarray(last * PT)))
    }
    assert.equal(tg.channels.files.length, sizes.length) // no extra messages
    assert.deepEqual(tg.broken, [])
  })
  test('a full last volume grows by the picture', async () => {
    const size = VOLUME_CHUNKS * PT, f = { size, mime: '', fk: '', sha: '', vols: [7, 9], th: 5000 }
    assert.deepEqual(thumbOf({ ...f, vols: [7] }), { msg: 7, off: VOLUME_CHUNKS * CT, limit: 8192 })
    assert.equal(thumbOf({ ...f, size: size + 10 })!.off, 4096)
    assert.equal(thumbOf({ ...f, th: undefined }), undefined)
    assert.equal(cipherSize(size), VOLUME_CHUNKS * CT)
  })
  test('no picture, too big or failing: the upload does not care', async () => {
    const { drive, tg } = await setup()
    const a = await drive.upload(source(9000, 'a', picture(40_000))), b = await drive.upload({ ...source(9000, 'b'), thumb: async () => { throw new Error('cannot') } }), c = await drive.upload(source(0, 'empty', picture(100)))
    for (const x of [a, b, c]) assert.equal(drive.tree.items.get(x.id)!.f!.th, undefined)
    drive.thumbs.want([a.id, b.id, c.id])
    await sleep(30)
    assert.equal(drive.thumbs.get(a.id), undefined)
    assert.equal(tg.channels.files.length, 2)
  })
  test('unreadable on Telegram and on the disk', async () => {
    const { tg, disk, drive } = await setup()
    const pic = new Uint8Array(Buffer.from(`RIFF${'visible picture '.repeat(300)}`))
    await drive.upload(source(5000, 'x', pic))
    const all = Buffer.concat([...tg.channels.files.map(m => Buffer.from(m.data!)), ...[...disk.values()].map(v => v instanceof Uint8Array ? Buffer.from(v) : Buffer.from(JSON.stringify(v)))])
    assert.ok([...disk.keys()].some(k => k.startsWith('th:')))
    for (const w of ['visible', Buffer.from('visible picture ').toString('base64').slice(2, 18)]) assert.ok(!all.includes(w))
  })
  test('the second look comes from the disk, and the disk forgets deleted files', async () => {
    const { tg, drive } = await setup(), disk = new Map<string, unknown>()
    const pics = [1, 2, 3].map(() => picture(6000)), ids = []
    for (const [i, p] of pics.entries()) ids.push((await drive.upload(source(4000 + i, `p${i}`, p))).id)
    let gets = 0, asked = 0
    const watch = (op: string, w: string) => { if (w === 'before') { if (op === 'get') gets++; if (op === 'locate') asked++ } }
    const b = await Drive.open(tg.device(watch), memoryLocal(disk), { password: PW })
    assert.deepEqual(await shown(b, ids), pics.map(url))
    assert.equal(gets, 3)
    assert.equal(asked, 1)
    b.close()
    const c = await Drive.open(tg.device(watch), memoryLocal(disk), { password: PW })
    assert.deepEqual(await shown(c, ids), pics.map(url))
    assert.equal(gets, 3)
    await c.purge([ids[0]])
    assert.ok(!disk.has(`th:${ids[0]}`) && disk.has(`th:${ids[1]}`))
    await drive.purge([ids[1]]) // on another device
    c.close()
    await Drive.open(tg.device(), memoryLocal(disk), { password: PW })
    await sleep(30)
    assert.deepEqual([...disk.keys()].filter(k => k.startsWith('th:')), [`th:${ids[2]}`])
    await Drive.forgetLocal(memoryLocal(disk))
    assert.ok(![...disk.keys()].some(k => k.startsWith('th:') || k === 'places' || k === 'drive'))
  })
  test('scrolling past: only what is still on the screen is fetched', async () => {
    const { tg, drive } = await setup()
    const ids: string[] = []
    for (let i = 0; i < 40; i++) ids.push((await drive.upload(source(3000 + i, `s${i}`, picture(5000)))).id)
    let gets = 0
    const b = await Drive.open(tg.device(async (op, w) => { if (op === 'get' && w === 'before') { gets++; await sleep(10) } }), memoryLocal(), { password: PW })
    b.thumbs.want(ids.slice(0, 35))
    await sleep(25)
    assert.ok((await shown(b, ids.slice(35))).every(Boolean))
    assert.ok(gets < 25, `${gets} fetched`)
    assert.deepEqual(tg.broken, [])
  })
  test('a damaged picture is not shown, the file is not affected', async () => {
    const { tg, drive } = await setup()
    const s = source(5000, 'x', picture(3000)), { id } = await drive.upload(s)
    tg.channels.files[0].data![8192 + 500] ^= 1
    const b = await join(tg)
    b.thumbs.want([id])
    await sleep(60)
    assert.equal(b.thumbs.get(id), undefined)
    assert.equal(await whole(b, id), sha(s.data))
  })
  test('index lost: pictures come back too', async () => {
    const { tg, drive } = await setup()
    const pic = picture(7000), { id } = await drive.upload(source(300_000, 'x.jpg', pic))
    tg.channels.index = tg.channels.index.filter(m => m.text.startsWith('PD1K:'))
    const d = await join(tg)
    assert.equal(await d.recover(), 1)
    assert.deepEqual(await shown(d, [id]), [url(pic)])
  })
  for (const lost of [false, true]) {
    test(`crash at every request (${lost ? 'answer lost' : 'never sent'}): same file, same picture, one document`, async () => {
      const data = randomBytes(2 * PT * 3 - 9000), pic = picture(20_000) // the picture lies across the border of two parts
      let points = 0
      for (let at = 1; ; at++) {
        const { tg, disk, drive } = await setup()
        drive.close()
        let n = 0, dead = false
        const d1 = await Drive.open(tg.device((op, w) => {
          if (dead) throw new Crash()
          if (['part', 'commit', 'note'].includes(op) && w === (lost ? 'after' : 'before') && ++n === at) { dead = true; throw new Crash() }
        }), memoryLocal(disk), { password: PW })
        const crashed = await d1.upload(source(data.length, 'v', pic, data)).then(() => false, () => true)
        d1.close()
        if (!crashed) break
        points++
        const d2 = await join(tg, disk)
        // The next visit would make a different picture. What was begun must be finished as it was.
        const r = await d2.upload(source(data.length, 'v', picture(11_000), data)), d3 = await join(tg)
        assert.equal(await whole(d3, r.id), sha(data), `crash ${at}`)
        assert.ok((await shown(d3, [r.id]))[0], `crash ${at}: picture`)
        assert.equal(tg.channels.files.length, 1)
        assert.deepEqual(tg.broken, [])
      }
      assert.ok(points >= 6, `${points} points`)
    })
  }
  test('an upload begun by the older version is finished without a picture', async () => {
    let n = 0
    const { tg, disk } = await setup()
    const data = randomBytes(11_000_000)
    const d1 = await Drive.open(tg.device((op, w) => { if (op === 'part' && w === 'before' && ++n > 9) throw new Crash() }), memoryLocal(disk), { password: PW })
    await assert.rejects(d1.upload(source(data.length, 'v', undefined, data)))
    const d2 = await join(tg, disk), r = await d2.upload(source(data.length, 'v', picture(5000), data))
    assert.equal(r.skipped, 9)
    assert.equal(d2.tree.items.get(r.id)!.f!.th, undefined)
    assert.equal(await whole(d2, r.id), sha(data))
    assert.deepEqual(tg.broken, [])
  })
})

describe('reading parts of a file', () => {
  test('any range, as the PDF viewer asks for it', async () => {
    const { tg, drive } = await setup()
    const s = source(3_000_000, 'a.pdf', picture(5000)), r = drive.reader((await drive.upload(s)).id)
    for (const [a, b] of [[0, 1], [0, PT], [PT - 1, PT + 1], [PT, 2 * PT], [100, 2_999_999], [2_999_000, 3_000_000], [0, 3_000_000]]) assert.deepEqual(Buffer.from(await r.range(a, b)), Buffer.from(s.data.subarray(a, b)), `${a} ${b}`)
    r.close()
    await assert.rejects(r.range(0, 10))
    assert.deepEqual(tg.broken, [])
  })
})

describe('where a video was left', () => {
  test('known here at once, on other devices after closing, newest wins', async () => {
    const { tg, disk, drive } = await setup()
    const { id } = await drive.upload(source(5000, 'film.mp4')), b = await join(tg), n = tg.channels.index.length
    for (const t of [20, 40, 60]) await drive.setPlace(id, t, false)
    assert.equal(tg.channels.index.length, n) // nothing sent while it plays
    assert.equal(drive.place(id), 60)
    drive.close()
    const again = await join(tg, disk)
    assert.equal(again.place(id), 60) // survives closing the tab
    await again.setPlace(id, 75, true)
    await b.refresh()
    assert.equal(b.place(id), 75)
    await sleep(3)
    await b.setPlace(id, 200, true)
    await again.refresh()
    assert.equal(again.place(id), 200)
    await again.setPlace(id, 0, true)
    await b.refresh()
    assert.equal(b.place(id), 0)
    assert.equal(b.tree.list(ROOT).length, 1)
  })
})

describe('kinds and subtitles', () => {
  test('kinds', () => {
    for (const [n, m, k] of [['a.JPG', '', 'image'], ['film.mkv', 'application/octet-stream', 'video'], ['x.pdf', 'application/pdf', 'pdf'], ['x', 'audio/mpeg', 'audio'], ['a.heic', 'image/heic', 'picture'], ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word'],
      ['a.doc', 'application/msword', 'plain'], ['a.csv', 'application/vnd.ms-excel', 'sheet'], ['a.html', 'text/html', 'text'], ['a.ts', 'video/mp2t', 'other'], ['Makefile', '', 'text'], ['a.7z', '', 'archive'], ['a.exe', '', 'other'], ['a.weird', 'text/plain', 'text'], ['a', '', 'other']] as const) assert.equal(kindOf(n, m), k, n)
  })
  test('nothing that could run as a page is ever served as such', () => {
    for (const n of ['a.html', 'a.htm', 'a.xhtml', 'a.xml', 'a.js', 'a.pdf', 'a.txt', 'a']) for (const m of ['', 'text/html', 'application/xhtml+xml', 'text/javascript', 'image/svg', 'video/mp4; x=text/html']) assert.equal(servedType(typeOf(n, m)), 'application/octet-stream', `${n} ${m}`)
    assert.equal(servedType(typeOf('a.mov', '')), 'video/mp4')
  })
  test('subtitles: SRT, VTT, Bengali, old encodings, junk', () => {
    const srt = '\ufeff1\r\n00:00:01,500 --> 00:00:03,000\r\n<font color="red">আমার</font> <i>সোনার</i>\r\nবাংলা\r\n\r\n2\r\n01:02:03,004 --> 01:02:04,000\r\n{\\an8}Hi\r\n\r\nbroken\r\n\r\n3\r\n00:00:09,000 --> 00:00:08,000\r\nbackwards\r\n'
    assert.deepEqual(parseSubtitles(new TextEncoder().encode(srt)), [{ from: 1.5, to: 3, text: 'আমার <i>সোনার</i>\nবাংলা' }, { from: 3723.004, to: 3724, text: 'Hi' }])
    assert.deepEqual(parseSubtitles(new TextEncoder().encode('WEBVTT\n\nNOTE x\n\nid\n00:01.000 --> 00:02.000 line:0\n<v Bob>a')), [{ from: 1, to: 2, text: 'a' }])
    assert.equal(parseSubtitles(Buffer.from('1\n00:00:01,000 --> 00:00:02,000\ncaf\xe9', 'latin1'))[0].text, 'café')
    assert.equal(parseSubtitles(new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nআ', 'utf16le')])))[0].text, 'আ')
    assert.deepEqual(parseSubtitles(randomBytes(5000)), [])
  })
  test('which subtitle belongs to which film', () => {
    assert.ok(belongsTo('Film.srt', 'film.mp4') && belongsTo('film.en.srt', 'film.mkv') && belongsTo('film.VTT', 'film.mp4'))
    assert.ok(!belongsTo('film 2.srt', 'film.mp4') && !belongsTo('film.txt', 'film.mp4') && !belongsTo('film.srt.zip', 'film.mp4'))
  })
})
