// Archives: what is inside, and opening or saving single files without unpacking everything.
import { Archive } from 'libarchive.js'
import type { Bytes } from '../crypto.ts'
import { extOf, kindOf } from '../kind.ts'
import { iconFor } from '../ui/browse.ts'
import { h, icon, iconButton, many, size } from '../ui/dom.ts'
import type { Doc, Preview } from './doc.ts'
import { CannotShow, fromBytes, starts, whole } from './doc.ts'
import type { Entry } from './unzip.ts'
import { inflate, readZip } from './unzip.ts'

const SHOWN = 3000
export const archive: Preview = async (d, box, ui) => {
  let close = () => {}, list: Entry[]
  const head = await d.range(0, Math.min(d.size, 8))
  if (starts(head, 'PK')) {
    list = await readZip(d.size, (a, b) => d.range(a, b))
    if (list.some(e => e.locked && !e.dir)) [list, close] = await others(d, ui.password)
  } else if (head[0] === 0x1f && head[1] === 0x8b && !/\.(tgz|tar\.gz)$/i.test(d.name)) {
    // One compressed file, not a collection.
    const b = await inflate(await whole(d), 'gzip', 400_000_000)
    return ui.open(fromBytes(d.name.replace(/\.gz$/i, ''), b))
  } else [list, close] = await others(d, ui.password)

  const files = list.filter(e => !e.dir).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), said = h('p', { class: 'strip bad', role: 'status', hidden: true })
  const get = async (e: Entry, then: (x: Doc) => void) => {
    said.hidden = true
    try { then(fromBytes(e.name.split(/[\\/]/).at(-1)!, await e.read())) } catch (x) { said.textContent = `${e.name}: ${x instanceof CannotShow ? x.message : 'could not be unpacked'}`; said.hidden = false }
  }
  box.append(h('p', { class: 'strip' }, `${many(files.length, 'file')}, ${size(files.reduce((n, e) => n + e.size, 0))} when unpacked${files.length > SHOWN ? `. The first ${SHOWN} are listed.` : ''}`), said,
    h('ul', { class: 'inside' }, ...files.slice(0, SHOWN).map((e) => {
      const cut = Math.max(e.name.lastIndexOf('/'), e.name.lastIndexOf('\\')) + 1, name = e.name.slice(cut), kind = iconFor(name, kindOf(name, ''))
      return h('li', {}, h('button', { type: 'button', class: `k-${kind}`, onclick: () => void get(e, ui.open) }, icon(kind), h('span', { class: 'n' }, cut ? h('small', {}, e.name.slice(0, cut)) : null, name), h('small', {}, size(e.size))), iconButton(`Download ${name}`, 'download', () => void get(e, ui.save)))
    })))
  return close
}

/** RAR, 7z, tar and the rest through libarchive, in a worker of its own. */
async function others(d: Doc, password: (retry: boolean, what: string) => Promise<string | undefined>): Promise<[Entry[], () => void]> {
  if (d.size > 300_000_000) throw new CannotShow('This archive is too big to look into. Download it instead.')
  Archive.init({ workerUrl: new URL('./libarchive/worker-bundle.js', document.baseURI).href })
  const bytes = await whole(d)
  let a: Awaited<ReturnType<typeof Archive.open>>
  try { a = await Archive.open(new File([bytes], d.name)) } catch { throw new CannotShow('This archive is damaged, or of a kind that cannot be opened here.') }
  const close = () => void a.close().catch(() => {})
  try {
    const secret = await a.hasEncryptedData()
    if (secret) {
      if (!starts(bytes, 'PK')) throw new CannotShow('This archive is locked with a password. Only ZIP files with a password can be opened here, so download this one.')
      const word = await password(false, 'This archive is locked with a password.')
      if (word === undefined) throw new CannotShow('This archive cannot be opened without its password.')
      await a.usePassword(word)
    }
    const all = await a.getFilesArray() as { file: { name: string, size: number, extract(): Promise<File> }, path: string }[]
    if (!all.length && d.size > 100) throw new CannotShow('This archive is damaged, or of a kind that cannot be opened here.')
    const list = all.map(({ file, path }): Entry => ({ name: path + file.name, size: file.size, dir: false, locked: false, read: async (): Promise<Bytes> => {
      const f = await file.extract().catch(() => undefined)
      if (!f || f.size !== file.size) throw new CannotShow(secret ? 'Wrong password, or damaged. Open the archive again to try another password.' : 'This file in the archive is damaged.')
      return new Uint8Array(await f.arrayBuffer())
    } }))
    return [list, close]
  } catch (e) { close(); throw e instanceof CannotShow ? e : new CannotShow(`This .${extOf(d.name)} archive is damaged, or of a kind that cannot be opened here.`) }
}
