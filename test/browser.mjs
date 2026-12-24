// Drives a real Chrome or Edge window through the DevTools protocol.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const sleep = ms => new Promise(r => setTimeout(r, ms))
const EXE = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
}

export async function open({ port, profile, url, browser = 'chrome', visible = false, keep = false, rect, preload }) {
  const args = ['--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    `--user-data-dir=${path.resolve(profile)}`, `--remote-debugging-port=${port}`]
  if (!visible) args.push('--headless=new', '--window-size=900,1400')
  if (rect) args.push(`--window-position=${rect[0]},${rect[1]}`, `--window-size=${rect[2]},${rect[3]}`)
  const proc = spawn(EXE[browser], [...args, 'about:blank'], { stdio: 'ignore', detached: keep })
  if (keep) proc.unref()
  return attach({ port, url, preload })
}

export async function attach({ port, url, preload, match = '' }) {
  let target
  for (let i = 0; i < 80 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes(match)) } catch { /* starting */ }
    if (!target) await sleep(200)
  }
  if (!target) throw new Error('browser did not start')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  const page = { downloads: [], closed: false }
  let id = 0
  const pending = new Map(), logs = []
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (pending.has(m.id)) { pending.get(m.id)(m.error ? { error: m.error } : m.result); pending.delete(m.id) }
    else if (m.method === 'Log.entryAdded' && m.params.entry.level !== 'verbose') logs.push(m.params.entry.text.slice(0, 200))
    else if (m.method === 'Input.dragIntercepted') page.onDrag?.(m.params.data)
    else if (m.method === 'Browser.downloadWillBegin') page.downloads.push(m.params.url)
    else if (m.method === 'Page.javascriptDialogOpening') void call('Page.handleJavaScriptDialog', { accept: true })
    else if (m.method === 'Runtime.exceptionThrown') logs.push(`EXCEPTION ${(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)}`)
  }
  ws.onclose = () => { page.closed = true; for (const r of pending.values()) r({ error: { message: 'the window was closed' } }) }
  const call = (method, params = {}) => new Promise((r) => { if (page.closed) return r({ error: { message: 'the window was closed' } }); pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  for (const d of ['Log', 'Runtime', 'Page', 'DOM']) await call(`${d}.enable`)
  // A page in the background postpones loading video, which would look like a hang.
  await call('Page.bringToFront')
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  if (preload) await call('Page.addScriptToEvaluateOnNewDocument', { source: preload })
  if (url) { await call('Page.navigate', { url }); await sleep(900) }

  /** `strict`: the page's own rules also hold for this code. Normally the test tool may use eval where the page may not. */
  const js = async (x, strict = false) => {
    const r = await call('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, userGesture: true, allowUnsafeEvalBlockedByCSP: !strict })
    if (!r || r.error || r.exceptionDetails) throw new Error(r?.error?.message ?? r?.exceptionDetails?.exception?.description ?? 'script failed')
    return r.result.value
  }
  /** Try until the page is ready for it, up to 12 seconds. */
  const patient = async (what, x) => {
    for (let i = 0; ; i++) {
      if (await js(x).catch(() => false)) return
      if (i >= 60) throw new Error(`${what} not found. Page: ${await js(`JSON.stringify({at:location.href,ready:document.readyState,cards:[...document.querySelectorAll('h1,h2')].filter(h=>h.offsetParent).map(h=>h.textContent),status:[...document.querySelectorAll('.status,.toast')].map(s=>s.textContent).filter(Boolean),body:document.body?.innerText.length,dialog:!!document.querySelector('dialog[open]')})`).catch(e => e.message)}`)
      await sleep(200)
    }
  }
  const click = (text, n = 0) => patient(`button "${text}"`, `(()=>{const b=[...document.querySelectorAll('button')].filter(b=>(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)})&&b.getClientRects().length&&!b.disabled)[${n}];b?.click();return !!b})()`)
  const FIND = label => `[...document.querySelectorAll('label,.field')].find(l=>l.getClientRects().length&&l.textContent.startsWith(${JSON.stringify(label)}))?.querySelector('input,select,.line')`
  const field = (label, value) => patient(`field "${label}"`, `(()=>{const x=${FIND(label)};if(!x)return false;if(x.isContentEditable)x.textContent=${JSON.stringify(value)};else x.value=${JSON.stringify(value)};x.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
  /** Real key presses, one by one. */
  const type = async (label, value) => {
    await patient(`field "${label}"`, `(()=>{const x=${label === 'search' ? `document.querySelector('.search .line')` : FIND(label)};if(!x)return false;x.focus();if(x.isContentEditable)getSelection().selectAllChildren(x);else x.select();return true})()`)
    for (const c of value) await call('Input.dispatchKeyEvent', { type: 'char', text: c })
  }
  const text = () => js('document.body.innerText')
  const file = async (f, n = 0) => {
    const { root } = await call('DOM.getDocument')
    const { nodeIds } = await call('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type=file]' })
    await call('DOM.setFileInputFiles', { files: [f].flat().map(x => path.resolve(x)), nodeId: nodeIds[n] })
  }
  const shot = async (f) => { fs.writeFileSync(f, Buffer.from((await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })).data, 'base64')) }
  return Object.assign(page, { call, js, click, field, type, text, file, shot, logs, close: () => Promise.race([call('Browser.close'), sleep(1500)]), detach: () => ws.close() })
}

export const until = async (f, ms = 15000, every = 150) => {
  const t = Date.now()
  while (Date.now() - t < ms) { if (await Promise.resolve().then(f).catch(() => false)) return true; await sleep(every) }
  return false
}
const opened = p => until(() => p.js('!!window.pdTest'), 30000)

/** First login on a device: QR step, then create the drive or open the existing one. Returns the recovery key of a new drive. */
export async function enter(p, password, { remember = false, hash = '0'.repeat(32), create = false } = {}) {
  await p.field('api_id', '1')
  await p.field('api_hash', hash)
  await p.js(`document.querySelector('input[type=checkbox]').checked=${remember}`)
  await p.click('Log in with QR code')
  return openDrive(p, password, create)
}
export async function openDrive(p, password, create) {
  await p.field('Drive password', password)
  if (!create) { await p.click('Open'); return opened(p) }
  await p.field('Password again', password)
  await p.click('Create new drive')
  await until(() => p.js(`!!document.getElementById('recovery')`), 30000)
  const key = await p.js(`document.getElementById('recovery').textContent`)
  await p.click('I wrote it down, open the drive')
  await opened(p)
  return key
}
/** A later visit: only the password. */
export async function reopen(p, password) {
  await p.call('Page.reload')
  await sleep(700)
  await p.field('Drive password', password)
  await p.click('Open')
  return opened(p)
}
