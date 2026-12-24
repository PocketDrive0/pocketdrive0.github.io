// Small building blocks: elements, icons, dialogs, menus, short messages, numbers and dates.
type Attrs = Record<string, unknown>
export type Kid = Node | string | null | undefined | false

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener)
    else if (typeof v === 'boolean' && k in e) (e as unknown as Attrs)[k] = v
    else e.setAttribute(k, String(v))
  }
  e.append(...kids.filter((x): x is Node | string => x !== null && x !== undefined && x !== false))
  return e
}

const ICONS = {
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4', doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15.5h6', sheet: 'M5 4h14v16H5zM5 9.5h14M5 14.5h14M10.5 9.5V20',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15 9.2h.01', video: 'M4 6h11v12H4zM15 10.5l5-3v9l-5-3', audio: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  archive: 'M5 8h14v12H5zM4 4h16v4H4zM10 12h4', drive: 'M4 13l3-8h10l3 8v6H4zM4 13h16M16.5 16h.01', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5', upload: 'M12 16V4M7 9l5-5 5 5M5 20h14', download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  plus: 'M12 5v14M5 12h14', newFolder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM12 10.5v5M9.5 13h5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20', more: 'M12 6h.01M12 12h.01M12 18h.01', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7.5',
  move: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM8.5 13h7M13 10.5l2.5 2.5-2.5 2.5', edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  restore: 'M4 10h10a5 5 0 0 1 0 10H9M8 6l-4 4 4 4', lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3', settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  logout: 'M14 4H5v16h9M10 12h11M17.5 8.5L21 12l-3.5 3.5', pause: 'M9 6v12M15 6v12', play: 'M8 5.5l10 6.5-10 6.5z', retry: 'M19 12a7 7 0 1 1-2-5M19 4v4h-4', chevron: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', none: '',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', tiles: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z', rows: 'M4 6.5h16M4 12h16M4 17.5h16',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', minus: 'M5 12h14', fit: 'M4 5v14M20 5v14M8 12h8M10 9.5L7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5',
  wrap: 'M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M15 15.5L12.5 18l2.5 2.5M4 18h4', book: 'M5 4.5h12a2 2 0 0 1 2 2V20H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12', code: 'M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5', slides: 'M4 5h16v11H4zM12 16v3.5M8.5 19.5h7', font: 'M5 19l7-14 7 14M7.8 14h8.4',
  sound: 'M4 9.5v5h3.5L12 18V6L7.5 9.5zM15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4', mute: 'M4 9.5v5h3.5L12 18V6L7.5 9.5zM16 9.8l4.5 4.5M20.5 9.8L16 14.3',
  cc: 'M3.5 6h17v12h-17zM10.5 10.6a2.2 2.2 0 1 0 0 2.8M17 10.6a2.2 2.2 0 1 0 0 2.8', pip: 'M3.5 5.5h17v13h-17zM12 12h6v4h-6z',
  back10: 'M8 4L4.5 7.5 8 11M4.5 7.5H13a6 6 0 1 1-6 6', on10: 'M16 4l3.5 3.5L16 11M19.5 7.5H11a6 6 0 1 0 6 6',
} as const
export type IconName = keyof typeof ICONS
export function icon(name: IconName): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('class', `icon i-${name}`)
  s.setAttribute('aria-hidden', 'true')
  p.setAttribute('d', ICONS[name])
  s.append(p)
  return s
}
export const button = (label: string, i: IconName | null, onclick: (e: MouseEvent) => void, cls = '') =>
  h('button', { type: 'button', class: cls, title: i ? label : undefined, onclick }, i && icon(i), h('span', {}, label))
export const iconButton = (label: string, i: IconName, onclick: (e: MouseEvent) => void, cls = '') =>
  h('button', { type: 'button', class: `ib ${cls}`, 'aria-label': label, title: label, onclick }, icon(i))

/**
 * A line of text that the browser does not remember. Edge writes whatever is typed into normal text fields to its own
 * autofill file on the disk, even with autocomplete="off": file names, searches, the recovery key. This is not a form
 * field, so it is left alone. (Measured in Edge and Chrome with real typing. Password fields are safe as well.)
 */
export interface Line { el: HTMLElement, value: string, focus(): void, select(to?: number): void }
export function line(label: string, opt: { value?: string, hint?: string, role?: string, keys?: 'numeric' | 'tel', max?: number, onInput?: () => void, onEnter?: () => void } = {}): Line {
  const el = h('div', { class: 'line', contenteditable: 'plaintext-only', role: opt.role ?? 'textbox', 'aria-label': label, 'data-hint': opt.hint, tabindex: 0, inputmode: opt.keys ?? 'text', autocapitalize: 'off',
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (opt.onEnter) opt.onEnter(); else el.closest('form')?.requestSubmit() } },
    oninput: () => {
      const t = el.textContent ?? '', clean = t.replace(/[\r\n]+/g, ' ').slice(0, opt.max ?? 255)
      if (clean !== t) { el.textContent = clean; getSelection()?.selectAllChildren(el); getSelection()?.collapseToEnd() } else if (!t) el.replaceChildren() // so the hint shows again
      opt.onInput?.()
    } })
  el.textContent = opt.value ?? ''
  return {
    el,
    get value() { return el.textContent ?? '' },
    set value(v: string) { el.textContent = v },
    focus: () => el.focus(),
    select(to) {
      el.focus()
      const n = el.firstChild, r = document.createRange()
      if (!n) return
      r.setStart(n, 0)
      r.setEnd(n, Math.min(to ?? Infinity, n.textContent!.length))
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
    },
  }
}

