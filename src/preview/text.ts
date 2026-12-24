// Text and program code, with colours for the common languages.
import type { LanguageFn } from 'highlight.js'
import hljs from 'highlight.js/lib/common'
import latex from 'highlight.js/lib/languages/latex'
import matlab from 'highlight.js/lib/languages/matlab'
import powershell from 'highlight.js/lib/languages/powershell'
import verilog from 'highlight.js/lib/languages/verilog'
import vhdl from 'highlight.js/lib/languages/vhdl'
import { extOf } from '../kind.ts'
import { h, iconButton, size } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { decodeText } from './doc.ts'

for (const [n, f] of Object.entries({ latex, matlab, powershell, verilog, vhdl }) as [string, LanguageFn][]) hljs.registerLanguage(n, f)
const LANGUAGE: Record<string, string> = { m: 'matlab', tex: 'latex', sty: 'latex', cls: 'latex', bib: 'latex', ps1: 'powershell', psm1: 'powershell', bat: 'shell', cmd: 'shell', v: 'verilog', sv: 'verilog', vh: 'verilog', vhd: 'vhdl', jsonl: 'json', geojson: 'json', ino: 'cpp', drawio: 'xml', vue: 'xml', svelte: 'xml' }
const MOST = 2_000_000, COLOURED = 300_000

/** The library puts its own marks around the text and escapes everything else. */
export function code(text: string, language: string): HTMLElement {
  const el = h('code')
  if (text.length <= COLOURED && hljs.getLanguage(language)) el.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value
  else el.textContent = text
  return el
}
export const text: Preview = async (d, box, ui) => {
  let s = decodeText(await d.range(0, Math.min(d.size, MOST))).replace(/^\ufeff/, '')
  const e = extOf(d.name)
  if (/json$/.test(e) && d.size < COLOURED && !s.trim().includes('\n')) try { s = JSON.stringify(JSON.parse(s), null, 2) } catch { /* shown as it is */ }
  const pre = h('pre', { class: 'code', tabindex: 0 }, code(s, LANGUAGE[e] ?? e))
  if (d.size > MOST) box.append(h('p', { class: 'strip' }, `This is the first ${size(MOST)} of ${size(d.size)}. Download the file to see all of it.`))
  box.append(pre)
  ui.tools(iconButton('Wrap long lines', 'wrap', () => pre.classList.toggle('wrap')))
  if (!LANGUAGE[e] && !hljs.getLanguage(e)) pre.classList.add('wrap')
}
