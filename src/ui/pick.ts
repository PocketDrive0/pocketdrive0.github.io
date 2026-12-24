// Files and whole folders from the PC, dropped or chosen.
import { newId } from '../crypto.ts'
import { makeThumb } from '../picture.ts'
import type { Drive } from '../drive.ts'
import type { Source } from '../files.ts'
import type { Queue } from '../queue.ts'

export interface Found { files: { file: File, dir: string[] }[], dirs: string[][] }

export const fromFile = (f: File): Source => ({
  name: f.name, mime: f.type || 'application/octet-stream', size: f.size, mtime: f.lastModified,
  read: async (o, n) => new Uint8Array(await f.slice(o, o + n).arrayBuffer()),
  thumb: () => makeThumb(f),
})

/** Must be called directly in the drop event: the browser takes the list away afterwards. */
export function fromDrop(dt: DataTransfer): Promise<Found> {
  const out: Found = { files: [], dirs: [] }
  const entries = [...dt.items].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry() ?? i.getAsFile())
  const walk = async (e: FileSystemEntry, dir: string[]): Promise<void> => {
    if (e.isFile) out.files.push({ dir, file: await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no)) })
    else {
      const here = [...dir, e.name], reader = (e as FileSystemDirectoryEntry).createReader()
      out.dirs.push(here)
      for (;;) { // the browser hands out at most 100 at a time
        const part = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no))
        if (!part.length) break
        for (const x of part) await walk(x, here)
      }
    }
  }
  return (async () => {
    for (const e of entries) if (e instanceof File) out.files.push({ file: e, dir: [] }); else if (e) await walk(e, [])
    return out
  })()
}
export function fromInput(list: FileList): Found {
  const out: Found = { files: [], dirs: [] }, seen = new Set<string>()
  for (const file of list) {
    const dir = file.webkitRelativePath.split('/').slice(0, -1)
    for (let i = 1; i <= dir.length; i++) { const k = dir.slice(0, i).join('/'); if (!seen.has(k)) { seen.add(k); out.dirs.push(dir.slice(0, i)) } }
    out.files.push({ file, dir })
  }
  return out
}

/** Folders with the same name are merged, so dropping a folder again continues instead of making a second one. */
export async function uploadFound(drive: Drive, queue: Queue, found: Found, parent: string) {
  const at = new Map<string, string>([['', parent]]), fresh: { id: string, name: string, parent: string }[] = []
  for (const dir of found.dirs) {
    const up = at.get(dir.slice(0, -1).join('/'))!, name = dir.at(-1)!
    let id = drive.tree.list(up).find(k => drive.tree.isDir(k) && drive.tree.items.get(k)!.n === name)
    if (!id) fresh.push({ id: id = newId(), name, parent: up })
    at.set(dir.join('/'), id)
  }
  for (let i = 0; i < fresh.length; i += 500) await drive.mkdirs(fresh.slice(i, i + 500))
  queue.add(found.files.map(({ file, dir }) => ({ src: fromFile(file), parent: at.get(dir.join('/'))! })))
}
