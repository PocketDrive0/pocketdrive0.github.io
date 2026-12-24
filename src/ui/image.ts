// Pictures: zoom, move, swipe. The neighbours are loaded ahead, so going through an album does not wait.
import type { Drive } from '../drive.ts'
import type { Reader } from '../files.ts'
import { kindOf } from '../kind.ts'
import { shrink } from '../picture.ts'
import { CannotShow } from '../preview/doc.ts'
import { forget, startWorker, streamUrl } from '../stream.ts'
import { h, iconButton, num } from './dom.ts'
import type { Shown, Stage } from './viewer.ts'

const AHEAD_BYTES = 25_000_000
interface Pic { img: HTMLImageElement, reader: Reader, ready: Promise<void>, done: boolean, url?: string }
let turn = 0

export class Pictures {
  private drive: Drive
  private pics = new Map<string, Pic>()
  constructor(drive: Drive) { this.drive = drive }

  private load(id: string): Pic {
    const old = this.pics.get(id)
    if (old) return old
    const reader = this.drive.reader(id), img = h('img', { alt: this.drive.tree.items.get(id)!.n, draggable: 'false', class: 'photo' })
    const x = this.drive.tree.items.get(id)!, own = kindOf(x.n, x.f!.mime) === 'image'
    /** A kind that browsers do not know is turned into one that they do. */
    const unpack = async () => { const { decodePicture } = await import('../preview/decode.ts'); p.url = URL.createObjectURL(await decodePicture(x.n, await reader.range(0, x.f!.size))) }
    const p: Pic = { img, reader, done: false, ready: (own ? startWorker() : unpack()).then(() => new Promise<void>((ok, no) => {
      img.onload = () => { p.done = true; ok() }
      const go = () => { if (this.pics.get(id) === p) img.src = p.url ?? `${streamUrl(reader)}?${++turn}` } // never an older answer from the browser's memory
      // A picture that breaks off on the way looks the same as one the browser cannot read. What arrived is still here, so a second try is cheap.
      let again = true
      img.onerror = () => { if (again) { again = false; setTimeout(go, 300) } else no(new Error('cannot show')) }
      go()
    })) }
    p.ready.catch(() => {})
    this.pics.set(id, p)
    return p
  }
  /** Keep only these. */
  drop(keep: (string | undefined)[] = []) {
    for (const [id, p] of this.pics) {
      if (keep.includes(id)) continue
      this.pics.delete(id)
      p.img.onload = p.img.onerror = null
      p.img.removeAttribute('src')
      if (p.url) URL.revokeObjectURL(p.url)
      forget(p.reader)
    }
  }

