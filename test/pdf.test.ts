// The change to pdf.js (pdf-patch.ts): the right page every time, and far fewer pieces of the file.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { flatPages } from '../pdf-patch.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdpdf-')), PIECE = 4096
const lib = path.resolve('node_modules/pdfjs-dist/legacy/build')
fs.writeFileSync(path.join(dir, 'worker.mjs'), flatPages(fs.readFileSync(`${lib}/pdf.worker.mjs`, 'utf8')))
const pdfjs = await import(pathToFileURL(`${lib}/pdf.mjs`).href)
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(dir, 'worker.mjs')).href
after(() => fs.rmSync(dir, { recursive: true }))

type Node = number | Node[] // a page, or a branch with more of them
/** A PDF with this page tree. Every page is followed by filling, like the picture of a scanned page. */
function make(tree: Node[]): Uint8Array {
  const objects: string[] = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], add = (s: string) => objects.push(s)
  const count = (n: Node): number => typeof n === 'number' ? 1 : n.reduce<number>((k, x) => k + count(x), 0)
  const put = (n: Node, parent: number): number => {
    if (typeof n === 'number') {
      const text = `BT /F 20 Tf 50 100 Td (Page ${n}) Tj ET`, body = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
      const page = add(`<< /Type /Page /Parent ${parent} 0 R /MediaBox [0 0 300 200] /Contents ${body} 0 R /Resources << /Font << /F 3 0 R >> >> >>`)
      add(`<< /Length 9000 >>\nstream\n${'x'.repeat(9000)}\nendstream`)
      return page
    }
    const me = add('')
    objects[me - 1] = `<< /Type /Pages /Parent ${parent} 0 R /Count ${count(n)} /Kids [${n.map(k => `${put(k, me)} 0 R`).join(' ')}] >>`
    return me
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[1] = `<< /Type /Pages /Count ${count(tree)} /Kids [${tree.map(k => `${put(k, 2)} 0 R`).join(' ')}] >>`
  let out = '%PDF-1.7\n'
  const at = objects.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p }), x = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(p => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}
async function open(b: Uint8Array) {
  const seen = new Set<number>(), range = new pdfjs.PDFDataRangeTransport(b.length, null)
  range.requestDataRange = (a: number, e: number) => { for (let i = Math.floor(a / PIECE); i * PIECE < e; i++) seen.add(i); setTimeout(() => range.onDataRange(a, b.slice(a, e))) }
  const doc = await pdfjs.getDocument({ range, rangeChunkSize: PIECE, disableStream: true, disableAutoFetch: true, verbosity: 0 }).promise
  return { doc, seen }
}
const word = async (doc: any, n: number) => (await (await doc.getPage(n)).getTextContent()).items.map((i: any) => i.str).join('')
const range = (a: number, n: number) => Array.from({ length: n }, (_, i) => a + i)

test('every page is the right one, whatever the shape of the tree, in any order', async () => {
  const shapes: Record<string, Node[]> = {
    flat: range(1, 40), one: [1], nested: [[1, 2, 3], [4, 5], 6, [[7, 8], [9]]], single: [[1], [2], [3]], deep: [[[[1, 2]]], 3],
    'as many branches as pages': [[1, 2], [3], []], // the shortcut must not fall for this
  }
  for (const [name, tree] of Object.entries(shapes)) {
    const n = tree.flat(9).length, first = await open(make(tree))
    assert.equal(first.doc.numPages, n)
    for (const k of range(1, n).reverse()) assert.equal(await word(first.doc, k), `Page ${k}`, `${name}, page ${k}`)
    const other = await open(make(tree)) // where a link inside the PDF leads, asked before the pages are known
    for (const k of [n, 1, Math.ceil(n / 2)]) { const { ref } = await first.doc.getPage(k); assert.equal(await other.doc.getPageIndex(ref), k - 1, `${name}, link to ${k}`) }
  }
})
test('a flat list of 400 pages: opening and jumping read only a few pieces', async () => {
  const b = make(range(1, 400)), { doc, seen } = await open(b)
  const opened = seen.size
  assert.equal(await word(doc, 300), 'Page 300')
  assert.ok(opened < 40 && seen.size < opened + 6, `${opened} pieces to open, ${seen.size} after page 300, of ${Math.ceil(b.length / PIECE)}`)
})
