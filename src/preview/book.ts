// E-books (.epub), one chapter at a time.
import { b64, text as utf8 } from '../crypto.ts'
import { h, iconButton, num } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow } from './doc.ts'
import { safeHtml } from './safe.ts'
import { readZip } from './unzip.ts'

const BAD = 'This e-book is damaged, or protected by the shop that sold it.'
const xml = (s: string) => new DOMParser().parseFromString(s, 'text/xml')
const path = (href: string, base: string) => { try { return decodeURIComponent(new URL(href, `http://x/${base}`).pathname.slice(1)) } catch { return '' } }
export const book: Preview = async (d, box, ui) => {
  const files = new Map((await readZip(d.size, (a, b) => d.range(a, b))).map(f => [f.name, f]))
  const read = async (n: string) => { const f = files.get(n); if (!f) throw new CannotShow(BAD); return utf8(await f.read()) }
  const opf = xml(await read('META-INF/container.xml')).getElementsByTagName('rootfile')[0]?.getAttribute('full-path') ?? '', pack = xml(await read(opf))
  const items = new Map([...pack.getElementsByTagName('item')].map(i => [i.getAttribute('id'), { file: path(i.getAttribute('href') ?? '', opf), type: i.getAttribute('media-type') ?? '', role: i.getAttribute('properties') ?? '' }]))
  const parts = [...pack.getElementsByTagName('itemref')].flatMap(r => items.get(r.getAttribute('idref'))?.file ?? []).filter(f => files.has(f))
  if (!parts.length || files.has('META-INF/rights.xml')) throw new CannotShow(BAD)

  // the table of contents, new style or old
  const names = new Map<number, string>(), nav = [...items.values()].find(i => /\bnav\b/.test(i.role)), ncx = [...items.values()].find(i => i.type === 'application/x-dtbncx+xml')
  try {
    const src = (nav ?? ncx)!.file, x = xml(await read(src))
    const links = nav ? [...x.querySelectorAll('nav a[href]')].map(a => [a.getAttribute('href')!, a.textContent]) : [...x.getElementsByTagName('navPoint')].map(p => [p.getElementsByTagName('content')[0]?.getAttribute('src') ?? '', p.getElementsByTagName('text')[0]?.textContent ?? ''])
    for (const [href, n] of links) { const i = parts.indexOf(path(href, src)); if (i >= 0 && !names.has(i) && n.trim()) names.set(i, n.trim().slice(0, 70)) }
  } catch { /* a book without a list of chapters */ }

  const page = h('article', { class: 'prose book' }), chooser = h('select', { 'aria-label': 'Chapter', onchange: () => void show(Number(chooser.value)) }, ...parts.map((_, i) => h('option', { value: i }, names.get(i) ?? `Part ${num(i + 1)}`)))
  const back = iconButton('Previous chapter', 'up', () => void show(now - 1)), on = iconButton('Next chapter', 'down', () => void show(now + 1))
  let now = 0
  const show = async (i: number, first = false) => {
    if (i < 0 || i >= parts.length) return
    now = i
    const src = new DOMParser().parseFromString(await read(parts[i]), 'text/html')
    for (const el of src.querySelectorAll('img, image')) {
      const f = files.get(path(el.getAttribute('src') ?? el.getAttribute('xlink:href') ?? el.getAttribute('href') ?? '', parts[i])), type = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', svg: 'svg+xml' }[f?.name.split('.').at(-1)?.toLowerCase() ?? '']
      const url = f && type ? `data:image/${type};base64,${b64(await f.read())}` : ''
      const img = src.createElement('img')
      img.src = url
      img.alt = el.getAttribute('alt') ?? ''
      ;(el.localName === 'image' ? el.closest('svg') ?? el : el).replaceWith(...(url ? [img] : []))
    }
    if (now !== i) return
    page.replaceChildren(safeHtml(src.body.innerHTML))
    chooser.value = String(i)
    back.disabled = i === 0
    on.disabled = i === parts.length - 1
    if (!first) box.scrollTo(0, 0)
    // The cover of many books is an empty page for a browser.
    if (first && !page.textContent.trim() && !page.querySelector('img') && parts.length > 1) await show(1, true)
  }
  box.append(page)
  await show(0, true)
  ui.tools(chooser, back, on)
}
