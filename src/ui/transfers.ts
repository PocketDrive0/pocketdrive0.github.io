// The panel in the corner: uploads, downloads, and uploads left over from an earlier visit.
import type { Drive } from '../drive.ts'
import type { UploadState } from '../files.ts'
import type { Job, Queue } from '../queue.ts'
import type { Saving } from '../save.ts'
import { button, confirmBox, duration, h, icon, iconButton, many, num, size, toast } from './dom.ts'
import { fromFile } from './pick.ts'

const ORDER = { running: 0, failed: 1, paused: 2, waiting: 3, done: 4 } as const
export class Transfers {
  el = h('aside', { id: 'transfers', hidden: true, 'aria-label': 'Uploads and downloads' })
  private drive: Drive
  private queue: Queue
  private saves: Saving[] = []
  private left: UploadState[] = []
  private open = !matchMedia('(max-width: 720px)').matches // on a phone it would cover half of the list
  private timer?: ReturnType<typeof setTimeout>
  private marks: [number, number][] = []
  private leave?: ReturnType<typeof setTimeout>

  constructor(drive: Drive, queue: Queue) {
    this.drive = drive
    this.queue = queue
    queue.onChange = () => this.soon()
    void drive.unfinished().then((u) => { this.left = u; this.soon() })
  }
  saved = (s: Saving) => {
    if (!this.saves.includes(s)) this.saves.push(s)
    if (s.state === 'failed') toast(`Could not download "${s.name}": ${s.error ?? ''}`)
    this.soon()
  }
  private soon() { this.timer ??= setTimeout(() => { this.timer = undefined; this.draw() }, 150) }

