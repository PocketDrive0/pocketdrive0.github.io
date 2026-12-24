// Looking at files without saving them: pictures, PDF, video, sound. One window, with "previous" and "next".
import type { Drive } from '../drive.ts'
import { kindOf } from '../kind.ts'
import type { Kid } from './dom.ts'
import { button, h, iconButton, num } from './dom.ts'
import { explain } from './login.ts'
import { docView } from './docview.ts'
import { Pictures } from './image.ts'
import type { Doc } from '../preview/doc.ts'
import { player } from './player.ts'

/** What one kind of file puts into the window. */
export interface Shown {
  /** Its own buttons for the top line. */
  tools?: Kid[]
  /** Returns true when it used the key. */
  key?(e: KeyboardEvent): boolean
  close(): void
}
export interface Stage {
  el: HTMLElement
  /** One line over the picture. Empty text removes it. */
  say(text: string, bad?: boolean): void
  /** Say that it cannot be shown here, and offer to save it. */
  cannot(text: string): void
  next(step: 1 | -1): void
  /** Hide everything except the content, while a video plays. */
  calm(on: boolean): void
}

export function fullscreen(el: HTMLElement) {
  if (document.fullscreenElement) return void document.exitFullscreen()
  const video = el.querySelector('video') as (HTMLVideoElement & { webkitEnterFullscreen?(): void }) | null
  if (!el.requestFullscreen) return video?.webkitEnterFullscreen?.() // iPhone: only the video itself can
  void el.requestFullscreen().then(() => {
    if (video && video.videoWidth > video.videoHeight) return (screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> }).lock?.('landscape')
  }).catch(() => {})
}

export function view(drive: Drive, ids: string[], id: string, download: (id: string) => void, save: (d: Doc) => void, seen: (id: string) => void, done: () => void) {
  const item = (k: string) => drive.tree.items.get(k)
  const can = (k: string) => { const x = item(k); return !!x?.f && !drive.tree.inBin(k) }
  let now: Shown | undefined, turn = 0
  const pictures = new Pictures(drive)
  const title = h('h2'), count = h('small'), tools = h('div', { class: 'own' }), note = h('div', { class: 'note', role: 'status', hidden: true })
  const content = h('div', { class: 'content' })
  const back = iconButton('Previous', 'chevron', () => go(-1), 'side back'), on = iconButton('Next', 'chevron', () => go(1), 'side on')
  const stage = h('div', { class: 'stage' }, content, note, back, on)
  const d = h('dialog', { class: 'viewer' }, h('header', {}, title, count, tools,
    iconButton('Download', 'download', () => { download(id); st.say('Downloading, you will find it in the Downloads of your browser.'); setTimeout(() => { if (/^Downloading/.test(note.textContent)) st.say('') }, 4000) }),
    iconButton('Full screen', 'full', () => fullscreen(stage)), iconButton('Close', 'close', () => d.close())), stage)

  const st: Stage = {
    el: content,
    say(text, bad = false) { note.replaceChildren(text); note.hidden = !text; note.classList.toggle('bad', bad) },
    cannot(text) {
      note.replaceChildren(h('p', {}, text), button('Download', 'download', () => download(id)))
      note.hidden = false
      note.classList.add('bad')
    },
    next: step => go(step),
    calm: on => d.classList.toggle('calm', on),
  }
  /** The nearest file in this direction that can be shown. The list may have changed meanwhile on another device. */
  const beside = (step: 1 | -1) => { for (let i = ids.indexOf(id) + step; i >= 0 && i < ids.length; i += step) if (can(ids[i])) return ids[i]; return undefined }
  function go(step: 1 | -1) { const k = beside(step); if (k) show(k) }
  function show(k: string) {
    const mine = ++turn, x = item(k)!, kind = kindOf(x.n, x.f!.mime)
    now?.close()
    now = undefined
    id = k
    content.replaceChildren()
    st.say('')
    st.calm(false)
    title.textContent = x.n
    d.setAttribute('aria-label', x.n)
    d.dataset.kind = kind
    const all = ids.filter(can)
    count.textContent = all.length > 1 ? `${num(all.indexOf(id) + 1)} / ${num(all.length)}` : ''
    back.hidden = !beside(-1)
    on.hidden = !beside(1)
    seen(id)
    const put = (s: Shown) => { if (mine !== turn || !d.open) return s.close(); now = s; tools.replaceChildren(...(s.tools ?? []).filter((t): t is Node | string => !!t)) }
    tools.replaceChildren()
    if (kind === 'image' || kind === 'picture') put(pictures.show(id, st, [beside(1), beside(-1)]))
    else {
      pictures.drop()
      if (kind === 'pdf') {
        st.say('Loading...')
        import('./pdfview.ts').then(m => { if (mine === turn && d.open) put(m.pdfOf(drive, k, st)) }, e => { if (mine === turn) st.say(explain(e), true) })
      } else if (kind === 'video' || kind === 'audio') put(player(drive, k, st))
      else put(docView(drive, k, st, save))
    }
    // The keys belong to the content, unless somebody is going through the files with the side buttons.
    const focused = document.activeElement as HTMLElement | null
    if (!focused?.classList.contains('side') || focused.hidden) stage.focus()
  }

  stage.tabIndex = -1
  const quit = new AbortController()
  // On the document: after a click on something that disappears, no element has the focus.
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || document.querySelectorAll('dialog[open]').length > 1) return
    const typing = (e.target as Element).matches('.line, select, input[type=password]')
    if (e.ctrlKey && e.key.toLowerCase() !== 'f') return
    if (now?.key?.(e)) { e.preventDefault(); return }
    if (typing || e.altKey || e.metaKey) return
    if (e.key === 'ArrowRight' || e.key === 'PageDown') go(1)
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1)
    else if (e.key.toLowerCase() === 'f') fullscreen(stage)
    else return
    e.preventDefault()
  }, { signal: quit.signal })
  d.addEventListener('close', () => {
    turn++
    quit.abort()
    if (document.fullscreenElement) void document.exitFullscreen()
    now?.close()
    pictures.drop()
    d.remove()
    done()
  })
  document.body.append(d)
  d.showModal()
  show(id)
}
