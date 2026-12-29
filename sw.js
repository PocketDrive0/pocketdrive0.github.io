// Turns the player's "give me bytes X to Y" requests, and downloads, into decrypted data.
// This worker holds no keys: it asks the open page, which talks to Telegram and decrypts.
const PT = 256 * 1024 - 16

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
// What another app shared with this one. It waits here, in memory, for the page that opens next, and for nobody else.
let shared = [], fetched = () => {}
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'POST' && new URL(e.request.url).href === new URL('./share', self.registration.scope).href) return e.respondWith(take(e))
  const m = /\/stream\/([0-9a-f]{16})$/.exec(new URL(e.request.url).pathname)
  if (m) return e.respondWith(stream(e, m[1]))
  const s = /\/save\/([0-9a-f]{16})$/.exec(new URL(e.request.url).pathname)
  if (s) e.respondWith(save(s[1]))
})
// "alive" during long downloads keeps the worker running, "claim" asks it to serve a page that it missed
self.addEventListener('message', (e) => {
  if (e.data === 'claim') e.waitUntil(self.clients.claim())
  if (e.data === 'shared') { e.ports[0].postMessage(shared); shared = []; fetched() }
})
async function take(e) {
  let mine = []
  try { mine = (await e.request.formData()).getAll('files').filter(f => f instanceof File && (f.name || f.size)) } catch { /* cut off */ }
  shared = mine
  // A worker with nothing to do is ended, and the files with it. The page is there within seconds.
  e.waitUntil(new Promise((r) => { fetched = r; setTimeout(() => { if (shared === mine) shared = []; r() }, 60000) }))
  return Response.redirect(new URL('./?shared', self.registration.scope).href, 303)
}

function ask(client, msg) {
  return new Promise((ok, no) => {
    const c = new MessageChannel()
    c.port1.onmessage = x => x.data.err ? no(new Error(x.data.err)) : ok(x.data.v)
    client.postMessage(msg, [c.port2])
  })
}

/** A file going to the disk. Only the tab that started it knows the id. */
async function save(id) {
  const tabs = await self.clients.matchAll({ type: 'window' })
  let found
  try {
    found = await Promise.any(tabs.map(async tab => ({ tab, info: await ask(tab, { save: id, q: 'info' }) })))
  } catch { return new Response('not found', { status: 404 }) }
  const { tab, info } = found
  const body = new ReadableStream({
    async pull(ctl) {
      const b = await ask(tab, { save: id, q: 'next' })
      if (b) ctl.enqueue(b)
      else ctl.close()
    },
    cancel() { return ask(tab, { save: id, q: 'cancel' }).catch(() => {}) },
  }, { highWaterMark: 0 })
  return new Response(body, { headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(info.size),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(info.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  } })
}

async function stream(e, id) {
  const client = (e.clientId && await self.clients.get(e.clientId)) || (await self.clients.matchAll({ type: 'window' }))[0]
  if (!client) return new Response('page closed', { status: 503 })
  let info
  try { info = await ask(client, { pd: id, q: 'info' }) } catch { return new Response('not found', { status: 404 }) }

  const range = e.request.headers.get('range')
  const r = /^bytes=(\d+)-(\d*)$/.exec(range || 'bytes=0-')
  const start = r ? Number(r[1]) : -1
  const end = r && r[2] ? Math.min(Number(r[2]), info.size - 1) : info.size - 1
  if (start < 0 || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } })

  const user = crypto.randomUUID()
  const last = Math.floor(end / PT)
  const release = () => client.postMessage({ pd: id, q: 'cancel', user })
  let pos = start
  const body = new ReadableStream({
    async pull(ctl) {
      if (pos > end) { release(); return ctl.close() }
      const i = Math.floor(pos / PT)
      const b = new Uint8Array(await ask(client, { pd: id, q: 'chunk', i, last, user }))
      const from = pos - i * PT
      const part = b.slice(from, Math.min(b.length, end - i * PT + 1))
      pos += part.length
      ctl.enqueue(part)
    },
    cancel: release,
  }, { highWaterMark: 0 })

  const headers = {
    'Content-Type': info.mime,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // Opened by itself in a tab, a picture with a script inside (SVG) must not be able to do anything.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
  return new Response(body, { status: range ? 206 : 200, headers })
}
