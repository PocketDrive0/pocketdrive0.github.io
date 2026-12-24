import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import type { Bytes } from '../src/crypto.ts'
import { jpegEnd } from '../src/preview/decode.ts'
import { CannotShow, decodeText, isText } from '../src/preview/doc.ts'
import { readZip } from '../src/preview/unzip.ts'
import type { ZipEntry } from '../src/zip.ts'
import { writeZip } from '../src/zip.ts'

const u = (s: string) => new Uint8Array(new TextEncoder().encode(s)) as Bytes
async function make(files: [string, Bytes][]): Promise<Bytes> {
  const out: Uint8Array[] = []
  await writeZip(files.map(([p, d]): ZipEntry => ({ path: p, size: d.length, at: 1e12, ...(!p.endsWith('/') && { read: async (sink: (b: Bytes) => Promise<void>) => { if (d.length) await sink(d) } }) })), async (b) => { out.push(b.slice()) })
  return new Uint8Array(Buffer.concat(out))
}
describe('reading archives by parts', () => {
  test('names, folders, contents, and only the needed parts are read', async () => {
    const big = new Uint8Array(randomBytes(3_000_000)), z = await make([['a/', u('')], ['a/বাংলা.txt', u('hello')], ['big', big], ['empty', u('')]])
    let read = 0
    const list = await readZip(z.length, async (a, b) => { read += b - a; return z.slice(a, b) })
    assert.deepEqual(list.map(e => [e.name, e.size, e.dir]), [['a/', 0, true], ['a/বাংলা.txt', 5, false], ['big', 3_000_000, false], ['empty', 0, false]])
    assert.equal(decodeText(await list[1].read()), 'hello')
    assert.ok(read < 70_000, `${read}`)
    assert.deepEqual(Buffer.from(await list[2].read()), Buffer.from(big))
    assert.equal((await list[3].read()).length, 0)
  })
  test('more than 65,535 files', async () => {
    const z = await make(Array.from({ length: 66_000 }, (_, i) => [`f${i}`, u('')]))
    const list = await readZip(z.length, async (a, b) => z.slice(a, b))
    assert.equal(list.length, 66_000)
    assert.equal(list[65_999].name, 'f65999')
  })
  test('damaged ones are refused, never half shown', async () => {
    const z = await make([['a.txt', u('hello world')]]), at = z.findIndex((_, i) => z[i] === 104 && z[i + 1] === 101 && z[i + 2] === 108)
    for (const n of [0, 10, 22, 500]) await assert.rejects(async () => readZip(n, async (a, b) => new Uint8Array(b - a)), CannotShow)
    z[at] ^= 1
    const [e] = await readZip(z.length, async (a, b) => z.slice(a, b))
    await assert.rejects(e.read(), CannotShow)
    for (let i = 0; i < 300; i++) { // random damage: an error or the right bytes, never a hang or a crash of another kind
      const bad = z.slice()
      for (let k = 0; k < 3; k++) bad[Math.floor(Math.random() * bad.length)] = Math.floor(Math.random() * 256)
      try { for (const x of await readZip(bad.length, async (a, b) => bad.slice(a, b))) await x.read() } catch (x) { assert.ok(x instanceof CannotShow || x instanceof RangeError, String(x)) }
    }
  })
})
describe('what is text', () => {
  test('encodings', () => {
    assert.equal(decodeText(u('আমার')), 'আমার')
    assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0])), 'A')
    assert.equal(decodeText(new Uint8Array([99, 97, 102, 0xe9])), 'café')
    assert.equal(decodeText(new Uint8Array(Buffer.from('é'.repeat(50) + ' caf\u00e9', 'latin1'))).slice(-4), 'café')
    assert.equal(decodeText(u('অ'.repeat(100)).slice(0, 200)).slice(0, 50), 'অ'.repeat(50)) // cut in the middle of a letter
  })
  test('text or not', () => {
    assert.ok(isText(u('hello\n')) && isText(u('আমার সোনার')) && isText(u('')) && isText(new Uint8Array([0xff, 0xfe, 0x41, 0])))
    assert.ok(!isText(new Uint8Array(randomBytes(4096))) && !isText(new Uint8Array(100)))
  })
})
test('pictures inside camera files: raw data is not taken for a picture', () => {
  const seg = (m: number, n: number) => [0xff, m, n + 2 >> 8, n + 2 & 255, ...Array(n).fill(1)]
  const good = [0xff, 0xd8, ...seg(0xe0, 14), ...seg(0xc0, 9), ...seg(0xda, 6), 1, 2, 0xff, 0, 3, 0xff, 0xd0, 4, 0xff, 0xd9], b = new Uint8Array([...good, 9, 9])
  assert.equal(jpegEnd(b, 0), good.length)
  assert.equal(jpegEnd(new Uint8Array([0xff, 0xd8, ...seg(0xc3, 9), ...seg(0xda, 6), 1, 0xff, 0xd9]), 0), 0)
  assert.equal(jpegEnd(b.slice(0, 20), 0), 0)
})
