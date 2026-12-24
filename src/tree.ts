// The folder tree and the rules for changing it. Every device applies the same changes in the same order
// (the order Telegram numbered them), so all devices always end up with the same tree.
import type { FileData } from './files.ts'

export const ROOT = 'root'
/** `x`: when it went to the trash. `s`: how many seconds of the video were watched, and when that was. */
export interface Item { p: string, n: string, at: number, f?: FileData, x?: number, s?: [number, number] }
export type Op =
  | { t: 'dir', id: string, p: string, n: string, at: number }
  | { t: 'file', id: string, p: string, n: string, at: number, f: FileData }
  | { t: 'move', ids: string[], p: string }
  | { t: 'name', id: string, n: string }
  | { t: 'bin', ids: string[], at: number }
  | { t: 'back', ids: string[] }
  | { t: 'gone', ids: string[] }
  | { t: 'seen', id: string, s: number, at: number }

export class Tree {
  items: Map<string, Item>
  private kids?: Map<string, string[]>
  constructor(items: Iterable<[string, Item]> = []) { this.items = new Map(items) }

  isDir(id: string): boolean {
    const x = this.items.get(id)
    return id === ROOT || (x !== undefined && !x.f)
  }

  apply(op: Op): void {
    if (op.t === 'seen') {
      const x = this.items.get(op.id)
      if (x?.f && op.at >= (x.s?.[1] ?? 0)) x.s = [op.s, op.at]
      return
    }
    this.kids = undefined
    const get = (id: string) => this.items.get(id)
    switch (op.t) {
      case 'dir':
      case 'file':
        // Arriving twice (a retry after a crash) changes nothing. A folder removed meanwhile means: put it at the top.
        if (!get(op.id) && op.id !== ROOT) {
          this.items.set(op.id, { p: this.isDir(op.p) ? op.p : ROOT, n: op.n, at: op.at, ...(op.t === 'file' && { f: op.f }) })
        }
        break
      case 'move':
        for (const id of op.ids) {
          const x = get(id)
          if (x && this.isDir(op.p) && !this.within(op.p, id)) x.p = op.p
        }
        break
      case 'name': { const x = get(op.id); if (x && op.n) x.n = op.n; break }
      case 'bin': for (const id of op.ids) { const x = get(id); if (x) x.x = op.at } break
      case 'back': for (const id of op.ids) delete get(id)?.x; break
      case 'gone': {
        // Only what the deleting device could see. Something another device just added there moves to the top instead.
        const ids = new Set(op.ids)
        for (const id of ids) this.items.delete(id)
        for (const x of this.items.values()) if (ids.has(x.p)) x.p = ROOT
      }
    }
  }

  /** Is `id` the item `top` or somewhere inside it? */
  within(id: string, top: string): boolean {
    for (let at: string | undefined = id; at !== undefined && at !== ROOT; at = this.items.get(at)?.p) if (at === top) return true
    return top === ROOT
  }
  children(id: string): string[] {
    if (!this.kids) {
      this.kids = new Map()
      for (const [k, x] of this.items) { const l = this.kids.get(x.p); if (l) l.push(k); else this.kids.set(x.p, [k]) }
    }
    return this.kids.get(id) ?? []
  }
  /** The item and everything inside it. */
  all(id: string): string[] {
    const out = [id]
    for (let i = 0; i < out.length; i++) out.push(...this.children(out[i]))
    return out
  }
  inBin(id: string): boolean {
    for (let x = this.items.get(id); x; x = this.items.get(x.p)) if (x.x) return true
    return false
  }
  list(id: string): string[] { return this.children(id).filter(k => !this.items.get(k)!.x) }
  bin(): string[] { return [...this.items].filter(([, x]) => x.x && !this.inBin(x.p)).map(([k]) => k) }
}
