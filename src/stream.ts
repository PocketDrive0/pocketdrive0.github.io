import type { Reader } from './files.ts'
import { servedType } from './kind.ts'
import { answerSave } from './save.ts'

const readers = new Map<string, Reader>()

let worker: Promise<void> | undefined
/**
 * Start the worker and wait until it controls this page. Only playing and saving need it, so opening the drive never
 * waits for it. A failed start is tried again the next time.
 */
export function startWorker(): Promise<void> {
  return worker ??= Promise.race([
    start(),
    new Promise<never>((_, no) => setTimeout(() => no(new Error('The part for videos and downloads does not start, please reload the page')), 15000)),
  ]).catch((e) => { worker = undefined; throw e })
}
async function start(): Promise<void> {
  if (!('serviceWorker' in navigator)) throw new Error('This browser has no Service Worker')
  navigator.serviceWorker.addEventListener('message', onMessage)
  navigator.serviceWorker.startMessages()
  await navigator.serviceWorker.register('./sw.js')
  const { active } = await navigator.serviceWorker.ready
  if (navigator.serviceWorker.controller) return
  // The worker takes over this page by itself when it starts. If that was missed, ask again.
  await new Promise<void>((ok) => {
    const ask = setInterval(() => { if (navigator.serviceWorker.controller) done(); else active?.postMessage('claim') }, 500)
    const done = () => { clearInterval(ask); ok() }
    navigator.serviceWorker.addEventListener('controllerchange', done, { once: true })
  })
}

async function onMessage(e: MessageEvent) {
  const m = e.data as { pd?: string, save?: string, q: string, i: number, last: number, user: string }
  const port = e.ports[0]
  const reply = async (job: Promise<unknown>) => {
    try { port?.postMessage({ v: await job }) } catch (x) { port?.postMessage({ err: x instanceof Error ? x.message || x.name : String(x) }) }
  }
  const save = answerSave(m)
  if (save) return reply(save)
  if (!m?.pd) return
  const r = readers.get(m.pd)
  if (m.q === 'cancel') return r?.cancel(m.user)
  if (!r) return reply(Promise.reject(new Error('unknown file')))
  return reply(m.q === 'info' ? Promise.resolve({ size: r.file.size, mime: servedType(r.type) }) : r.chunk(m.i, m.last, m.user))
}

export function streamUrl(r: Reader): string {
  readers.set(r.id, r)
  return `./stream/${r.id}`
}
export function forget(r: Reader) {
  if (readers.get(r.id) === r) readers.delete(r.id)
  r.close()
}
