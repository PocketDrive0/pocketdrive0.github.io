// Documents, text, archives and everything else that is not a picture, a film or a PDF.
import type { Drive } from '../drive.ts'
import { kindOf } from '../kind.ts'
import type { Kind } from '../kind.ts'
import type { Doc, Preview, Ui } from '../preview/doc.ts'
import { CannotShow, isText, whole } from '../preview/doc.ts'
import type { Kid } from './dom.ts'
import { button, dialog, h, icon, num, size } from './dom.ts'
import { iconFor } from './browse.ts'
import { explain } from './login.ts'
import type { Shown, Stage } from './viewer.ts'

const BIGGEST = 200_000_000
const PREVIEWS: Partial<Record<Kind, () => Promise<Preview>>> = {
  word: () => import('../preview/word.ts').then(m => m.word), sheet: () => import('../preview/sheet.ts').then(m => m.sheet), slides: () => import('../preview/slides.ts').then(m => m.slides),
  plain: () => import('../preview/plain.ts').then(m => m.plain), book: () => import('../preview/book.ts').then(m => m.book), archive: () => import('../preview/archive.ts').then(m => m.archive),
  markdown: () => import('../preview/rich.ts').then(m => m.markdown), notebook: () => import('../preview/rich.ts').then(m => m.notebook), text: () => import('../preview/text.ts').then(m => m.text), font: () => import('../preview/font.ts').then(m => m.font),
}
/** These read only the parts they need, so their size does not matter. */
const BY_PARTS: Kind[] = ['text', 'archive', 'book']

export function askPassword(retry: boolean, what: string, label: string): Promise<string | undefined> {
  return new Promise((ok) => {
    let out: string | undefined
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': label })
    const form = h('form', { onsubmit: (e: Event) => { e.preventDefault(); out = input.value; d.close() } }, h('p', {}, retry ? 'Wrong password, try again.' : what), input)
    const d = dialog(label, [form], [button('Cancel', null, () => d.close()), button('Open', null, () => form.requestSubmit(), 'go')], 'small')
    d.addEventListener('close', () => ok(out))
    input.focus()
  })
}

