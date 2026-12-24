// Markdown and Jupyter notebooks.
import { h } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, decodeText, whole } from './doc.ts'
import { safeHtml, safeMarkdown } from './safe.ts'
import { code } from './text.ts'

function colour(root: ParentNode) { for (const c of root.querySelectorAll('pre > code')) { const lang = /language-([\w+#-]+)/.exec(c.className)?.[1]; c.replaceWith(code(c.textContent, lang ?? '')) } }
export const markdown: Preview = async (d, box) => {
  const page = h('article', { class: 'prose' }, safeMarkdown(decodeText(await whole(d))))
  colour(page)
  box.append(page)
}

type Text = string | string[]
interface Output { output_type: string, name?: string, text?: Text, data?: Record<string, Text>, traceback?: string[] }
interface Cell { cell_type: string, source: Text, outputs?: Output[], execution_count?: number | null }
const join = (t: Text | undefined) => Array.isArray(t) ? t.join('') : t ?? ''
export const notebook: Preview = async (d, box) => {
  let n: { cells?: Cell[], worksheets?: { cells: Cell[] }[], metadata?: { language_info?: { name?: string }, kernelspec?: { language?: string } } }
  try { n = JSON.parse(decodeText(await whole(d))) } catch { throw new CannotShow('This notebook is damaged.') }
  const lang = n.metadata?.language_info?.name ?? n.metadata?.kernelspec?.language ?? 'python'
  const out = (o: Output): Node => {
    const data = o.data ?? {}, picture = ['image/png', 'image/jpeg'].find(t => data[t])
    if (o.output_type === 'error') return h('pre', { class: 'out bad' }, (o.traceback ?? []).join('\n').replace(/\x1b\[[0-9;]*m/g, ''))
    if (picture) return h('img', { class: 'out', alt: 'Output', src: `data:${picture};base64,${join(data[picture]).replace(/\s/g, '')}` })
    if (data['text/html']) return h('div', { class: 'out prose' }, safeHtml(join(data['text/html'])))
    if (data['text/markdown']) return h('div', { class: 'out prose' }, safeMarkdown(join(data['text/markdown'])))
    return h('pre', { class: 'out' }, join(o.text ?? data['text/plain']))
  }
  const page = h('article', { class: 'prose notebook' }, ...(n.cells ?? n.worksheets?.[0]?.cells ?? []).map((c) => {
    if (c.cell_type === 'markdown') return h('section', {}, safeMarkdown(join(c.source)))
    if (c.cell_type !== 'code') return h('pre', {}, join(c.source))
    return h('section', { class: 'cell' }, h('small', {}, `[${c.execution_count ?? ' '}]`), h('pre', {}, code(join(c.source), lang)), ...(c.outputs ?? []).map(out))
  }))
  colour(page)
  box.append(page)
}
