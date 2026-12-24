// A stand-in for Telegram that enforces its rules and can fail or "crash" at any chosen moment.
import type { Bytes } from '../src/crypto.ts'
import type { Channel, Note, Transport } from '../src/telegram.ts'

interface Stored { id: number, text: string, name?: string, data?: Bytes }
export class Crash extends Error { constructor() { super('crash') } }

export class FakeTelegram {
  channels: Record<Channel, Stored[]> = { files: [], index: [] }
  exists = false
  parts = new Map<string, Map<number, Bytes>>()
  usedRandomIds = new Set<string>()
  /** Rules the client broke. Must stay empty. */
  broken: string[] = []
  sent = 0
  resent = 0
  private next: Record<Channel, number> = { files: 1, index: 1 }
  /** Skip some numbers, as if messages had been deleted. */
  gaps = false
  reads = 0
  /** Other people in the channels. */
  outsiders = 0
  private listeners = new Set<(n: Note) => void>()

  putPart(f: string, i: number, total: number, big: boolean, b: Bytes) {
    if (i >= total || total > 4000) this.rule('FILE_PARTS_INVALID')
    if (!b.length || b.length > 524288 || (i < total - 1 && b.length !== 524288)) this.rule('FILE_PART_SIZE_INVALID')
    const m = this.parts.get(f) ?? new Map<number, Bytes>()
    if (m.has(i)) this.resent++
    m.set(i, b.slice())
    this.parts.set(f, m)
    this.sent++
    void big
  }
  commit(ch: Channel, f: string, n: number, big: boolean, size: number, name: string, caption: string, rnd: string): number {
    if (this.usedRandomIds.has(rnd)) throw new Error('RANDOM_ID_DUPLICATE')
    if (caption.length > 1024) this.rule('MEDIA_CAPTION_TOO_LONG')
    const m = this.parts.get(f)
    for (let i = 0; i < n; i++) if (!m?.has(i)) throw new Error(`FILE_PART_${i}_MISSING`)
    const data = new Uint8Array(size)
    let o = 0
    for (let i = 0; i < n; i++) { data.set(m!.get(i)!, o); o += m!.get(i)!.length }
    if (o !== size) this.rule('SIZE')
    if (big !== size > 10485760) this.rule('BIG_FLAG')
    this.parts.delete(f)
    this.usedRandomIds.add(rnd)
    return this.add(ch, { id: 0, text: caption, name, data })
  }
  note(text: string): number {
    if (text.length > 4096) this.rule('MESSAGE_TOO_LONG')
    return this.add('index', { id: 0, text })
  }
  private show(m: Stored): Note { return { id: m.id, text: m.text, ...(m.data && { file: { name: m.name!, size: m.data.length } }) } }
  private add(ch: Channel, m: Stored) {
    if (this.gaps && Math.random() < 0.2) this.next[ch]++
    m.id = this.next[ch]++
    this.channels[ch].push(m)
    if (ch === 'index') this.listeners.forEach(l => l(this.show(m)))
    return m.id
  }
  range(ch: Channel, id: number, o: number, l: number, gap = 1e9): Bytes {
    if (o % 4096 || l % 4096 || 1048576 % l || Math.floor(o / 1048576) !== Math.floor((o + l - 1) / 1048576)) this.rule('LIMIT_INVALID')
    if (gap < 5) this.rule(`SIMULTANEOUS_DOWNLOADS gap=${gap}`) // the real Telegram freezes here
    const m = this.channels[ch].find(x => x.id === id)
    if (!m?.data) throw new Error('file message not found')
    return m.data.slice(o, o + l)
  }
  /** What the live connection delivers, not counted as reading. */
  live(after: number): Note[] { return this.channels.index.filter(m => m.id > after).map(m => this.show(m)) }
  history(ch: Channel, after = 0, before = Infinity, limit = 100): Note[] {
    if (ch === 'index') this.reads++
    return this.channels[ch].filter(m => m.id > after && m.id < before).slice(-limit).reverse().map(m => this.show(m))
  }
  remove(ch: Channel, ids: number[]) { this.channels[ch] = this.channels[ch].filter(m => !ids.includes(m.id)) }
  private rule(s: string) { this.broken.push(s) }

  /** One device. `step` runs before and after every request and may throw or wait. */
  /** `deaf`: live messages do not reach this device. */
  deaf = new Set<number>()
  private devices = 0
  device(step: (op: string, when: 'before' | 'after') => void | Promise<void> = () => {}): Transport {
    let last = -1e9
    const me = this.devices++
    const go = async <T>(op: string, job: () => T): Promise<T> => {
      await step(op, 'before')
      const r = job()
      await step(op, 'after')
      return r
    }
    return {
      stats: { waits: {}, waitSeconds: 0, dc: 0, premium: false },
      ready: () => this.exists,
      prepare: async () => { this.exists = true },
      putPart: (f, i, t, big, b) => go('part', () => this.putPart(f, i, t, big, b)),
      commit: (...a) => go('commit', () => this.commit(...a)),
      getRange: (ch, m, o, l) => {
        const now = performance.now(), gap = now - last
        last = now
        return go('get', () => this.range(ch, m, o, l, gap))
      },
      locate: () => go('locate', () => {}),
      sendNote: t => go('note', () => this.note(t)),
      history: (ch, r) => go('history', () => this.history(ch, r.after, r.before)),
      onNote: (cb) => { this.listeners.add((n) => { if (!this.deaf.has(me)) cb(n) }) },
      remove: (ch, ids) => go('remove', () => this.remove(ch, ids)),
      outsiders: async () => this.outsiders,
      places: () => undefined,
      session: async () => 'fake-session',
      close: async () => {},
      logout: async () => {},
    }
  }
}
