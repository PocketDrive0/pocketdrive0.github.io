// The upload queue: order, pausing, retrying. Knows nothing about the page.
import type { Drive } from './drive.ts'
import type { Source } from './files.ts'

export type JobState = 'waiting' | 'running' | 'paused' | 'done' | 'failed'
export interface Job {
  id: number, src: Source, parent: string, state: JobState
  bytes: number, total: number, error?: string
  /** The item in the drive, once finished. */
  item?: string
  /** It was already in this folder, nothing was sent. */
  already?: boolean
}
interface Live extends Job { stop?: AbortController, upload?: string, tries: number, timer?: ReturnType<typeof setTimeout>, done?: Promise<void>, sent?: boolean }

const BIG = 8 * 1024 * 1024
const SLOTS = 3 // small files side by side; a big file uses the whole line by itself
const RETRY = [2_000, 10_000, 30_000]

/** "a.txt", then "a (1).txt" and so on. */
export function freeName(taken: Set<string>, name: string): string {
  if (!taken.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.'), at = dot > 0 ? dot : name.length
  for (let i = 1; ; i++) {
    const n = `${name.slice(0, at)} (${i})${name.slice(at)}`
    if (!taken.has(n.toLowerCase())) return n
  }
}
export const namesIn = (d: Drive, parent: string) => new Set(d.tree.list(parent).map(id => d.tree.items.get(id)!.n.toLowerCase()))

export class Queue {
  jobs: Live[] = []
  onChange: () => void = () => {}
  private drive: Drive
  private next = 1
  private explain: (e: unknown) => string
  private retry: number[]
  /** Names given to uploads that are not in the drive yet. */
  private claimed = new Map<Live, { parent: string, name: string }>()
  constructor(drive: Drive, explain: (e: unknown) => string = String, retry = RETRY) { this.drive = drive; this.explain = explain; this.retry = retry }

  add(files: { src: Source, parent: string }[]) {
    for (const { src, parent } of files) this.jobs.push({ id: this.next++, src, parent, state: 'waiting', bytes: 0, total: src.size, tries: 0 })
    this.pump()
  }
  get busy() { return this.jobs.some(j => j.state === 'running' || j.state === 'waiting') }
  pause(j: Job) { this.halt(j as Live, 'paused') }
  resume(j: Job) {
    if (j.state !== 'paused' && j.state !== 'failed') return
    ;(j as Live).tries = 0
    j.error = undefined
    j.state = 'waiting'
    this.pump()
  }
  /** Stop and remove it, including whatever already reached Telegram. */
  async cancel(j: Job) {
    const live = j as Live, running = live.done
    this.halt(live, 'paused')
    this.jobs = this.jobs.filter(x => x !== j)
    this.pump()
    await running
    if (live.upload) await this.drive.cancelUpload(live.upload).catch(() => {})
  }
  clearFinished() { this.jobs = this.jobs.filter(j => j.state !== 'done'); this.onChange() }
  stopAll() { for (const j of this.jobs) this.halt(j, 'paused') }

  private halt(j: Live, state: JobState) {
    if (j.state === 'done') return
    clearTimeout(j.timer)
    j.state = state
    j.stop?.abort()
    this.pump()
  }
  private pump() {
    for (;;) {
      const running = this.jobs.filter(j => j.stop && !j.sent)
      const next = this.jobs.find(j => j.state === 'waiting' && !j.stop && !j.timer)
      if (!next || running.length >= SLOTS || (running.length && (next.src.size > BIG || running.some(j => j.src.size > BIG)))) break
      next.done = this.run(next)
    }
    this.onChange()
  }
  private async run(j: Live) {
    j.stop = new AbortController()
    j.sent = false
    j.state = 'running'
    const signal = j.stop.signal
    try {
      // Dropping the same folder again continues where it stopped instead of making copies.
      const twin = this.drive.tree.list(j.parent).find((id) => {
        const x = this.drive.tree.items.get(id)!
        return x.f && x.n === j.src.name && x.f.size === j.src.size && x.f.mt === j.src.mtime
      })
      if (twin) { j.item = twin; j.already = true } else {
        const r = await this.drive.upload(j.src, j.parent, {
          signal,
          name: () => {
            const taken = namesIn(this.drive, j.parent)
            for (const [k, c] of this.claimed) if (k !== j && c.parent === j.parent) taken.add(c.name)
            const name = freeName(taken, j.src.name)
            this.claimed.set(j, { parent: j.parent, name: name.toLowerCase() })
            return name
          },
          started: (id) => { j.upload = id },
          sent: () => { j.sent = true; j.bytes = j.total; this.pump() },
          progress: (n, total) => { j.bytes = n; j.total = total; this.onChange() },
        })
        j.item = r.id
      }
      j.state = 'done'
      j.bytes = j.total
    } catch (e) {
      if (!signal.aborted) {
        const wait = this.retry[j.tries++]
        if (wait === undefined || /NotReadable|NotFound/.test((e as Error)?.name)) {
          j.state = 'failed'
          j.error = this.explain(e)
        } else {
          j.state = 'waiting'
          j.timer = setTimeout(() => { j.timer = undefined; this.pump() }, wait)
        }
      }
    } finally {
      this.claimed.delete(j)
      j.stop = undefined
      queueMicrotask(() => this.pump())
    }
  }
}