export function docView(drive: Drive, id: string, st: Stage, save: (d: Doc) => void): Shown {
  const item = drive.tree.items.get(id)!, reader = drive.reader(id), size_ = item.f!.size
  const tools = h('div', { class: 'own' }), layers: { box: HTMLElement, tools: Kid[], close?: () => void }[] = []
  let closed = false, busy = true
  const tell = setInterval(() => { if (busy && reader.fetched) st.say(size_ > 400_000 ? `Loading ${num(Math.min(99, reader.fetched / size_ * 100))}%` : 'Loading...') }, 300)
  const top = () => { tools.replaceChildren(...(layers.at(-1)?.tools ?? []).filter((t): t is Node | string => !!t)) }

  /** One file. Opening a file inside an archive puts another layer over the list. */
  async function show(d: Doc) {
    const box = h('div', { class: 'doc', tabindex: -1 }), layer: (typeof layers)[number] = { box, tools: [] }, inner = layers.length > 0
    if (inner) box.append(h('p', { class: 'strip way' }, button('Back to the archive', 'chevron', back), h('strong', {}, d.name), button('Download', 'download', () => save(d))))
    layers.at(-1)?.box.classList.add('under')
    layers.push(layer)
    st.el.append(box)
    st.say('Loading...')
    busy = true
    const ui: Ui = { tools: (...l) => { layer.tools = l; if (layers.at(-1) === layer) top() }, open: x => void show(x), save, password: (retry, what) => askPassword(retry, what, 'Password') }
    try {
      let kind = kindOf(d.name, d.type)
      if (kind === 'other' && isText(await d.range(0, Math.min(d.size, 4096)))) kind = 'text'
      if (!d.size && kind !== 'text') throw new CannotShow('This file is empty.')
      if (d.size > BIGGEST && !BY_PARTS.includes(kind) && kind !== 'pdf' && kind !== 'other') throw new CannotShow(`This file is too big to be shown here (${size(d.size)}).`)
      const make = PREVIEWS[kind]
      if (make) {
        const run = await make()
        if (closed) return
        layer.close = await run(d, box, ui) ?? undefined
      } else if (inner && kind !== 'other') layer.close = await media(kind, d, box) // the drive's own pictures, films and PDF files have better viewers
      else { box.append(card(d)) }
      if (closed) return layer.close?.()
      st.say('')
      if (layers.at(-1) === layer) { top(); box.focus({ preventScroll: true }) }
    } catch (e) {
      if (closed) return
      st.say('')
      box.append(card(d, e instanceof CannotShow ? e.message : `This file could not be shown: ${explain(e)}`))
    } finally { busy = false }
  }
  function back() {
    const l = layers.pop()
    l?.close?.()
    l?.box.remove()
    layers.at(-1)?.box.classList.remove('under')
    top()
  }
  const card = (d: Doc, why = 'This kind of file cannot be shown in a browser.') => { const k = iconFor(d.name, kindOf(d.name, d.type)); return h('div', { class: `card k-${k}` }, icon(k), h('strong', {}, d.name), h('small', {}, size(d.size)), h('p', {}, why), button('Download', 'download', () => save(d), 'go')) }

  async function media(kind: Kind, d: Doc, box: HTMLElement): Promise<() => void> {
    if (kind === 'pdf') {
      const { pdfView } = await import('./pdfview.ts'), place = h('div', { class: 'content' })
      box.classList.add('fixed')
      box.append(h('div', { class: 'rest' }, place))
      const v = pdfView({ size: d.size, fetched: () => 0, range: (a, b) => d.range(a, b), close: () => {} }, { ...st, el: place })
      layers.at(-1)!.tools = v.tools ?? []
      return () => v.close()
    }
    const b = await whole(d), blob = kind === 'picture' ? await (await import('../preview/decode.ts')).decodePicture(d.name, b) : new Blob([b], { type: kind === 'image' && /\.svg$/i.test(d.name) ? 'image/svg+xml' : '' }), url = URL.createObjectURL(blob)
    const el = kind === 'video' || kind === 'audio' ? h(kind, { controls: true, autoplay: true, src: url }) : h('img', { alt: d.name, src: url })
    el.addEventListener('error', () => box.append(h('p', { class: 'strip bad' }, 'This browser cannot show this file. Download it instead.')))
    box.append(h('div', { class: 'inner' }, el))
    return () => { if (el instanceof HTMLMediaElement) el.pause(); URL.revokeObjectURL(url) }
  }

  st.el.replaceChildren()
  void show({ name: item.n, type: item.f!.mime, size: size_, range: (a, b) => reader.range(a, b) })
  return {
    tools: [tools],
    key(e) {
      const box = layers.at(-1)?.box, el = (box?.querySelector('.grid, pre.code') ?? box) as HTMLElement | undefined
      if (e.ctrlKey || !el || (e.target as Element).matches('select, input')) return false
      if (e.key === 'Escape' && layers.length > 1) { back(); return true }
      const page = el.clientHeight * 0.9, by = { ArrowDown: 60, ArrowUp: -60, PageDown: page, ' ': e.shiftKey ? -page : page, PageUp: -page }[e.key]
      if (e.key === ' ' && (e.target as Element).closest('button')) return false
      const target = el.scrollHeight > el.clientHeight + 1 ? el : box!
      if (by) target.scrollBy({ top: by })
      else if (e.key === 'Home') target.scrollTo({ top: 0 })
      else if (e.key === 'End') target.scrollTo({ top: target.scrollHeight })
      else return false
      return true
    },
    close() {
      closed = true
      clearInterval(tell)
      for (const l of layers.splice(0)) l.close?.()
      reader.close()
    },
  }
}
