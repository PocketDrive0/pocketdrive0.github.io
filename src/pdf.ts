// PDF files through Mozilla's pdf.js. Loaded only when a PDF is opened or uploaded.
import type { PDFDocumentProxy } from 'pdfjs-dist'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { Bytes } from './crypto.ts'
import { PT } from './crypto.ts'
import { shrink } from './picture.ts'

let worker: pdfjs.PDFWorker | undefined
const files = (dir: string) => new URL(`./pdfjs/${dir}/`, document.baseURI).href

/** `read` delivers a part of the file. Only the parts that a page needs are asked for, so a big PDF opens quickly. */
export function openPdf(size: number, read: (begin: number, end: number) => Promise<Bytes>, onPassword?: (retry: boolean) => Promise<string | undefined>): { doc: Promise<PDFDocumentProxy>, close(): void } {
  worker ??= new pdfjs.PDFWorker({ port: new Worker(new URL('pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url), { type: 'module' }) } as never)
  let failed!: (e: unknown) => void, closed = false
  const trouble = new Promise<never>((_, no) => { failed = no })
  trouble.catch(() => {})
  const range = new pdfjs.PDFDataRangeTransport(size, null)
  range.requestDataRange = (begin: number, end: number) => {
    read(begin, end).then((b) => { if (!closed) range.onDataRange(begin, b) }, failed)
  }
  const task = pdfjs.getDocument({
    range, worker, rangeChunkSize: PT, disableStream: true, disableAutoFetch: size > 8 * PT,
    cMapUrl: files('cmaps'), standardFontDataUrl: files('standard_fonts'), wasmUrl: files('wasm'), iccUrl: files('iccs'),
    enableXfa: false, verbosity: 0,
  })
  task.onPassword = (set: (p: string | Error) => void, reason: number) => {
    if (!onPassword) return failed(new Error('password'))
    void onPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then(p => p === undefined ? failed(new Error('password')) : set(p))
  }
  return { doc: Promise.race([task.promise, trouble]) as Promise<PDFDocumentProxy>, close: () => { closed = true; void task.destroy().catch(() => {}) } }
}

export async function pdfPicture(doc: PDFDocumentProxy) {
  const page = await doc.getPage(1), full = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 640 / Math.max(full.width, full.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  await page.render({ canvas, viewport }).promise
  return shrink(canvas, canvas.width, canvas.height)
}
export async function thumbOfPdf(size: number, read: (begin: number, end: number) => Promise<Bytes>, signal: AbortSignal) {
  const p = openPdf(size, read)
  signal.addEventListener('abort', () => p.close(), { once: true })
  try { return await pdfPicture(await p.doc) } finally { p.close() }
}
