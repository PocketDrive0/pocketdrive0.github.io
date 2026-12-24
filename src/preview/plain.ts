// Older and simpler document formats: .rtf, .odt, .odp, and the text of .doc and .ppt.
import type { Bytes } from '../crypto.ts'
import { b64 } from '../crypto.ts'
import { h } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, isOldOffice, LOCKED, starts, whole } from './doc.ts'
import { readZip } from './unzip.ts'
import { word } from './word.ts'
import { slides } from './slides.ts'

const ONLY_TEXT = 'This is an old format. A browser can show its text, but not its layout and pictures. Download it to see everything.'
const DAMAGED = 'This file is damaged, or it is not what its name says.'

export const plain: Preview = async (d, box, ui) => {
  const b = await whole(d), page = h('article', { class: 'prose' })
  if (starts(b, '{\\rtf')) page.append(...lines(rtfText(b)))
  else if (starts(b, 'PK')) {
    if (/\.(ppt|pps)$/i.test(d.name)) return slides(d, box, ui)
    if (/\.(doc|dot)$/i.test(d.name)) return word(d, box, ui)
    page.append(...await openDocument(b))
  } else if (isOldOffice(b)) {
    const { CFB } = await import('xlsx')
    const files = CFB.read(b, { type: 'array' }), stream = (n: string): Bytes | undefined => { const f = CFB.find(files, `/${n}`); return f?.content ? new Uint8Array(f.content as ArrayLike<number>) : undefined }
    if (stream('EncryptedPackage')) throw new CannotShow(LOCKED)
    const main = stream('WordDocument'), show = stream('PowerPoint Document')
    if (main) page.append(...lines(docText(main, stream)))
    else if (show) for (const [i, s] of pptText(show).entries()) page.append(h('h3', {}, `Slide ${i + 1}`), ...lines(s))
    else throw new CannotShow(DAMAGED)
    box.append(h('p', { class: 'strip' }, ONLY_TEXT))
  } else throw new CannotShow(DAMAGED)
  if (!page.childNodes.length) page.append(h('p', { class: 'soft' }, 'There is no text in this file.'))
  box.append(page)
}
const lines = (s: string) => s.split('\n').map(l => l.trim() ? h('p', {}, l) : '').filter(x => x !== '')

/** [MS-DOC]: the text lies in pieces, some with one byte for a letter and some with two. */
export function docText(main: Bytes, stream: (n: string) => Bytes | undefined): string {
  const v = new DataView(main.buffer, main.byteOffset, main.length)
  if (main.length < 0x1aa || v.getUint16(0, true) !== 0xa5ec) throw new CannotShow(DAMAGED)
  const flags = v.getUint16(0x0a, true)
  if (flags & 0x100) throw new CannotShow(LOCKED)
  const table = stream(flags & 0x200 ? '1Table' : '0Table'), at = v.getUint32(0x1a2, true), end = at + v.getUint32(0x1a6, true), length = v.getUint32(0x4c, true)
  if (!table || end > table.length) throw new CannotShow(DAMAGED)
  const t = new DataView(table.buffer, table.byteOffset, table.length)
  let p = at, out = ''
  while (p < end && table[p] === 1) p += 3 + t.getUint16(p + 1, true)
  if (table[p] !== 2) throw new CannotShow(DAMAGED)
  const n = (t.getUint32(p + 1, true) - 4) / 12, cp = p + 5, pcd = cp + (n + 1) * 4
  for (let i = 0; i < n; i++) {
    const count = Math.min(t.getUint32(cp + i * 4 + 4, true), length) - t.getUint32(cp + i * 4, true)
    if (count <= 0) continue
    const fc = t.getUint32(pcd + i * 8 + 2, true), small = !!(fc & 0x40000000), from = small ? (fc & 0x3fffffff) / 2 : fc
    out += new TextDecoder(small ? 'windows-1252' : 'utf-16le').decode(main.subarray(from, from + count * (small ? 1 : 2)))
  }
  // Fields look like {code|result}: only the result is for the reader.
  let clean = '', code = 0
  for (const c of out) {
    if (c === '\x13') code++
    else if (c === '\x14' || c === '\x15') { if (code) code--; if (c === '\x14') continue } else if (!code) clean += c === '\r' || c === '\x0b' || c === '\x0c' ? '\n' : c === '\x07' ? '\t' : c < ' ' && c !== '\t' ? '' : c
  }
  return clean
}
/** [MS-PPT]: records inside records. The text of a slide lies in the outline, in the slide itself, or partly in both. */
export function pptText(b: Bytes): string[] {
  const v = new DataView(b.buffer, b.byteOffset, b.length), outline: string[] = [], own: string[] = [], anywhere: string[] = []
  const text = (at: number, len: number, wide: boolean) => new TextDecoder(wide ? 'utf-16le' : 'windows-1252').decode(b.subarray(at, at + len)).replace(/[\r\x0b]/g, '\n')
  const walk = (from: number, to: number, list: string[] | undefined, depth: number) => {
    for (let p = from; p + 8 <= to && depth < 12;) {
      const head = v.getUint16(p, true), type = v.getUint16(p + 2, true), len = v.getUint32(p + 4, true), end = Math.min(to, p + 8 + len)
      if (type === 4000 || type === 4008) {
        const s = text(p + 8, end - p - 8, type === 4000)
        if (list) { if (list.length) list[list.length - 1] += `${s}\n` } else if (depth < 2) anywhere.push(s)
      } else if (type === 1011 && list) list.push('')
      else if (type === 1006) { own.push(''); walk(p + 8, end, own, depth + 1) } else if (type === 1016 || type === 1008) { /* master and notes */ } else if ((head & 15) === 15) walk(p + 8, end, type === 4080 ? (head >> 4 ? [] : outline) : list, depth + 1)
      p = end === p ? to : end
    }
  }
  walk(0, b.length, undefined, 0)
  const slides = Array.from({ length: Math.max(outline.length, own.length) }, (_, i) => [...new Set([...(outline[i] ?? '').split('\n'), ...(own[i] ?? '').split('\n')])].join('\n').trim())
  return slides.some(Boolean) ? slides : anywhere.length ? [anywhere.join('\n')] : []
}

