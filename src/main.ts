import './style.css'
import { Drive } from './drive.ts'
import type { Local } from './local.ts'
import { browserLocal, memoryLocal } from './local.ts'
import type { Doc } from './preview/doc.ts'
import { whole } from './preview/doc.ts'
import { Queue } from './queue.ts'
import { save, saving } from './save.ts'
import { startWorker } from './stream.ts'
import { allChats, errText, findChannels } from './telegram.ts'
import { ROOT } from './tree.ts'
import { guard } from './trusted.ts'
import type { View } from './ui/browse.ts'
import { Browse } from './ui/browse.ts'
import { dragging } from './ui/dnd.ts'
import { button, confirmBox, h, icon, iconButton, line, many, menu, num, size, toast } from './ui/dom.ts'
import type { Session } from './ui/login.ts'
import { explain, signIn } from './ui/login.ts'
import type { Found } from './ui/pick.ts'
import { fromInput, uploadFound } from './ui/pick.ts'
import { playing } from './ui/player.ts'
import { lockAfter, settings } from './ui/settings.ts'
import { Transfers } from './ui/transfers.ts'
import { view as show } from './ui/viewer.ts'
import { forgetVault, removeOldPlainLogin } from './vault.ts'
import { safeName, writeZip, zipSize } from './zip.ts'
import type { ZipEntry } from './zip.ts'

const root = document.getElementById('app')!

// Shown while Telegram cannot be reached, so waiting never looks like a frozen page.
const offline = h('div', { id: 'offline', role: 'alert', hidden: true }, 'No internet, or Telegram cannot be reached. You do not need to do anything, it continues by itself when the connection is back.')
let offTimer: ReturnType<typeof setTimeout> | undefined
function onLine(up: boolean) {
  if (up) {
    clearTimeout(offTimer)
    offTimer = undefined
    offline.hidden = true
  } else offTimer ??= setTimeout(() => { offline.hidden = false }, 3000) // short gaps are normal and not worth a message
}

