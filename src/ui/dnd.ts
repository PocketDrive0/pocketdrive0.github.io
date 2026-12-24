// Dragging: files and folders from the PC, and items inside the drive.
import type { Drive } from '../drive.ts'
import { ROOT } from '../tree.ts'
import type { Browse } from './browse.ts'
import { h, many, toast } from './dom.ts'
import type { Found } from './pick.ts'
import { fromDrop } from './pick.ts'

export function dragging(drive: Drive, view: Browse, upload: (f: Found, parent: string) => void) {
  let own: string[] | undefined, over: Element | undefined
  const hint = h('div', { id: 'drop-hint', hidden: true, 'aria-hidden': 'true' })
  document.body.append(hint)
  const mark = (el?: Element) => { if (over !== el) { over?.classList.remove('over'); el?.classList.add('over'); over = el } }
  const done = () => { mark(); hint.hidden = true; document.body.classList.remove('dropping') }
  const outside = (e: DragEvent) => e.dataTransfer!.types.includes('Files')

  /** Where it would land, or nothing if it cannot go there. */
  function target(e: DragEvent): { id: string, el: Element } | undefined {
    if (document.querySelector('dialog[open]')) return undefined
    const el = (e.target as Element).closest?.('[data-drop]') as HTMLElement | null
    if (el) {
      const id = el.dataset.drop!
      if (own) return id === 'bin' || own.every(k => !drive.tree.within(id, k)) ? { id, el } : undefined
      return id === 'bin' ? undefined : { id, el }
    }
    return own ? undefined : { id: view.dir ?? ROOT, el: view.el }
  }
  document.addEventListener('dragstart', (e) => {
    const id = (e.target as HTMLElement).closest?.('.row')?.getAttribute('data-id')
    if (!id || view.view.k === 'bin') return
    if (!view.sel.has(id)) view.pick([id], id)
    own = [...view.sel]
    e.dataTransfer!.effectAllowed = 'move'
    e.dataTransfer!.setData('text/plain', '')
    const ghost = h('div', { class: 'ghost' }, own.length === 1 ? drive.tree.items.get(id)!.n : many(own.length, 'item'))
    document.body.append(ghost)
    e.dataTransfer!.setDragImage(ghost, -8, -8)
    setTimeout(() => ghost.remove())
  })
  document.addEventListener('dragend', () => { own = undefined; done() })
  document.addEventListener('dragover', (e) => {
    if (!own && !outside(e)) return
    e.preventDefault() // otherwise the browser opens a dropped file in this tab
    const t = target(e)
    e.dataTransfer!.dropEffect = t ? (own ? 'move' : 'copy') : 'none'
    mark(t?.el)
    if (!own) {
      document.body.classList.add('dropping')
      hint.hidden = !t
      if (t) hint.textContent = `Drop to upload to: ${t.id === ROOT ? 'My Drive' : drive.tree.items.get(t.id)?.n ?? ''}`
    }
  })
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) done() })
  document.addEventListener('drop', (e) => {
    if (!own && !outside(e)) return
    e.preventDefault()
    const t = target(e), ids = own
    own = undefined
    done()
    if (!t) return
    if (ids) { if (t.id === 'bin') void view.trash(ids); else void view.move(ids, t.id); return }
    fromDrop(e.dataTransfer!).then(f => upload(f, t.id), () => toast('The files could not be read'))
  })
}
