// What every preview works with: a file in the drive, or one inside an archive.
import type { Bytes } from '../crypto.ts'
import type { Kid } from '../ui/dom.ts'

export interface Doc { name: string, type: string, size: number, range(begin: number, end: number): Promise<Bytes> }
export interface Ui {
  /** Buttons for the line above. */
  tools(...list: Kid[]): void
  open(d: Doc): void
  save(d: Doc): void
  password(retry: boolean, what: string): Promise<string | undefined>
}
/** Fills the box. Resolves to what has to happen when it is closed. */
export type Preview = (d: Doc, box: HTMLElement, ui: Ui) => Promise<void | (() => void)>
/** A reason that the reader can understand. */
export class CannotShow extends Error {}

export const whole = (d: Doc) => d.range(0, d.size)
export const fromBytes = (name: string, b: Bytes, type = ''): Doc => ({ name, type, size: b.length, range: async (x, y) => b.slice(x, y) })
export const starts = (b: Uint8Array, s: string) => [...s].every((c, i) => b[i] === c.charCodeAt(0))
/** The old Office container. A new Office file that looks like this is locked with a password. */
export const isOldOffice = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0
export const LOCKED = 'This file is locked with a password. Download it and open it on your PC.'

export function decodeText(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { /* an older encoding, slightly damaged, or cut in the middle of a letter */ }
  const loose = new TextDecoder('utf-8').decode(b), bad = loose.split('\ufffd').length - 1, good = loose.match(/[\u0080-\ufffc]/g)?.length ?? 0
  return good > bad ? loose : new TextDecoder('windows-1252').decode(b)
}
/** Does it look like something to read? Used for files whose name says nothing. */
export function isText(b: Uint8Array): boolean {
  if (!b.length) return true
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return true
  let odd = 0
  for (const x of b) { if (x === 0) return false; if (x < 9 || (x > 13 && x < 32 && x !== 27)) odd++ }
  if (odd > b.length / 100) return false
  const s = new TextDecoder('utf-8').decode(b)
  return s.split('\ufffd').length - 1 <= 2 + s.length / 50
}
