// Serves a build and, for the mock build, the stand-in for Telegram from fake.ts. Used only by the automated tests.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { FakeTelegram } from './fake.ts'

const MIME = { '.ttf': 'font/ttf', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const sleep = ms => new Promise(r => setTimeout(r, ms))

export function serve(port, dist, net = {}) {
  const tg = new FakeTelegram(), sessions = new Set()
  const st = { tg, sessions, gets: 0, net: { mbps: 0, latency: () => 0, failGets: 0, down: false, ...net } }
  st.port = port
  let free = 0
  // The same rules as on the real host.
  const rules = []
  for (const l of fs.existsSync(path.join(dist, '_headers')) ? fs.readFileSync(path.join(dist, '_headers'), 'utf8').split('\n') : []) if (l.startsWith('/')) rules.push([l.trim(), []]); else if (l.trim()) rules.at(-1)[1].push(l.trim().split(/: (.*)/s))
  const read = q => new Promise((r) => { const a = []; q.on('data', d => a.push(d)).on('end', () => r(Buffer.concat(a))) })
  http.createServer(async (q, r) => {
    const u = new URL(q.url, 'http://x'), g = k => u.searchParams.get(k), n = k => Number(g(k))
    const p = u.pathname.replace(/^\/PocketDrive/, '')
    if (!p.startsWith('/mock/')) {
      const f = path.join(dist, p === '/' ? 'index.html' : p)
      if (!fs.existsSync(f)) { r.writeHead(404); return r.end() }
      r.setHeader('content-type', MIME[path.extname(f)] ?? 'application/octet-stream')
      for (const [where, list] of rules) if (where.endsWith('*') ? p.startsWith(where.slice(0, -1)) : p === where) for (const [k, v] of list) r.setHeader(k, v)
      return r.end(fs.readFileSync(f))
    }
    const b = await read(q), json = v => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(v)) }
    if (st.net.down) return q.socket.destroy()
    try {
      switch (p.slice(6)) {
        case 'hello': {
          const { session } = JSON.parse(b)
          if (session) return json({ exists: tg.exists, session: sessions.has(session) ? session : null })
          const s = `MOCKSESSION-${randomBytes(48).toString('hex')}`
          sessions.add(s)
          return json({ exists: tg.exists, session: s })
        }
        case 'logout': sessions.delete(b.toString()); return r.end()
        case 'prepare': tg.exists = true; return r.end()
        case 'part': tg.putPart(g('f'), n('i'), n('t'), g('big') === 'true', new Uint8Array(b)); await sleep(st.net.latency()); return r.end('1')
        case 'commit':
          if (st.net.loseParts) { st.net.loseParts = false; tg.parts.delete(g('f')) }
          return r.end(String(tg.commit(g('ch'), g('f'), n('p'), g('big') === 'true', n('size'), g('name'), b.toString(), g('rnd'))))
        case 'get': {
          st.gets++
          if (Math.random() < st.net.failGets) throw new Error('INTERNAL')
          const d = tg.range(g('ch'), n('m'), n('o'), n('l'), n('gap'))
          let gone = false
          r.on('close', () => { gone = true })
          await sleep(st.net.latency())
          if (st.net.mbps) {
            await sleep(Math.max(0, free - Date.now()))
            if (gone) return
            free = Math.max(Date.now(), free) + d.length * 8 / st.net.mbps / 1000
            await sleep(free - Date.now())
          }
          return r.end(d)
        }
        case 'note': return r.end(String(tg.note(b.toString())))
        case 'locate': st.locates = (st.locates ?? 0) + 1; await sleep(st.net.latency()); return r.end()
        case 'live': return json(tg.live(n('after')))
        case 'last': return r.end(String(tg.channels.index.at(-1)?.id ?? 0))
        case 'history': return json(tg.history(g('ch'), n('after'), n('before')))
        case 'remove': tg.remove(g('ch'), JSON.parse(b)); return r.end()
        default: throw new Error('unknown request')
      }
    } catch (e) { r.writeHead(400); r.end(e.message) }
  }).listen(port, '127.0.0.1')
  return st
}
