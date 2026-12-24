// Word documents (.docx) with their layout.
import { renderAsync } from 'docx-preview'
import { h, iconButton } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, isOldOffice, LOCKED, whole } from './doc.ts'

export const word: Preview = async (d, box, ui) => {
  const b = await whole(d)
  if (isOldOffice(b)) throw new CannotShow(LOCKED)
  // Built outside the page. The document's own styles are then attached in a closed-off area, where they cannot touch this site.
  const body = h('div'), styles = h('div')
  try { await renderAsync(b, body, styles, { inWrapper: true, breakPages: true, useBase64URL: true, renderAltChunks: false, renderComments: false, experimental: true, ignoreLastRenderedPageBreak: false }) } catch { throw new CannotShow('This Word file is damaged, or not a real .docx file.') }
  const host = h('div', { class: 'word' }), root = host.attachShadow({ mode: 'open' })
  const sheets = [...styles.querySelectorAll('style'), ...body.querySelectorAll('style')].map((s) => { const c = new CSSStyleSheet(); try { c.replaceSync(s.textContent) } catch { /* odd rule */ } s.remove(); return c })
  const own = new CSSStyleSheet()
  own.replaceSync(':host { color: #000; color-scheme: light } .docx-wrapper { background: none !important; padding: 20px 12px !important } .docx-wrapper > section.docx { box-shadow: 0 2px 12px rgb(0 0 0 / .4) !important; margin-bottom: 18px !important }')
  root.adoptedStyleSheets = [...sheets, own]
  for (const a of body.querySelectorAll('a[href]')) if (/^https?:|^mailto:/i.test(a.getAttribute('href')!)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer nofollow') } else if (!a.getAttribute('href')!.startsWith('#')) a.removeAttribute('href')
  root.append(...body.childNodes)
  // A link inside the document must move the page, not the address of this site.
  root.addEventListener('click', (e) => {
    const a = (e.target as Element).closest?.('a[href^="#"]')
    if (!a) return
    e.preventDefault()
    root.getElementById(decodeURIComponent(a.getAttribute('href')!.slice(1)))?.scrollIntoView({ block: 'start' })
  })
  // The styles come from the file. The frame around it keeps them from drawing over the rest of the window.
  box.append(h('div', { class: 'sealed' }, host))
  const page = root.querySelector('section.docx') as HTMLElement | null, first = Math.min(1, (box.clientWidth - 24) / (page?.offsetWidth || 1))
  let zoom = first
  const set = (z: number) => { zoom = Math.max(0.2, Math.min(5, z)); host.style.zoom = String(zoom) }
  set(first)
  ui.tools(iconButton('Zoom out', 'minus', () => set(zoom / 1.2)), iconButton('Zoom in', 'plus', () => set(zoom * 1.2)))
}