  show(id: string, st: Stage, beside: (string | undefined)[]): Shown {
    this.drop([id, ...beside])
    const { drive } = this, p = this.load(id), { img } = p, size = drive.tree.items.get(id)!.f!.size
    let z = 1, x = 0, y = 0, open = true
    const small = drive.thumbs.get(id), blur = small && !p.done ? h('img', { class: 'photo blur', alt: '', src: small }) : null
    const box = h('div', { class: 'pan' }, blur)
    st.el.replaceChildren(box)
    const tell = setInterval(() => { if (!p.done && p.reader.fetched) st.say(`Loading ${num(Math.min(99, p.reader.fetched / size * 100))}%`) }, 400)
    p.ready.then(() => {
      if (!open) return
      box.replaceChildren(img)
      st.say('')
      draw()
      if (!drive.thumbs.has(id) && img.naturalWidth) void shrink(img, img.naturalWidth, img.naturalHeight).then(b => b && drive.thumbs.add(id, b)).catch(() => {})
      for (const k of beside) { const n = k && drive.tree.items.get(k); if (n && n.f && kindOf(n.n, n.f.mime) === 'image' && n.f.size < AHEAD_BYTES) this.load(k) }
    }, (e) => { if (open) st.cannot(e instanceof CannotShow ? e.message : 'This browser cannot show this picture.') }).finally(() => clearInterval(tell))

    /** One picture dot on one dot of the screen. */
    const real = () => Math.max(1, img.naturalWidth / (img.offsetWidth || 1) / devicePixelRatio)
    const draw = () => {
      // The picture cannot be pushed out of the window.
      const mx = Math.max(0, (img.offsetWidth * z - box.clientWidth) / 2), my = Math.max(0, (img.offsetHeight * z - box.clientHeight) / 2)
      x = Math.max(-mx, Math.min(mx, x))
      y = Math.max(-my, Math.min(my, y))
      img.style.transform = `translate(${x}px, ${y}px) scale(${z})`
      box.classList.toggle('zoomed', z > 1)
      percent.textContent = `${num(z / real() * 100)}%`
      percent.hidden = !p.done
    }
    /** Zoom, and keep the point under the pointer where it is. */
    const zoom = (to: number, at?: { clientX: number, clientY: number }) => {
      to = Math.max(1, Math.min(Math.max(8, real() * 4), to))
      const r = box.getBoundingClientRect(), px = at ? at.clientX - r.x - r.width / 2 : 0, py = at ? at.clientY - r.y - r.height / 2 : 0
      x = px - (px - x) * to / z
      y = py - (py - y) * to / z
      z = to
      draw()
    }
    const flip = (at?: { clientX: number, clientY: number }) => zoom(z > 1 ? 1 : Math.max(2, real()), at)
    const percent = h('small', { class: 'percent', hidden: true })

    box.addEventListener('wheel', (e) => { e.preventDefault(); if (p.done) zoom(z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), e) }, { passive: false })
    const down = new Map<number, PointerEvent>()
    let from: { x: number, y: number, z: number, cx: number, cy: number, dist: number } | undefined, tap = { t: 0, x: 0, y: 0 }
    const middle = () => { const l = [...down.values()], cx = l.reduce((n, e) => n + e.clientX, 0) / l.length, cy = l.reduce((n, e) => n + e.clientY, 0) / l.length; return { cx, cy, dist: l.length > 1 ? Math.hypot(l[0].clientX - l[1].clientX, l[0].clientY - l[1].clientY) : 0 } }
    const begin = () => { from = down.size ? { x, y, z, ...middle() } : undefined }
    box.addEventListener('pointerdown', (e) => { if (e.button) return; box.setPointerCapture(e.pointerId); down.set(e.pointerId, e); begin() })
    box.addEventListener('pointermove', (e) => {
      if (!down.has(e.pointerId) || !from || !p.done) return
      down.set(e.pointerId, e)
      const m = middle()
      if (from.dist) { z = from.z; x = from.x; y = from.y; zoom(from.z * m.dist / from.dist, { clientX: from.cx, clientY: from.cy }) }
      if (z > 1) { x = (from.dist ? x : from.x) + m.cx - from.cx; y = (from.dist ? y : from.y) + m.cy - from.cy; draw() }
    })
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId) || !from) return
      const dx = e.clientX - from.cx, dy = e.clientY - from.cy, still = Math.hypot(dx, dy) < 10 && !from.dist
      if (e.type === 'pointerup' && still) {
        if (e.timeStamp - tap.t < 320 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 40) { flip(e); tap.t = 0 } else tap = { t: e.timeStamp, x: e.clientX, y: e.clientY }
      } else if (e.type === 'pointerup' && z === 1 && !from.dist && e.pointerType !== 'mouse' && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) return st.next(dx < 0 ? 1 : -1)
      begin()
    }
    box.addEventListener('pointerup', up)
    box.addEventListener('pointercancel', up)
    const watch = new ResizeObserver(() => { if (p.done) draw() })
    watch.observe(box)
    return {
      tools: [percent, iconButton('Zoom out', 'minus', () => zoom(z / 1.5)), iconButton('Zoom in', 'plus', () => zoom(z * 1.5))],
      key(e) {
        if (e.key === '+' || e.key === '=') zoom(z * 1.5)
        else if (e.key === '-') zoom(z / 1.5)
        else if (e.key === '0') zoom(1)
        else if (e.key === 'Enter' && !(e.target as Element).closest('button')) flip()
        else return false
        return true
      },
      close: () => { open = false; clearInterval(tell); watch.disconnect(); img.style.transform = '' },
    }
  }
}
