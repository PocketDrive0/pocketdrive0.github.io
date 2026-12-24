// Small pictures for the file list. They stay encrypted on Telegram and on this PC's disk, and are opened in memory only.
import type { Bytes, Keys } from './crypto.ts'
import { b64, CannotOpen, seal, unseal } from './crypto.ts'
import type { FileData } from './files.ts'
import { getRange, thumbLabel, thumbOf } from './files.ts'
import type { Local } from './local.ts'
import type { Transport } from './telegram.ts'

const PARALLEL = 6
const IN_MEMORY = 800
const KEY = 'th:'

export class Thumbs {
  /** A picture arrived. */
  onReady: (id: string, url: string) => void = () => {}
  private tx: Transport
  private local: Local
  private keys: Keys
  private file: (id: string) => FileData | undefined
  private memory = new Map<string, string>()
  private none = new Set<string>()
  private wanted: string[] = []
  private working = false

  constructor(tx: Transport, local: Local, keys: Keys, file: (id: string) => FileData | undefined) {
    this.tx = tx
    this.local = local
    this.keys = keys
    this.file = file
  }

  get(id: string): string | undefined { return this.memory.get(id) }
  /** These files are on the screen now. What scrolled away before its turn is not fetched any more. */
  want(ids: string[]) {
    this.wanted = ids.filter(id => !this.memory.has(id) && !this.none.has(id))
    if (!this.working) void this.work()
  }
  private async work() {
    this.working = true
    try {
      while (this.wanted.length) {
        const ids = this.wanted.slice(0, 60)
        const missing = (await Promise.all(ids.map(async id => await this.fromDisk(id) ? [] : [id]))).flat()
        const far = missing.flatMap((id) => { const f = this.file(id), at = f && thumbOf(f); if (!at) this.none.add(id); return at ? [{ id, ...at }] : [] })
        if (far.length) await this.tx.locate('files', far.map(x => x.msg))
        const next = far.values()
        await Promise.all(Array.from({ length: PARALLEL }, async () => {
          for (const x of next) {
            if (!this.wanted.includes(x.id)) continue
            const box = await getRange(this.tx, 'files', x.msg, x.off, x.limit)
            await this.keep(x.id, box.slice(0, this.file(x.id)?.th ?? 0)).catch((e) => { if (!(e instanceof CannotOpen)) throw e; this.none.add(x.id) })
          }
        }))
        this.wanted = this.wanted.filter(id => !ids.includes(id))
      }
    } catch { this.wanted = [] /* no connection: asked again when the list is drawn next time */ } finally { this.working = false }
  }
  private async fromDisk(id: string): Promise<boolean> {
    const box = await this.local.get<Bytes>(KEY + id).catch(() => undefined)
    return box !== undefined && this.show(id, box).then(() => true, () => false)
  }
  private async show(id: string, box: Bytes) {
    const b = await unseal(this.keys.meta, thumbLabel(id), box)
    const url = `data:image/${b[0] === 0xff ? 'jpeg' : 'webp'};base64,${b64(b)}`
    this.none.delete(id)
    this.memory.set(id, url)
    if (this.memory.size > IN_MEMORY) this.memory.delete(this.memory.keys().next().value!)
    this.onReady(id, url)
  }
  /** A sealed picture, from Telegram or from an upload that just finished. */
  async keep(id: string, box: Bytes) {
    await this.show(id, box)
    await this.local.set(KEY + id, box).catch(() => {}) // the disk may be full, that is not worth an error
  }
  /** Made here from a file that came without one. Stays on this PC. */
  async add(id: string, picture: Bytes) { await this.keep(id, await seal(this.keys.meta, thumbLabel(id), picture)) }
  has(id: string) { return this.memory.has(id) || !!this.file(id)?.th }
  /** Pictures of files that no longer exist. */
  async sweep() { for (const k of await this.local.keys(KEY)) if (!this.file(k.slice(KEY.length))) await this.local.del(k) }
  async forget(ids: string[]) { for (const id of ids) { this.memory.delete(id); await this.local.del(KEY + id) } }
}