function openDrive(s: Session) {
  const { drive, tx } = s
  const queue = new Queue(drive, explain), transfers = new Transfers(drive, queue)
  let leaving = false

  // ---------- downloads ----------
  function entries(ids: string[]): ZipEntry[] {
    const out: ZipEntry[] = []
    const add = (list: string[], base: string) => {
      const taken = new Set<string>()
      for (const id of list) {
        const x = drive.tree.items.get(id)!
        let name = safeName(x.n)
        for (let i = 1; taken.has(name.toLowerCase()); i++) name = safeName(x.n).replace(/(\.[^.]*)?$/, ` (${i})$1`)
        taken.add(name.toLowerCase())
        if (x.f) out.push({ path: base + name, size: x.f.size, at: x.f.mt ?? x.at, read: (sink, signal) => drive.download(id, sink, { signal }) })
        else { out.push({ path: `${base}${name}/`, size: 0, at: x.at }); add(drive.tree.list(id), `${base}${name}/`) }
      }
    }
    add(ids, '')
    return out
  }
  async function download(ids: string[]) {
    try { await startWorker() } catch (e) { return toast(errText(e)) }
    const one = ids.length === 1 ? drive.tree.items.get(ids[0]) : undefined
    if (one?.f) return void save(safeName(one.n), one.f.size, (sink, signal) => drive.download(ids[0], sink, { signal }), transfers.saved, explain)
    const list = entries(ids)
    if (!list.some(e => e.read)) return toast('There is nothing to download in here')
    save(`${one ? safeName(one.n) : 'PocketDrive'}.zip`, zipSize(list), (sink, signal) => writeZip(list, sink, signal), transfers.saved, explain)
  }

  /** One file from inside an archive. */
  const saveInner = (d: Doc) => void startWorker().then(() => save(safeName(d.name), d.size, async sink => sink(await whole(d)), transfers.saved, explain), e => toast(errText(e)))

  // ---------- the page ----------
  const files = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { put(fromInput(files.files!)); files.value = '' } })
  const folder = h('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: '', onchange: () => { put(fromInput(folder.files!)); folder.value = '' } })
  const put = (f: Found, parent = view.dir ?? ROOT) => void uploadFound(drive, queue, f, parent).catch(e => toast(`Failed: ${explain(e)}`))
  const view = new Browse(drive, { download: ids => void download(ids), show: (id, ids) => show(drive, ids, id, k => void download([k]), saveInner, k => view.follow(k), () => view.focus()), tiles: on => void s.local.set('tiles', on), pickFiles: () => files.click(), pickFolder: () => folder.click() })

  const newButton = button('New', 'plus', () => {
    const r = newButton.getBoundingClientRect()
    menu([{ label: 'New folder', icon: 'newFolder', run: () => { if (!view.dir) view.go({ k: 'dir', id: ROOT }); void view.newFolder() } }, { label: 'Upload files', icon: 'upload', run: () => files.click() }, { label: 'Folder upload', icon: 'upload', run: () => folder.click() }], r.left, r.bottom + 4)
  }, 'go new')
  const place = (label: string, i: Parameters<typeof icon>[0], v: View, drop?: string) => h('button', { type: 'button', class: 'place', 'data-k': v.k, 'data-drop': drop, onclick: () => { stopSearch(); view.go(v) } }, icon(i), h('span', {}, label))
  const places = h('nav', { class: 'places', 'aria-label': 'Places' }, place('My Drive', 'drive', { k: 'dir', id: ROOT }, ROOT), place('Recent', 'clock', { k: 'recent' }), place('Trash', 'trash', { k: 'bin' }, 'bin'))
  const used = h('p', { class: 'used' })
  let typing: ReturnType<typeof setTimeout> | undefined, before: View = view.view
  const search = line('Search by name', { hint: 'Search by name', role: 'searchbox', onEnter: () => {}, onInput: () => {
    clear.hidden = !search.value
    clearTimeout(typing)
    typing = setTimeout(() => {
      const q = search.value.trim()
      if (view.view.k !== 'find') before = view.view
      view.go(q ? { k: 'find', q } : before)
    }, 120)
  } })

  const clear = iconButton('Clear search', 'close', () => { stopSearch(); view.go(before) })
  const stopSearch = () => { clearTimeout(typing); search.value = ''; clear.hidden = true }
  clear.hidden = true
  search.el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { stopSearch(); view.go(before) } })

  async function logout() {
    if ((queue.busy || saving().length) && !await confirmBox('Work is still in progress', ['Logging out stops the running uploads and downloads.'], 'Log out', true)) return
    leaving = true
    queue.stopAll()
    saving().forEach(x => x.cancel())
    drive.close()
    await forgetVault(s.local)
    await Drive.forgetLocal(s.local)
    await tx.logout().catch(() => {})
    for (const k of await s.local.keys('')) await s.local.del(k) // settings too, and whatever was still being written
    location.reload()
  }
  async function lock() {
    if ((queue.busy || saving().length) && !await confirmBox('Work is still in progress', ['Locking stops the running uploads and downloads. Uploads can be continued later from where they stopped.'], 'Lock', true)) return
    leaving = true
    location.reload() // the surest way to clear every key from memory
  }
  const openSettings = () => settings(s, { lock: () => void lock(), logout: () => void logout(), lockChanged: (n) => { limit = n } })

  root.replaceChildren(h('div', { id: 'shell' },
    h('header', { id: 'top' }, h('p', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('span', {}, 'PocketDrive')), h('div', { class: 'search', onclick: (e: Event) => { if (!(e.target as Element).closest('button')) search.focus() } }, icon('search'), search.el, clear),
      h('div', { class: 'right' }, s.guest ? button('Done, log out', 'logout', () => void logout(), 'leave') : iconButton('Lock', 'lock', () => void lock()), iconButton('Settings', 'settings', openSettings))),
    h('div', { id: 'side' }, newButton, places, used), h('div', { id: 'center' }, offline, view.el), files, folder), transfers.el)
  dragging(drive, view, put)

  // the browser's own back button moves between folders
  const hash = (v: View) => v.k === 'dir' ? (v.id === ROOT ? '#/' : `#/f/${v.id}`) : v.k === 'find' ? undefined : `#/${v.k}`
  view.onView = () => {
    const to = hash(view.view)
    if (to && (location.hash || '#/') !== to) history.pushState(null, '', to)
    for (const b of places.children) b.setAttribute('aria-current', String((b as HTMLElement).dataset.k === view.view.k && (view.view.k !== 'dir' || view.view.id === ROOT)))
  }
  const fromHash = () => {
    const m = /^#\/(?:f\/([0-9a-f]{16})|(recent|bin))?$/.exec(location.hash)
    stopSearch()
    view.go(m?.[1] ? { k: 'dir', id: m[1] } : m?.[2] ? { k: m[2] as 'recent' | 'bin' } : { k: 'dir', id: ROOT })
  }
  addEventListener('popstate', fromHash)

  let pending = false
  const changed = () => {
    if (pending) return
    pending = true
    requestAnimationFrame(() => {
      pending = false
      view.refresh()
      used.textContent = `Total ${size([...drive.tree.items.values()].reduce((n, x) => n + (x.f?.size ?? 0), 0))}`
    })
  }
  drive.onChange = changed
  // Everything on Telegram is encrypted, but a stranger in the storage channel could see that it exists, and perhaps delete it.
  void tx.outsiders().then((n) => { if (n) view.el.before(h('div', { id: 'strangers', role: 'alert' }, `Your storage on Telegram is not only yours: ${n === Infinity ? 'one of its two channels is public' : `${many(n, 'other person')} can reach it`}. The files stay encrypted, but they could be deleted. Open "PocketDrive Files" and "PocketDrive Index" in Telegram and remove everybody else.`)) }, () => {})
  drive.thumbs.onReady = (id, url) => view.picture(id, url)
  void s.local.get<boolean>('tiles').then((on) => { if (on) view.setTiles(true) })
  drive.onNewPassword = () => { leaving = true; void confirmBox('Password changed', ['The Drive password was changed on another PC. Open the drive again here with the new password.'], 'OK').then(() => location.reload()) }
  // Live messages arrive at once. This is the safety net for anything the connection missed.
  setInterval(() => void drive.refresh().catch(() => {}), 15_000)
  fromHash()
  changed()

  addEventListener('beforeunload', (e) => { if (!leaving && (queue.busy || saving().length)) e.preventDefault() })
  addEventListener('keydown', (e) => {
    if (e.key === '/' && !(e.target as Element).matches('input, select, .line') && !document.querySelector('dialog[open]')) { e.preventDefault(); search.focus() }
  })

  // ---------- lock by itself ----------
  let last = Date.now(), limit = 15, warned: HTMLElement | undefined
  void lockAfter(s).then((n) => { limit = n })
  for (const k of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) addEventListener(k, () => { last = Date.now(); warned?.remove(); warned = undefined }, { passive: true, capture: true })
  setInterval(() => {
    if (queue.busy || saving().length || playing()) last = Date.now() // never in the middle of something
    const left = limit * 60_000 - (Date.now() - last) // clock time, so it also counts while the PC sleeps
    if (!limit) return
    if (left <= 0) { leaving = true; void (s.guest ? logout() : Promise.resolve(location.reload())) } else if (left < 30_000 && !warned) warned = toast(`PocketDrive will ${s.guest ? 'log out' : 'lock'} in ${num(Math.ceil(left / 1000))} seconds`, { label: 'I am here', run: () => { last = Date.now() } }, 30_000)
  }, 1000)

  // Hook for the automated tests. Removed from the normal build.
  if (import.meta.env.VITE_AUTO || import.meta.env.VITE_MOCK) Object.assign(window, { pdTest: { Drive, memoryLocal, allChats, findChannels, tx, drive, queue, saving, view, idle: (ms: number) => { last -= ms } } })
}

async function start() {
  if (window.top !== window.self) return root.replaceChildren('This page does not run inside another site') // clickjacking guard
  if (!isSecureContext) return root.replaceChildren('This page has to be opened from https or localhost')
  guard()
  // Browsers keep a page that was left for the "Back" button, with the drive still open. The next person must not find it.
  addEventListener('pagehide', (e) => { if (e.persisted) document.body.replaceChildren() })
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload() })
  const old = await removeOldPlainLogin(), disk: Local = await browserLocal()
  void startWorker().catch(() => {}) // ready by the time something is played or saved
  document.body.append(offline)
  openDrive(await signIn(root, disk, onLine, old ? 'The unencrypted login of the earlier test page was removed. Please log in once more.' : undefined))
}
start().catch(e => root.replaceChildren(h('p', { class: 'fatal' }, errText(e))))