const SKIP = new Set('fonttbl colortbl stylesheet info pict object themedata colorschememapping datastore latentstyles listtable listoverridetable rsidtbl generator xmlnstbl filetbl revtbl header footer headerl headerr headerf footerl footerr footerf fldinst'.split(' '))
export function rtfText(b: Bytes): string {
  const s = new TextDecoder('windows-1252').decode(b), page = Number(/\\ansicpg(\d+)/.exec(s.slice(0, 2000))?.[1] ?? 1252)
  let out = '', skip = 0, uc = 1, drop = 0, bytes: number[] = []
  const stack: { skip: number, uc: number }[] = []
  const flush = () => {
    if (!bytes.length) return
    let d: TextDecoder
    try { d = new TextDecoder(`windows-${page}`) } catch { d = new TextDecoder('windows-1252') }
    out += d.decode(new Uint8Array(bytes))
    bytes = []
  }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '{') { flush(); stack.push({ skip, uc }) } else if (c === '}') { flush(); const x = stack.pop(); if (x) ({ skip, uc } = x) } else if (c === '\\') {
      const n = s[i + 1]
      if (n === "'") {
        if (drop) drop--; else if (!skip) bytes.push(parseInt(s.slice(i + 2, i + 4), 16) || 63)
        i += 3
        continue
      }
      flush()
      const m = /^\\([a-z]+)(-?\d+)? ?/i.exec(s.slice(i, i + 40))
      if (!m) { // a sign
        if (n === '*') skip = 1
        else if (!skip) out += n === '~' ? '\u00a0' : n === '\n' || n === '\r' ? '\n' : '\\{}'.includes(n) ? n : ''
        i++
        continue
      }
      i += m[0].length - 1
      const w = m[1], k = m[2] === undefined ? undefined : Number(m[2])
      if (w === 'bin') i += k ?? 0
      else if (SKIP.has(w)) skip = 1
      else if (w === 'uc') uc = k ?? 1
      else if (skip) continue
      else if (w === 'u') { out += String.fromCharCode((k ?? 63) & 0xffff); drop = uc } else if (['par', 'line', 'sect', 'page', 'row'].includes(w)) out += '\n'
      else if (w === 'tab' || w === 'cell') out += '\t'
      else out += { emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d' }[w] ?? ''
    } else if (c !== '\r' && c !== '\n') { if (drop) drop--; else if (!skip) { flush(); out += c } }
  }
  flush()
  return out
}

/** LibreOffice text and slides: headings, paragraphs, lists, tables, pictures. */
async function openDocument(b: Bytes): Promise<Node[]> {
  const files = await readZip(b.length, async (x, y) => b.slice(x, y)), content = files.find(f => f.name === 'content.xml')
  if (!content) throw new CannotShow(DAMAGED)
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(await content.read()), 'text/xml')
  const inside = async (n: Node): Promise<Node[]> => (await Promise.all([...n.childNodes].map(make))).flat()
  async function make(n: Node): Promise<Node[]> {
    if (n.nodeType === 3) return [document.createTextNode(n.textContent!)]
    if (!(n instanceof Element)) return []
    switch (n.nodeName) {
      case 'text:h': return [h(`h${Math.min(6, Number(n.getAttribute('text:outline-level') ?? 2))}` as 'h2', {}, ...await inside(n))]
      case 'text:p': return [h('p', {}, ...await inside(n))]
      case 'text:list': return [h('ul', {}, ...await inside(n))]
      case 'text:list-item': return [h('li', {}, ...await inside(n))]
      case 'text:s': return [document.createTextNode('\u00a0'.repeat(Number(n.getAttribute('text:c') ?? 1)))]
      case 'text:tab': return [document.createTextNode('\t')]
      case 'text:line-break': return [h('br')]
      case 'table:table': return [h('table', {}, ...await inside(n))]
      case 'table:table-row': return [h('tr', {}, ...await inside(n))]
      case 'table:table-cell': return [h('td', {}, ...await inside(n))]
      case 'draw:page': return [h('hr'), ...await inside(n)]
      case 'draw:image': {
        const name = n.getAttribute('xlink:href') ?? '', f = files.find(x => x.name === name), type = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp' }[name.split('.').at(-1)!.toLowerCase()]
        return f && type ? [h('img', { alt: '', src: `data:image/${type};base64,${b64(await f.read())}` })] : []
      }
      case 'text:sequence-decls': case 'office:annotation': case 'presentation:notes': case 'text:tracked-changes': case 'svg:title': case 'svg:desc': return []
      default: return inside(n)
    }
  }
  const body = xml.getElementsByTagName('office:body')[0]
  return body ? inside(body) : []
}
