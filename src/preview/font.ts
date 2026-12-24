// Fonts: how the letters look.
import { h } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, whole } from './doc.ts'

let n = 0
export const font: Preview = async (d, box) => {
  const name = `preview-${++n}`, face = new FontFace(name, await whole(d))
  try { await face.load() } catch { throw new CannotShow('This font is damaged.') }
  document.fonts.add(face)
  const show = (s: string, size: number) => { const p = h('p', {}, s); p.style.fontFamily = `"${name}"`; p.style.fontSize = `${size}px`; return p }
  box.append(h('article', { class: 'prose font' }, show('AaBbCc 0123456789', 64), show('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 30), show('abcdefghijklmnopqrstuvwxyz', 30), show('The quick brown fox jumps over the lazy dog.', 24), show('আমার সোনার বাংলা, আমি তোমায় ভালোবাসি।', 28), show('The quick brown fox jumps over the lazy dog. !?&@#%()[]{}+-*/=', 15)))
  return () => { document.fonts.delete(face) }
}