/** What the person has in front of them, for the texts. */
export const MOBILE = /Android|iPhone|iPad|Mobi/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) // an iPad says it is a Mac
export const HERE = MOBILE ? 'phone' : 'PC'

// ---------- numbers and dates ----------
export const num = (n: number, digits = 0) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
export const many = (n: number, one: string) => `${num(n)} ${n === 1 ? one : `${one}s`}`
export function size(n: number): string {
  if (n < 1000) return `${num(n)} B`
  for (const u of ['KB', 'MB', 'GB', 'TB']) { n /= 1000; if (n < 999.5 || u === 'TB') return `${num(n, n < 10 ? 1 : 0)} ${u}` }
  return ''
}
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
export function date(at: number): string {
  const d = new Date(at)
  return d.toDateString() === new Date().toDateString() ? `Today ${TIME.format(d)}` : DAY.format(d)
}
/** A moment that may be tomorrow. */
export const clockAt = (at: number) => new Date(at).toDateString() === new Date().toDateString() ? TIME.format(at) : `${DAY.format(at)}, ${TIME.format(at)}`
export function duration(sec: number): string {
  if (sec < 60) return `${num(Math.max(1, Math.round(sec)))} seconds`
  if (sec < 3600) return `${num(Math.round(sec / 60))} minutes`
  return `${num(sec / 3600, 1)} hours`
}

// ---------- dialogs ----------
export function dialog(title: string, body: Kid[], foot: Kid[] = [], cls = ''): HTMLDialogElement {
  const d = h('dialog', { class: cls, 'aria-label': title },
    h('header', {}, h('h2', {}, title), iconButton('Close', 'close', () => d.close())),
    h('div', { class: 'body' }, ...body), foot.length ? h('footer', {}, ...foot) : null)
  d.addEventListener('close', () => d.remove())
  d.addEventListener('click', (e) => { if (e.target === d) d.close() }) // outside the box
  document.body.append(d)
  d.showModal()
  return d
}
/** Resolves true only when the confirm button was pressed. */
export function confirmBox(title: string, text: Kid[], yes: string, danger = false): Promise<boolean> {
  return new Promise((ok) => {
    let sure = false
    const d = dialog(title, text, [button('Cancel', null, () => d.close()), button(yes, null, () => { sure = true; d.close() }, danger ? 'danger solid' : 'go')], 'small')
    d.addEventListener('close', () => ok(sure))
    ;(d.querySelector('footer button') as HTMLElement).focus() // the harmless choice first
  })
}
/** Asks for one line of text. `check` returns what is wrong with it, or nothing. */
export function ask(title: string, label: string, value: string, yes: string, check: (s: string) => string | undefined, selectTo = value.length): Promise<string | undefined> {
  return new Promise((ok) => {
    let out: string | undefined
    const err = h('p', { class: 'err', role: 'alert' })
    const go = () => {
      const v = input.value.trim(), wrong = check(v)
      if (wrong) { err.textContent = wrong; input.focus(); return }
      out = v
      d.close()
    }
    const input = line(label, { value, onEnter: go })
    const d = dialog(title, [h('div', { class: 'field' }, h('span', { 'aria-hidden': 'true' }, label), input.el), err], [button('Cancel', null, () => d.close()), button(yes, null, go, 'go')], 'small')
    d.addEventListener('close', () => ok(out))
    input.select(selectTo)
  })
}

// ---------- menus ----------
export interface MenuItem { label: string, icon: IconName, run: () => void, danger?: boolean }
/** `home`: inside a dialog or the full screen, where a menu of the page would lie behind it. */
export function menu(items: MenuItem[], x: number, y: number, home: HTMLElement = document.body) {
  document.querySelector('.menu')?.remove()
  const back = document.activeElement as HTMLElement | null
  const close = () => { m.remove(); removeEventListener('pointerdown', outside, true); removeEventListener('resize', close); removeEventListener('scroll', close, true) }
  const outside = (e: Event) => { if (!m.contains(e.target as Node)) close() }
  const m = h('div', { class: 'menu', role: 'menu', onkeydown: (e: KeyboardEvent) => {
    const all = [...m.querySelectorAll('button')], i = all.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus()
    else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus()
    else if (e.key === 'Escape' || e.key === 'Tab') { close(); back?.focus() } else return
    e.preventDefault()
    e.stopPropagation()
  } }, ...items.map(i => h('button', { type: 'button', role: 'menuitem', class: i.danger ? 'danger' : '', onclick: () => { close(); back?.focus({ preventScroll: true }); i.run() } }, icon(i.icon), h('span', {}, i.label))))
  home.append(m)
  const r = m.getBoundingClientRect()
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`
  m.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`
  m.querySelector('button')?.focus()
  addEventListener('pointerdown', outside, true)
  addEventListener('resize', close)
  addEventListener('scroll', close, true)
}

// ---------- short messages ----------
const toasts = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' })
export function toast(text: string, action?: { label: string, run: () => void }, ms = 6000) {
  if (!toasts.isConnected) document.body.append(toasts)
  const t = h('div', { class: 'toast' }, h('span', {}, text), action && h('button', { type: 'button', onclick: () => { t.remove(); action.run() } }, action.label))
  toasts.append(t)
  while (toasts.children.length > 3) toasts.firstElementChild!.remove()
  const timer = setTimeout(() => t.remove(), ms)
  t.addEventListener('pointerenter', () => clearTimeout(timer))
  t.addEventListener('pointerleave', () => setTimeout(() => t.remove(), 2500))
  return t
}