  private speed(sent: number): number {
    const now = performance.now()
    this.marks.push([now, sent])
    while (this.marks.length > 2 && now - this.marks[0][0] > 6000) this.marks.shift()
    const [t, b] = this.marks[0]
    return sent > b && now > t ? (sent - b) / (now - t) * 1000 : 0
  }
  private draw() {
    const jobs = this.queue.jobs, saves = this.saves
    this.el.hidden = !jobs.length && !saves.length && !this.left.length
    if (this.el.hidden) return
    const active = jobs.filter(j => j.state === 'running' || j.state === 'waiting'), down = saves.filter(s => s.state === 'running' || s.state === 'starting')
    // Everything arrived and nobody is looking at it: make room again.
    clearTimeout(this.leave)
    if (!this.left.length && jobs.every(j => j.state === 'done') && saves.every(s => s.state === 'done' || s.state === 'cancelled')) this.leave = setTimeout(() => { if (this.el.matches(':hover, :focus-within')) this.soon(); else this.clear() }, 8000)
    const failed = jobs.filter(j => j.state === 'failed').length, done = jobs.filter(j => j.state === 'done').length
    const rate = this.speed(jobs.reduce((n, j) => n + j.bytes, 0)), rest = active.reduce((n, j) => n + j.total - j.bytes, 0)
    const title = active.length ? `${many(active.length, 'upload')} left` : down.length ? `${many(down.length, 'download')} running` : failed ? `${many(failed, 'upload')} failed` : this.left.length ? 'Unfinished upload' : done ? `${many(done, 'upload')} finished` : 'Done'
    const focus = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
    const scroll = this.el.querySelector('ul')?.scrollTop ?? 0
    this.el.replaceChildren(
      h('header', {}, h('div', { role: 'status' }, h('strong', {}, title), active.length && rate ? h('small', {}, `${size(rate)}/s, about ${duration(rest / rate)} left`) : null),
        iconButton(this.open ? 'Collapse' : 'Expand', this.open ? 'down' : 'chevron', () => { this.open = !this.open; this.draw() }),
        !active.length && !down.length && !this.left.length ? iconButton('Close the list', 'close', () => this.clear()) : null),
      ...(this.open ? [this.leftover() ?? '', h('ul', {}, ...down.map(s => this.saveRow(s)), ...[...jobs].sort((a, b) => ORDER[a.state] - ORDER[b.state]).slice(0, 60).map(j => this.jobRow(j)), ...saves.filter(s => !down.includes(s)).map(s => this.saveRow(s)))] : []))
    const list = this.el.querySelector('ul')
    if (list) list.scrollTop = scroll
    if (focus) (this.el.querySelector(`[data-key="${focus}"]`) as HTMLElement | null)?.focus()
  }
  private clear() {
    this.queue.jobs = this.queue.jobs.filter(j => j.state !== 'done')
    this.saves = this.saves.filter(s => s.state === 'running' || s.state === 'starting')
    this.draw()
  }
  private row(name: string, note: string, share: number | null, cls: string, ...buttons: (Node | null)[]) {
    const bar = share === null ? null : h('progress', { max: 1, value: share, 'aria-label': name })
    return h('li', { class: cls }, h('div', { class: 'what' }, h('span', { class: 'n', title: name }, name), h('small', {}, note), bar), ...buttons)
  }
  private jobRow(j: Job) {
    const key = (b: HTMLElement, k: string) => { b.dataset.key = `${k}${j.id}`; return b }
    const share = j.total ? j.bytes / j.total : 0
    const note = { waiting: 'Waiting', running: `${size(j.bytes)} / ${size(j.total)}`, paused: `Paused at ${num(share * 100)}%`, done: j.already ? 'Already here' : 'Done', failed: j.error ?? 'Failed' }[j.state]
    return this.row(j.src.name, note, j.state === 'running' || j.state === 'paused' ? share : null, j.state,
      j.state === 'running' || j.state === 'waiting' ? key(iconButton('Pause', 'pause', () => this.queue.pause(j)), 'p') : null,
      j.state === 'paused' ? key(iconButton('Play', 'play', () => this.queue.resume(j)), 'r') : null,
      j.state === 'failed' ? key(iconButton('Try again', 'retry', () => this.queue.resume(j)), 'r') : null,
      j.state === 'done' ? icon('check') : key(iconButton('Cancel', 'close', () => void this.queue.cancel(j)), 'c'))
  }
  private saveRow(s: Saving) {
    const live = s.state === 'running' || s.state === 'starting'
    const note = { starting: 'Starting', running: `Downloading ${size(s.got)} / ${size(s.size)}`, done: 'Downloaded', failed: s.error ?? 'Failed', cancelled: 'Cancelled' }[s.state]
    return this.row(s.name, note, live ? (s.size ? s.got / s.size : 0) : null, s.state, live ? iconButton('Cancel', 'close', () => s.cancel()) : s.state === 'done' ? icon('check') : null)
  }

  private leftover() {
    if (!this.left.length) return null
    const names = this.left.slice(0, 3).map(u => u.name).join(', ') + (this.left.length > 3 ? ` and ${num(this.left.length - 3)} more` : '')
    const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => {
      const files = [...input.files!].map(fromFile)
      const hit = this.left.flatMap((u) => { const src = files.find(f => f.name === u.name && f.size === u.size && f.mtime === u.mtime); return src ? [{ u, src }] : [] })
      if (!hit.length) return toast('These are not the same files, or a file has changed since then')
      this.left = this.left.filter(u => !hit.some(x => x.u === u))
      this.queue.add(hit.map(({ u, src }) => ({ src, parent: this.drive.tree.isDir(u.parent) ? u.parent : 'root' })))
    } })
    return h('div', { class: 'leftover' }, h('p', {}, `${many(this.left.length, 'upload')} did not finish last time: ${names}. Choose the same ${this.left.length === 1 ? 'file' : 'files'} again to send the rest.`), input,
      h('div', { class: 'btns' }, button('Choose files', null, () => input.click(), 'go'), button('Discard', null, async () => {
        if (!await confirmBox('Discard the unfinished uploads?', ['What already reached Telegram is deleted. The files on your PC stay.'], 'Discard', true)) return
        const all = this.left
        this.left = []
        this.draw()
        for (const u of all) await this.drive.cancelUpload(u.id).catch(() => {})
      })))
  }
}
