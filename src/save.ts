// Saving to the PC. The browser asks the service worker for a file, the worker asks this page for one piece after
// another, and the page decrypts. Nothing larger than a few chunks is ever in memory, whatever the file size.
import type { Bytes } from './crypto.ts'

export interface Saving {
  id: string, name: string, size: number, got: number
  state: 'starting' | 'running' | 'done' | 'failed' | 'cancelled'
  error?: string
  cancel(): void
}
interface Pipe extends Saving { next(): Promise<Bytes | null> }
const pipes = new Map<string, Pipe>()
export const saving = (): Saving[] => [...pipes.values()].filter(p => p.state === 'starting' || p.state === 'running')

export function save(name: string, size: number, run: (sink: (b: Bytes) => Promise<void>, signal: AbortSignal) => Promise<void>, onChange: (s: Saving) => void, explain: (e: unknown) => string): Saving {
  const id = crypto.randomUUID().replaceAll('-', '').slice(0, 16)
  const stop = new AbortController()
  // At most a few pieces wait here. When the disk is slower than the line, the download waits for the disk.
  const line = new TransformStream<Bytes, Bytes>(undefined, { highWaterMark: 4 }, { highWaterMark: 0 })
  const out = line.writable.getWriter(), reader = line.readable.getReader()
  let started = false
  const end = (state: Saving['state'], error?: string) => {
    if (p.state === 'done' || p.state === 'failed' || p.state === 'cancelled') return
    p.state = state
    p.error = error
    clearInterval(alive)
    clearTimeout(late)
    stop.abort()
    setTimeout(() => { pipes.delete(id); frame.remove() }, 5000)
    onChange(p)
  }
  const p: Pipe = {
    id, name, size, got: 0, state: 'starting',
    async next() {
      if (!started) {
        started = true
        p.state = 'running'
        clearTimeout(late)
        run(async (b) => { await out.ready; await out.write(b) }, stop.signal).then(() => out.close(), e => out.abort(e)).catch(() => {})
      }
      try {
        const r = await reader.read()
        if (r.done) { end('done'); return null }
        p.got += r.value.length
        onChange(p)
        return r.value
      } catch (e) {
        end(stop.signal.aborted ? 'cancelled' : 'failed', explain(e))
        throw e
      }
    },
    cancel() { end('cancelled'); void out.abort(new Error('cancelled')).catch(() => {}) },
  }
  pipes.set(id, p)
  // A worker without events is shut down after 30 seconds, which would cut a long download.
  const alive = setInterval(() => navigator.serviceWorker.controller?.postMessage('alive'), 10_000)
  const late = setTimeout(() => end('failed', 'The browser did not start the download. Reload the page and try again.'), 15_000)
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.src = `./save/${id}`
  document.body.append(frame)
  onChange(p)
  return p
}

/** Answers the service worker. Returns undefined when the message is not about saving. */
export function answerSave(m: { save?: string, q: string }): Promise<unknown> | undefined {
  if (!m.save) return undefined
  const p = pipes.get(m.save)
  if (!p) return Promise.reject(new Error('not here')) // another tab has it
  if (m.q === 'info') return Promise.resolve({ name: p.name, size: p.size })
  if (m.q === 'cancel') { p.cancel(); return Promise.resolve(null) }
  return p.next()
}
