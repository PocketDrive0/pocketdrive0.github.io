// What a person does with the page: clicks, keys, drags, drops. Shared by the local and the live tests.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { sleep, until } from './browser.mjs'

export const sha = f => createHash('sha256').update(typeof f === 'string' ? fs.readFileSync(f) : f).digest('hex')
export const files = p => p.js(`[...window.pdTest.drive.tree.items.values()].filter(x=>x.f).length`)
export const list = p => p.js(`window.pdTest.view.ids.map(i=>window.pdTest.drive.tree.items.get(i).n)`)
export const quiet = (p, ms = 60000) => until(() => p.js('!window.pdTest.queue.busy'), ms)
/** Scroll there like a person would, then say where it is on the screen. */
export const spot = async (p, name) => {
  await p.js(`(()=>{const v=window.pdTest.view,t=window.pdTest.drive.tree,id=v.ids.find(i=>t.items.get(i).n===${JSON.stringify(name)});if(!id)throw new Error('not in the list: '+${JSON.stringify(name)});v.reveal(id)})()`)
  await sleep(60)
  return p.js(`(()=>{const t=window.pdTest.drive.tree,r=[...document.querySelectorAll('.row')].find(r=>t.items.get(r.dataset.id)?.n===${JSON.stringify(name)});const b=r.querySelector('.n').getBoundingClientRect(),x=b.x+Math.min(20,b.width/2),y=b.y+b.height/2;if(!r.contains(document.elementFromPoint(x,y)))throw new Error('covered by '+document.elementFromPoint(x,y)?.className);return {x,y,id:r.dataset.id}})()`)
}
export const mouse = (p, type, at, more = {}) => p.call('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1, ...more })
export const clickRow = async (p, name, { mod = 0, count = 1, button = 'left' } = {}) => {
  const at = await spot(p, name)
  for (let i = 1; i <= count; i++) { await mouse(p, 'mousePressed', at, { modifiers: mod, clickCount: i, button }); await mouse(p, 'mouseReleased', at, { modifiers: mod, clickCount: i, button }) }
  await sleep(120)
}
export const key = async (p, k, mod = 0, code = {}) => { for (const type of ['keyDown', 'keyUp']) await p.call('Input.dispatchKeyEvent', { type, key: k, code: code.code ?? k, windowsVirtualKeyCode: code.n ?? { Enter: 13, Escape: 27, Delete: 46, ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36, F2: 113, a: 65, Backspace: 8 }[k] ?? 0, modifiers: mod, ...(k === 'Enter' && type === 'keyDown' && { text: '\r' }) }); await sleep(90) }
export const say = (p, re, ms) => until(async () => re.test(await p.text()), ms)
/** A real mouse drag. */
export async function drag(p, from, to) {
  await p.call('Input.setInterceptDrags', { enabled: true })
  const got = new Promise((r) => { p.onDrag = r })
  await mouse(p, 'mousePressed', from)
  await mouse(p, 'mouseMoved', { x: from.x + 12, y: from.y + 6 }, { buttons: 1 })
  const data = await Promise.race([got, sleep(4000)])
  if (!data) throw new Error('drag did not start')
  for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) { await p.call('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data }); await sleep(40) }
  await mouse(p, 'mouseReleased', to)
  await p.call('Input.setInterceptDrags', { enabled: false })
  await sleep(300)
}
export const dropFiles = async (p, at, paths) => {
  const data = { items: [], files: paths.map(f => path.resolve(f)), dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'dragOver']) { await p.call('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data }); await sleep(60) }
  const hint = await p.js(`document.getElementById('drop-hint').hidden?'':document.getElementById('drop-hint').textContent`)
  await p.call('Input.dispatchDragEvent', { type: 'drop', x: at.x, y: at.y, data })
  return hint
}
export const landed = async (dir, name, ms = 40000) => { const f = path.join(dir, name); return await until(() => fs.existsSync(f) && !fs.existsSync(`${f}.crdownload`), ms) ? f : undefined }
export const banner = p => p.js(`!document.getElementById('offline').hidden`)
/** Does any file of the browser profile contain one of these texts, as UTF-8 or UTF-16? */
export function onDisk(dir, words) {
  const hits = new Set(), needles = words.flatMap(([n, w]) => [[n, Buffer.from(w, 'utf8')], [n, Buffer.from(w, 'utf16le')]])
  let n = 0
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else try { const b = fs.readFileSync(f); n++; for (const [k, x] of needles) if (b.includes(x)) hits.add(`${k} in ${path.relative(dir, f)}`) } catch { /* locked */ } } }
  walk(dir)
  return { n, hits: [...hits] }
}
export const rnd = (dir, name, size) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, randomBytes(size)); return f }
export const stored = p => p.js(`new Promise(r=>{const q=indexedDB.open('pocketdrive');q.onsuccess=()=>{const g=q.result.transaction('kv').objectStore('kv').getAllKeys();g.onsuccess=()=>r(g.result)}})`)

