// The file list: folders, search, recent, trash. Only the visible rows exist in the page, so 20,000 files are fine.
import { newId } from '../crypto.ts'
import type { Drive } from '../drive.ts'
import { freeName, namesIn } from '../queue.ts'
import type { Kind } from '../kind.ts'
import { kindOf } from '../kind.ts'
import type { Item } from '../tree.ts'
import { ROOT } from '../tree.ts'
import type { IconName, MenuItem } from './dom.ts'
import { ask, button, confirmBox, date, dialog, h, icon, iconButton, many, menu, size, toast } from './dom.ts'
import { explain } from './login.ts'

export type View = { k: 'dir', id: string } | { k: 'recent' } | { k: 'bin' } | { k: 'find', q: string }
export interface Actions { download(ids: string[]): void, show(id: string, among: string[]): void, tiles(on: boolean): void, pickFiles(): void, pickFolder(): void }
type SortBy = 'n' | 'at' | 'size'

const words = new Intl.Collator(['bn', 'en'], { numeric: true, sensitivity: 'base' })
const ICON: Record<Kind, IconName> = { image: 'image', picture: 'image', video: 'video', audio: 'audio', pdf: 'doc', word: 'doc', sheet: 'sheet', slides: 'slides', plain: 'doc', book: 'book', markdown: 'doc', notebook: 'code', text: 'code', archive: 'archive', font: 'font', other: 'file' }
export const iconFor = (name: string, kind: Kind): IconName => kind === 'text' && /\.(txt|text|log|srt|vtt)$/i.test(name) ? 'doc' : ICON[kind]
export const iconOf = (x: Item): IconName => x.f ? iconFor(x.n, kindOf(x.n, x.f.mime)) : 'folder'
const checkName = (s: string) => !s ? 'Enter a name' : /[\\/\u0000-\u001f]/.test(s) ? 'A name cannot contain / or \\' : undefined
const TILE = 172 // the least width of a tile, in dots
const some = (n: number) => many(n, 'item')

export class Browse {
  el: HTMLElement
  view: View = { k: 'dir', id: ROOT }
  sel = new Set<string>()
  onView: () => void = () => {}
  private drive: Drive
  private act: Actions
  private ids: string[] = []
  private by: SortBy = 'n'
  private down = false
  private tiles = false
  private at?: string // the row the keyboard is on
  private anchor?: string
  private head = h('div', { class: 'head' })
  private cols = h('div', { class: 'cols' })
  private space = h('div', { class: 'space' })
  private list = h('div', { class: 'list', role: 'grid', 'aria-multiselectable': 'true' }, this.space)
  private drawn = new Map<string, { el: HTMLElement, look: string }>()
  private empty = h('div', { class: 'empty', hidden: true })

