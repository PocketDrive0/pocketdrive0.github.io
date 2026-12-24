// Spreadsheets: Excel old and new, LibreOffice, CSV. Only the visible rows exist in the page.
import { extOf } from '../kind.ts'
import { h, many } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, decodeText, whole } from './doc.ts'
import type { Sheet } from './sheet-worker.ts'

const H = 26
const letters = (n: number): string => (n >= 26 ? letters(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + n % 26)
export const sheet: Preview = async (d, box, ui) => {
  const w = new Worker(new URL('./sheet-worker.ts', import.meta.url), { type: 'module' })
  const ask = <T>(m: unknown) => new Promise<T>((ok, no) => {
    w.onmessage = (e) => { if (e.data.error) no(new CannotShow(/password/i.test(e.data.error) ? 'This spreadsheet is locked with a password. Download it and open it on your PC.' : 'This spreadsheet is damaged, or not a real spreadsheet.')); else ok(e.data as T) }
    w.onerror = () => no(new CannotShow('This spreadsheet could not be read.'))
    w.postMessage(m)
  })
  try {
    const b = await whole(d), csv = /^(csv|tsv)$/.test(extOf(d.name))
    const { names, hidden } = await ask<{ names: string[], hidden: boolean[] }>(csv ? { text: decodeText(b) } : { open: b })
    const about = h('small'), grid = h('div', { class: 'grid', tabindex: 0 }), head = h('div', { class: 'grid-head' }), space = h('div', { class: 'grid-space' })
    grid.append(head, space)
    let now: Sheet | undefined, at: number[] = [], drawn = new Map<number, HTMLElement>()
    const draw = () => {
      if (!now) return
      const top = Math.max(0, Math.floor(grid.scrollTop / H) - 10), end = Math.min(now.rows.length, Math.ceil((grid.scrollTop + grid.clientHeight) / H) + 10), keep = new Map<number, HTMLElement>()
      for (let r = top; r < end; r++) {
        let el = drawn.get(r)
        if (!el) {
          el = h('div', { class: 'grid-row' }, h('span', { class: 'grid-no' }, String(r + 1)))
          el.style.transform = `translateY(${r * H}px)`
          const covered = now.merges.filter(m => r >= m[0] && r <= m[2])
          now.rows[r].forEach((x, c) => {
            const s = typeof x === 'string' ? x : x[0]
            const m = covered.find(k => c >= k[1] && c <= k[3])
            if (!s || (m && (m[0] !== r || m[1] !== c))) return
            const cell = h('span', { class: typeof x === 'string' ? '' : 'n', title: s.length > 12 ? s : undefined }, s)
            cell.style.left = `${at[c]}px`
            cell.style.width = `${(at[(m ? Math.min(m[3], at.length - 2) : c) + 1]) - at[c]}px`
            el!.append(cell)
          })
          space.append(el)
        }
        keep.set(r, el)
      }
      for (const [r, el] of drawn) if (!keep.has(r)) el.remove()
      drawn = keep
    }
    const show = async (i: number) => {
      for (const [k, t] of [...tabs.children].entries()) t.setAttribute('aria-selected', String(k === i))
      const { sheet: s } = await ask<{ sheet: Sheet }>({ sheet: i })
      now = s
      for (const el of drawn.values()) el.remove()
      drawn.clear()
      // Width as saved in the file, otherwise from the first rows.
      const wide = Math.max(s.cols.length, ...s.rows.slice(0, 200).map(r => r.length))
      at = [52]
      for (let c = 0; c < wide; c++) at.push(at[c] + (s.cols[c] || Math.min(320, Math.max(64, ...s.rows.slice(0, 100).map(r => { const x = r[c]; return ((typeof x === 'string' ? x : x?.[0]) ?? '').length * 7.4 + 18 })))))
      head.replaceChildren(h('span', { class: 'grid-no' }), ...at.slice(0, -1).map((x, c) => { const e = h('span', {}, letters(c)); e.style.left = `${x}px`; e.style.width = `${at[c + 1] - x}px`; return e }))
      head.style.width = space.style.width = `${at.at(-1)}px`
      space.style.height = `${s.rows.length * H}px`
      about.textContent = s.rows.length ? `${many(s.rows.length, 'row')}, ${many(wide, 'column')}${s.cut ? ' (the rest is not shown)' : ''}` : 'Empty sheet'
      grid.scrollTo(0, 0)
      draw()
    }
    const tabs = h('div', { class: 'tabs', role: 'tablist', hidden: names.length < 2 }, ...names.map((n, i) => h('button', { type: 'button', role: 'tab', hidden: hidden[i], onclick: () => void show(i) }, n)))
    box.classList.add('fixed')
    box.append(grid, tabs)
    let frame = 0
    grid.addEventListener('scroll', () => { frame ||= requestAnimationFrame(() => { frame = 0; draw() }) }, { passive: true })
    const watch = new ResizeObserver(draw)
    watch.observe(grid)
    ui.tools(about)
    await show(Math.max(0, hidden.indexOf(false)))
    return () => { w.terminate(); watch.disconnect() }
  } catch (e) { w.terminate(); throw e }
}
