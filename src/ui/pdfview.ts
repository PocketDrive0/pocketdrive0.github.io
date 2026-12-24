// The PDF viewer: pages, zoom, search, text that can be copied. Only the pages in view are drawn.
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import { EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Bytes } from '../crypto.ts'
import type { Drive } from '../drive.ts'
import { openPdf, pdfPicture } from '../pdf.ts'
import { askPassword } from './docview.ts'
import { h, iconButton, line, num } from './dom.ts'
import { explain } from './login.ts'
import type { Shown, Stage } from './viewer.ts'

export interface PdfSource { size: number, fetched(): number, range(a: number, b: number): Promise<Bytes>, close(): void, /** The first page as a small picture. */ picture?(b: Bytes): void }
export function pdfOf(drive: Drive, id: string, st: Stage): Shown {
  const r = drive.reader(id)
  return pdfView({ size: r.file.size, fetched: () => r.fetched, range: (a, b) => r.range(a, b), close: () => r.close(), ...(!drive.thumbs.has(id) && { picture: b => void drive.thumbs.add(id, b).catch(() => {}) }) }, st)
}
export function pdfView(src: PdfSource, st: Stage): Shown {
  const pages = h('div', { class: 'pdfViewer' }), box = h('div', { class: 'pdf', tabindex: 0 }, pages)
  st.el.replaceChildren(box)
  const bus = new EventBus(), links = new PDFLinkService({ eventBus: bus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' })
  const find = new PDFFindController({ eventBus: bus, linkService: links })
  const viewer = new PDFViewer({ container: box, viewer: pages, eventBus: bus, linkService: links, findController: find,
    annotationMode: 1, // links work; form fields are shown but not editable, the browser would remember what is typed there
    annotationEditorMode: -1, removePageBorders: true, imagesRightClickMinSize: -1 })
  links.setViewer(viewer)
  let closed = false, doc: PDFDocumentProxy | undefined

  const file = openPdf(src.size, (a, b) => src.range(a, b), retry => askPassword(retry, 'This PDF is locked with a password.', 'PDF password'))
  const tell = setInterval(() => { if (src.fetched()) st.say(`Loading ${num(src.fetched() / 1e6, 1)} MB`) }, 500)

  // ---------- the line above ----------
  const place = h('span', { class: 'percent', role: 'status' }), say = () => { if (doc) place.textContent = `Page ${num(viewer.currentPageNumber)} / ${num(doc.numPages)}` }
  const zoom = (by: number) => { viewer.currentScale = Math.max(0.25, Math.min(6, viewer.currentScale * by)) }
  const found = h('small', { role: 'status' })
  const seek = (type: '' | 'again', back = false) => bus.dispatch('find', { source: box, type, query: word.value, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: back, matchDiacritics: false })
  const word = line('Search in PDF', { hint: 'Search in PDF', role: 'searchbox', onInput: () => { found.textContent = ''; seek('') }, onEnter: () => seek('again') })
  const bar = h('div', { class: 'pdf-find', hidden: true }, word.el, found, iconButton('Previous match', 'up', () => seek('again', true)), iconButton('Next match', 'down', () => seek('again')), iconButton('Close search', 'close', () => search(false)))
  const search = (on: boolean) => { bar.hidden = !on; if (on) word.select(); else { word.value = ''; seek(''); found.textContent = ''; box.focus() } }
  st.el.append(bar)
  const counted = (e: { matchesCount: { current: number, total: number }, state?: number }) => { if (word.value) found.textContent = e.matchesCount.total ? `${num(e.matchesCount.current)} / ${num(e.matchesCount.total)}` : e.state === 1 ? 'Not found' : e.state === 3 ? 'Searching...' : '' }
  bus.on('updatefindmatchescount', counted)
  bus.on('updatefindcontrolstate', counted)
  bus.on('pagechanging', say)
  bus.on('pagesinit', () => { viewer.currentScaleValue = 'auto'; say() })
  bus.on('pagerendered', () => { clearInterval(tell); if (!closed) st.say('') })
  // The window changed, for example to full screen. A width chosen by the viewer follows it, one chosen by hand stays.
  const fit = () => { if (viewer.pdfDocument && ['auto', 'page-width', 'page-fit'].includes(viewer.currentScaleValue)) viewer.currentScaleValue = viewer.currentScaleValue; viewer.update() }
  const watch = new ResizeObserver(() => { if (!closed && box.clientWidth) fit() })
  watch.observe(box)

  file.doc.then(async (d) => {
    if (closed) return
    doc = d
    viewer.setDocument(d)
    links.setDocument(d, null)
    box.focus({ preventScroll: true })
    if (!src.picture) return
    await viewer.firstPagePromise
    const b = await pdfPicture(d)
    if (b) src.picture(b)
  }).catch((e) => {
    clearInterval(tell)
    if (closed || doc) return
    if (/password/i.test(String((e as Error)?.message))) st.cannot('This PDF cannot be opened without its password.')
    else if ((e as Error)?.name === 'InvalidPDFException') st.cannot('This file is not a real PDF, or it is damaged.')
    else st.say(`Could not open the PDF: ${explain(e)}`, true)
  })
  return {
    tools: [place, iconButton('Search in PDF', 'search', () => search(!!bar.hidden)), iconButton('Zoom out', 'minus', () => zoom(1 / 1.2)), iconButton('Zoom in', 'plus', () => zoom(1.2)), iconButton('Fit width', 'fit', () => { viewer.currentScaleValue = viewer.currentScaleValue === 'page-width' ? 'page-fit' : 'page-width' })],
    key(e) {
      const typing = (e.target as Element).matches('.line')
      if (e.ctrlKey && e.key.toLowerCase() === 'f') search(true)
      else if (e.key === 'Escape' && !bar.hidden) search(false)
      else if (typing || e.ctrlKey) return false
      else if (e.key === '+' || e.key === '=') zoom(1.2)
      else if (e.key === '-') zoom(1 / 1.2)
      else if (e.key === 'ArrowRight') viewer.nextPage()
      else if (e.key === 'ArrowLeft') viewer.previousPage()
      else if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'Home', 'End'].includes(e.key)) {
        if ((e.target as Element).closest('button') && e.key === ' ') return false
        const page = box.clientHeight * 0.9
        const by = { ArrowDown: 60, ArrowUp: -60, PageDown: page, ' ': e.shiftKey ? -page : page, PageUp: -page }[e.key]
        if (by) box.scrollBy({ top: by }); else box.scrollTo({ top: e.key === 'Home' ? 0 : box.scrollHeight })
      } else return false
      return true
    },
    close() {
      closed = true
      clearInterval(tell)
      watch.disconnect()
      viewer.setDocument(null as never)
      links.setDocument(null as never)
      file.close()
      src.close()
    },
  }
}