  constructor(drive: Drive, act: Actions) {
    this.drive = drive
    this.act = act
    this.el = h('main', { id: 'files' }, this.head, this.cols, this.empty, this.list)
    let frame = 0
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; this.rows() }) }
    this.list.addEventListener('scroll', later, { passive: true })
    new ResizeObserver(later).observe(this.list)
    this.list.addEventListener('click', e => this.click(e))
    this.list.addEventListener('dblclick', (e) => { const id = this.rowId(e); if (id && !(e.target as Element).closest('button')) this.open(id) })
    this.list.addEventListener('contextmenu', (e) => {
      const id = this.rowId(e)
      e.preventDefault()
      if (id && !this.sel.has(id)) this.pick([id], id)
      menu(id ? this.itemMenu() : this.placeMenu(), e.clientX, e.clientY)
    })
    this.list.addEventListener('keydown', e => this.key(e))
  }

  // ---------- what is shown ----------
  get dir(): string | undefined { return this.view.k === 'dir' ? this.view.id : undefined }
  go(v: View) {
    const t = this.drive.tree
    if (v.k === 'dir' && (!t.isDir(v.id) || t.inBin(v.id))) v = { k: 'dir', id: ROOT }
    const same = JSON.stringify(v) === JSON.stringify(this.view)
    this.view = v
    if (!same) { this.sel.clear(); this.at = this.anchor = undefined; this.list.scrollTop = 0 }
    this.refresh()
    this.onView()
  }
  /** Something changed here or on another device. */
  refresh() {
    const t = this.drive.tree, v = this.view
    if (v.k === 'dir' && v.id !== ROOT && (!t.items.has(v.id) || t.inBin(v.id))) return this.go({ k: 'dir', id: ROOT })
    const item = (id: string) => t.items.get(id)!
    let ids: string[]
    if (v.k === 'dir') ids = t.list(v.id)
    else if (v.k === 'bin') ids = t.bin()
    else if (v.k === 'recent') ids = [...t.items].filter(([id, x]) => x.f && !t.inBin(id)).sort(([, a], [, b]) => b.at - a.at).slice(0, 200).map(([id]) => id)
    else {
      const q = v.q.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean)
      ids = q.length ? [...t.items].filter(([id, x]) => { const n = x.n.normalize('NFC').toLowerCase(); return q.every(w => n.includes(w)) && !t.inBin(id) }).map(([id]) => id) : []
    }
    if (v.k !== 'recent') {
      const sign = this.down ? -1 : 1
      const value = (x: Item) => this.by === 'at' ? x.at : x.f?.size ?? -1
      ids.sort((a, b) => {
        const x = item(a), y = item(b)
        if (!x.f !== !y.f) return x.f ? 1 : -1 // folders first
        return (this.by === 'n' ? 0 : sign * (value(x) - value(y))) || (this.by === 'n' ? sign : 1) * words.compare(x.n, y.n) || (a < b ? -1 : 1)
      })
    }
    const was = this.at ? this.ids.indexOf(this.at) : -1
    this.ids = ids
    const here = new Set(ids)
    for (const id of this.sel) if (!here.has(id)) this.sel.delete(id)
    // When the row under the keyboard disappears, continue at its neighbour.
    if (this.at && !here.has(this.at)) this.at = this.anchor = ids[Math.min(was, ids.length - 1)]
    this.draw()
  }
  private draw() {
    this.drawHead()
    const v = this.view, arrow = (b: SortBy) => this.by === b ? (this.down ? ' ▾' : ' ▴') : ''
    const col = (b: SortBy, label: string, cls: string) => h('button', { type: 'button', class: cls, disabled: v.k === 'recent', 'aria-label': `Sort by ${label.toLowerCase()}`, onclick: () => { if (this.by === b) this.down = !this.down; else { this.by = b; this.down = b !== 'n' } this.refresh() } }, label + (v.k === 'recent' ? '' : arrow(b)))
    this.cols.replaceChildren(h('span'), col('n', 'Name', 'c-name'), col('at', 'Added', 'c-date'), col('size', 'Size', 'c-size'), h('span'))
    this.cols.hidden = this.list.hidden = !this.ids.length
    this.empty.hidden = !!this.ids.length
    if (!this.ids.length) this.empty.replaceChildren(...{
      dir: () => [h('p', { class: 'big' }, 'Nothing here yet'), h('p', {}, 'Drag files or folders from your PC here, or choose them.'), h('div', { class: 'btns' }, button('Choose files', 'upload', () => this.act.pickFiles(), 'go'), button('New folder', 'newFolder', () => void this.newFolder()))],
      recent: () => [h('p', { class: 'big' }, 'Nothing was added recently')],
      bin: () => [h('p', { class: 'big' }, 'Trash is empty')],
      find: () => [h('p', { class: 'big' }, 'Nothing found'), h('p', {}, 'Try another word or a shorter part of the name.')],
    }[v.k]())
    this.list.setAttribute('aria-rowcount', String(this.ids.length))
    this.rows()
  }
  setTiles(on: boolean) {
    const top = this.ids[this.firstSeen()]
    this.tiles = on
    this.list.classList.toggle('tiles', on)
    this.draw()
    if (top) { this.list.scrollTop = this.spot(this.ids.indexOf(top)).y; this.rows() }
  }
  private drawHead() {
    const v = this.view, t = this.drive.tree, n = this.sel.size
    if (n) {
      const bin = v.k === 'bin'
      this.head.replaceChildren(iconButton('Clear selection', 'close', () => this.pick([])), h('strong', { class: 'count', role: 'status' }, `${some(n)} selected`),
        h('div', { class: 'tools' }, ...(bin
          ? [button('Restore', 'restore', () => void this.restore()), button('Delete forever', 'trash', () => void this.purge(), 'danger')]
          : [button('Download', 'download', () => this.act.download([...this.sel])), button('Move', 'move', () => this.moveTo()), n === 1 ? button('Rename', 'edit', () => void this.rename()) : '', button('Trash', 'trash', () => void this.trash())])))
      return
    }
    const how = iconButton(this.tiles ? 'Show as list' : 'Show as pictures', this.tiles ? 'rows' : 'tiles', () => { this.setTiles(!this.tiles); this.act.tiles(this.tiles) })
    const crumb = (id: string, name: string, last: boolean) => h('li', {}, last ? h('h1', {}, name) : h('button', { type: 'button', 'data-drop': id, onclick: () => this.go({ k: 'dir', id }) }, name))
    if (v.k === 'dir') {
      const path: string[] = []
      for (let id = v.id; id !== ROOT; id = t.items.get(id)!.p) path.unshift(id)
      this.head.replaceChildren(h('nav', { 'aria-label': 'Folder path' }, h('ol', { class: 'crumbs' }, crumb(ROOT, 'My Drive', !path.length), ...path.map((id, i) => crumb(id, t.items.get(id)!.n, i === path.length - 1)))), h('div', { class: 'tools' }, how))
    } else if (v.k === 'bin') {
      this.head.replaceChildren(h('h1', {}, 'Trash'), h('div', { class: 'tools' }, this.ids.length ? button('Empty Trash', 'trash', () => void this.purge([...this.ids]), 'danger') : '', how))
    } else this.head.replaceChildren(h('h1', {}, v.k === 'recent' ? 'Recent' : `${some(this.ids.length)} found for "${v.q}"`), h('div', { class: 'tools' }, how))
  }
  /** Columns, and the size of a row or tile. */
  private get shape(): { cols: number, w: number, h: number } {
    if (!this.tiles) return { cols: 1, w: 0, h: matchMedia('(max-width: 720px)').matches ? 60 : 48 }
    const W = this.space.clientWidth || this.list.clientWidth, cols = Math.max(2, Math.floor(W / TILE)), w = Math.floor(W / cols)
    return { cols, w, h: Math.round(w * 0.72) + 62 }
  }
  private spot(i: number) { const { cols, w, h } = this.shape; return { x: i % cols * w, y: Math.floor(i / cols) * h } }
  private firstSeen() { const { cols, h } = this.shape; return Math.floor((this.list.scrollTop + h / 2) / h) * cols }
  private rows() {
    if (this.list.hidden) return
    const { cols, w, h: H } = this.shape, more = cols > 1 ? 2 : 8
    const top = Math.max(0, Math.floor(this.list.scrollTop / H) - more) * cols, end = Math.min(this.ids.length, (Math.ceil((this.list.scrollTop + this.list.clientHeight) / H) + more) * cols)
    this.space.style.height = `${Math.ceil(this.ids.length / cols) * H}px`
    const focus = this.space.contains(document.activeElement)
    // Rows stay the same elements while they are visible. Replacing them would break double clicks and dragging.
    const keep = new Map<string, { el: HTMLElement, look: string }>()
    this.ids.slice(top, end).forEach((id, k) => {
      const look = this.look(id), old = this.drawn.get(id), r = old?.look === look ? old : { el: this.row(id), look }
      keep.set(id, r)
      this.place(r.el, id, top + k, k % cols * w, Math.floor((top + k) / cols) * H, w, H)
    })
    for (const [id, r] of this.drawn) if (keep.get(id)?.el !== r.el) r.el.remove()
    this.drawn = keep
    let next = this.space.firstElementChild
    for (const { el } of keep.values()) if (el === next) next = next.nextElementSibling; else this.space.insertBefore(el, next)
    if (focus && this.at) (this.space.querySelector(`[data-id="${this.at}"]`) as HTMLElement | null)?.focus({ preventScroll: true })
    // Pictures only for what stays on the screen for a moment.
    clearTimeout(this.still)
    this.still = setTimeout(() => this.drive.thumbs.want([...this.drawn.keys()].filter(id => this.drive.tree.items.get(id)?.f)), 120)
  }
  private still?: ReturnType<typeof setTimeout>
  /** A small picture arrived. */
  picture(id: string, url: string) { this.drawn.get(id)?.el.querySelector('.pic')!.replaceChildren(h('img', { src: url, alt: '', draggable: 'false' })) }
  private where(x: Item) { return this.view.k === 'dir' ? '' : x.p === ROOT ? 'My Drive' : this.drive.tree.items.get(x.p)?.n ?? '' }
  /** Everything a row shows that is not updated in `place`. */
  private look(id: string) {
    const x = this.drive.tree.items.get(id)!
    return [this.view.k, this.tiles, x.n, x.at, x.x, x.f?.size, this.where(x), new Date().getDate()].join('|')
  }
  private place(r: HTMLElement, id: string, i: number, x: number, y: number, w: number, H: number) {
    const on = String(this.sel.has(id))
    r.setAttribute('aria-rowindex', String(i + 1))
    r.setAttribute('aria-selected', on)
    r.firstElementChild!.setAttribute('aria-checked', on)
    r.tabIndex = this.at === id || (!this.at && i === 0) ? 0 : -1
    r.style.transform = `translate(${x}px, ${y}px)`
    r.style.width = w ? `${w}px` : ''
    r.style.height = w ? `${H}px` : ''
  }
  private row(id: string) {
    const x = this.drive.tree.items.get(id)!, kind = iconOf(x), where = this.where(x), url = this.drive.thumbs.get(id)
    const info = x.f ? size(x.f.size) : ''
    const r = h('div', { class: 'row', role: 'row', 'data-id': id, draggable: this.view.k === 'bin' ? 'false' : 'true', ...(!x.f && this.view.k !== 'bin' && { 'data-drop': id }) },
      h('button', { type: 'button', class: 'tickbox', tabindex: -1, role: 'checkbox', 'aria-label': `Select ${x.n}` }, icon('check')),
      h('span', { class: `c-name k-${kind}`, role: 'gridcell' }, h('span', { class: 'pic' }, url ? h('img', { src: url, alt: '', draggable: 'false' }) : icon(kind)), h('span', { class: 'n', title: x.n }, x.n), where ? h('small', { class: 'where' }, where) : null, h('small', { class: 'under' }, [info, date(x.at)].filter(Boolean).join(', '))),
      h('span', { class: 'c-date', role: 'gridcell' }, date(this.view.k === 'bin' ? x.x! : x.at)), h('span', { class: 'c-size', role: 'gridcell' }, info),
      iconButton('More', 'more', () => {}, 'dots'))
    r.lastElementChild!.setAttribute('tabindex', '-1')
    return r
  }

  // ---------- choosing ----------
  private rowId(e: Event) { return ((e.target as Element).closest('.row') as HTMLElement | null)?.dataset.id }
  pick(ids: Iterable<string>, at?: string) {
    this.sel = new Set(ids)
    if (at) this.at = this.anchor = at
    this.drawHead()
    this.rows()
  }
  private range(to: string) {
    const a = this.ids.indexOf(this.anchor ?? to), b = this.ids.indexOf(to)
    return this.ids.slice(Math.min(a, b), Math.max(a, b) + 1)
  }
  private click(e: MouseEvent) {
    const id = this.rowId(e), el = e.target as Element
    if (!id) return this.pick([])
    if (el.closest('.dots')) {
      if (!this.sel.has(id)) this.pick([id], id)
      const r = el.closest('.dots')!.getBoundingClientRect()
      return menu(this.itemMenu(), r.right, r.bottom)
    }
    const flip = () => { const s = new Set(this.sel); if (!s.delete(id)) s.add(id); this.pick(s, id) }
    if (el.closest('.tickbox')) flip()
    else if (e.shiftKey) { this.at = id; this.pick(this.range(id)) } else if (e.ctrlKey || e.metaKey) flip()
    else if (matchMedia('(pointer: coarse)').matches) { if (this.sel.size) flip(); else this.open(id) } // a finger taps to open
    else this.pick([id], id)
    ;(this.space.querySelector(`[data-id="${id}"]`) as HTMLElement | null)?.focus({ preventScroll: true })
  }
  private key(e: KeyboardEvent) {
    const i = this.at ? this.ids.indexOf(this.at) : -1, page = Math.max(1, Math.floor(this.list.clientHeight / this.shape.h) - 1), n = this.shape.cols
    const to = { ArrowDown: i < 0 ? 0 : i + n, ArrowUp: i - n, PageDown: i + page * n, PageUp: i - page * n, Home: 0, End: this.ids.length - 1, ...(n > 1 && { ArrowRight: i + 1, ArrowLeft: i - 1 }) }[e.key]
    if (to !== undefined) {
      // In the first and last line of the tiles, up and down stay in their column.
      const id = this.ids[n > 1 && (to < 0 || (to >= this.ids.length && Math.floor(i / n) === Math.floor((this.ids.length - 1) / n))) && /Up|Down/.test(e.key) ? i : Math.max(0, Math.min(this.ids.length - 1, to))]
      this.anchor ??= id
      this.at = id
      this.reveal(id, true)
      if (e.shiftKey) this.pick(this.range(id))
      else this.pick([id], id)
      ;(this.space.querySelector(`[data-id="${id}"]`) as HTMLElement | null)?.focus({ preventScroll: true })
    } else if (e.key === 'Enter' && this.at) this.open(this.at)
    else if (e.key === ' ' && this.at) { const s = new Set(this.sel); if (!s.delete(this.at)) s.add(this.at); this.pick(s, this.at) } else if (e.key === 'Escape') this.pick([])
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) this.pick(this.ids)
    else if (e.key === 'Delete' && this.sel.size) void (this.view.k === 'bin' ? this.purge() : this.trash())
    else if (e.key === 'F2' && this.sel.size === 1 && this.view.k !== 'bin') void this.rename()
    else if (e.key === 'Backspace' && this.view.k === 'dir' && this.view.id !== ROOT) this.go({ k: 'dir', id: this.drive.tree.items.get(this.view.id)!.p })
    else return
    e.preventDefault()
  }
  /** `near`: scroll as little as possible, for the arrow keys. */
  reveal(id: string, near = false) {
    const { y } = this.spot(this.ids.indexOf(id)), H = this.shape.h, l = this.list
    if (near) {
      if (y < l.scrollTop) l.scrollTop = y
      else if (y + H > l.scrollTop + l.clientHeight) l.scrollTop = y + H - l.clientHeight
    } else if (y < l.scrollTop || y + Math.max(H, 192) > l.scrollTop + l.clientHeight) l.scrollTop = y - l.clientHeight / 3 // not under the transfer panel
    this.rows()
  }

  // ---------- doing ----------
  private async run(job: () => Promise<unknown>, said?: string, undo?: () => Promise<unknown>) {
    try {
      await job()
      if (said) toast(said, undo && { label: 'Undo', run: () => void this.run(undo, 'Put back where it was') })
    } catch (e) { toast(`Failed: ${explain(e)}`) }
  }
  open(id: string) {
    const x = this.drive.tree.items.get(id)!
    if (this.view.k === 'bin') return toast('Restore this file from Trash to open it')
    if (!x.f) return this.go({ k: 'dir', id })
    this.act.show(id, [...this.ids])
  }
  /** The viewer went to another file: be there when it closes. */
  follow(id: string) {
    if (!this.ids.includes(id)) return
    this.at = this.anchor = id
    if (!matchMedia('(pointer: coarse)').matches) this.pick([id], id) // with a finger, a selection would turn the next tap into "select"
    this.reveal(id, true)
  }
  focus() { if (this.at) (this.space.querySelector(`[data-id="${this.at}"]`) as HTMLElement | null)?.focus({ preventScroll: true }) }
  private itemMenu(): MenuItem[] {
    const ids = [...this.sel], one = ids.length === 1 ? this.drive.tree.items.get(ids[0]) : undefined, kind = one?.f && kindOf(one.n, one.f.mime)
    if (this.view.k === 'bin') return [{ label: 'Restore', icon: 'restore', run: () => void this.restore() }, { label: 'Delete forever', icon: 'trash', danger: true, run: () => void this.purge() }]
    return [
      ...(one ? [{ label: kind === 'video' || kind === 'audio' ? 'Play' : 'Open', icon: !one.f ? 'folder' as const : kind === 'video' || kind === 'audio' ? 'play' as const : 'eye' as const, run: () => this.open(ids[0]) }] : []),
      { label: 'Download', icon: 'download', run: () => this.act.download(ids) },
      { label: 'Move', icon: 'move', run: () => this.moveTo() },
      ...(one ? [{ label: 'Rename', icon: 'edit' as const, run: () => void this.rename() }] : []),
      ...(one && this.view.k !== 'dir' ? [{ label: 'Show in its folder', icon: 'folder' as const, run: () => { const id = ids[0]; this.go({ k: 'dir', id: one.p }); this.pick([id], id); this.reveal(id) } }] : []),
      { label: 'Move to Trash', icon: 'trash', run: () => void this.trash() }]
  }
  private placeMenu(): MenuItem[] {
    if (this.view.k !== 'dir') return [{ label: 'Select all', icon: 'check', run: () => this.pick(this.ids) }]
    return [{ label: 'New folder', icon: 'newFolder', run: () => void this.newFolder() }, { label: 'Upload files', icon: 'upload', run: () => this.act.pickFiles() }, { label: 'Folder upload', icon: 'upload', run: () => this.act.pickFolder() }]
  }
  async newFolder(parent = this.dir ?? ROOT): Promise<string | undefined> {
    const free = freeName(namesIn(this.drive, parent), 'New folder')
    const name = await ask('New folder', 'Name', free, 'Create', s => checkName(s) ?? (namesIn(this.drive, parent).has(s.toLowerCase()) ? 'This name is already used here' : undefined))
    if (!name) return undefined
    const id = newId()
    await this.run(() => this.drive.mkdirs([{ id, name, parent }]))
    if (this.dir === parent) { this.pick([id], id); this.reveal(id) }
    return id
  }
  private async rename() {
    const id = [...this.sel][0], x = this.drive.tree.items.get(id)!, dot = x.f ? x.n.lastIndexOf('.') : -1
    const name = await ask('Rename', 'New name', x.n, 'Rename', (s) => {
      const taken = namesIn(this.drive, x.p)
      taken.delete(x.n.toLowerCase())
      return checkName(s) ?? (taken.has(s.toLowerCase()) ? 'This name is already used here' : undefined)
    }, dot > 0 ? dot : undefined)
    if (name && name !== x.n) { const was = x.n; await this.run(() => this.drive.rename(id, name), 'Renamed', () => this.drive.rename(id, was)) }
  }
  async trash(ids = [...this.sel]) {
    if (ids.length) await this.run(() => this.drive.trash(ids), `${some(ids.length)} moved to Trash`, () => this.drive.restore(ids))
  }
  private async restore() {
    const ids = [...this.sel]
    await this.run(() => this.drive.restore(ids), `${some(ids.length)} restored`)
  }
  private async purge(ids = [...this.sel]) {
    const t = this.drive.tree, all = [...new Set(ids.flatMap(id => t.all(id)))].map(id => t.items.get(id)!)
    const files = all.filter(x => x.f), bytes = files.reduce((n, x) => n + x.f!.size, 0)
    const sure = await confirmBox('Delete forever?', [h('p', {}, `${many(files.length, 'file')} (${size(bytes)}) will also be deleted from Telegram. `, h('strong', {}, 'This cannot be undone.'))], 'Delete forever', true)
    if (sure) await this.run(() => this.drive.purge(ids), `${many(files.length, 'file')} deleted forever`)
  }
  async move(ids: string[], to: string) {
    const t = this.drive.tree, from = new Map<string, string[]>()
    ids = ids.filter(id => t.items.has(id) && t.items.get(id)!.p !== to && !t.within(to, id))
    if (!ids.length) return
    for (const id of ids) { const p = t.items.get(id)!.p; from.set(p, [...from.get(p) ?? [], id]) }
    await this.run(() => this.drive.move(ids, to), `${some(ids.length)} moved to "${to === ROOT ? 'My Drive' : t.items.get(to)!.n}"`, () => Promise.all([...from].map(([p, l]) => this.drive.move(l, p))))
  }
  /** Choosing a folder without a mouse. */
  private moveTo() {
    const t = this.drive.tree, ids = [...this.sel]
    let at = this.dir ?? ROOT
    const list = h('ul', { class: 'folders' }), title = h('p', { class: 'soft' }), up = button('One level up', 'chevron', () => { at = t.items.get(at)?.p ?? ROOT; draw() }, 'up')
    const go = button('Move here', 'move', () => { d.close(); void this.move(ids, at) }, 'go')
    const draw = () => {
      title.textContent = at === ROOT ? 'My Drive' : t.items.get(at)!.n
      up.hidden = at === ROOT
      go.disabled = ids.every(id => t.items.get(id)?.p === at) || ids.some(id => t.within(at, id))
      const dirs = t.list(at).filter(id => t.isDir(id) && !ids.includes(id)).sort((a, b) => words.compare(t.items.get(a)!.n, t.items.get(b)!.n))
      list.replaceChildren(...dirs.map(id => h('li', {}, h('button', { type: 'button', onclick: () => { at = id; draw() } }, icon('folder'), h('span', {}, t.items.get(id)!.n), icon('chevron')))), ...(dirs.length ? [] : [h('li', { class: 'soft' }, 'No more folders in here')]))
    }
    const d = dialog(`Move ${some(ids.length)} to`, [title, up, list], [button('New folder', 'newFolder', async () => { const id = await this.newFolder(at); if (id) at = id; draw() }), go], 'small')
    draw()
  }
}
