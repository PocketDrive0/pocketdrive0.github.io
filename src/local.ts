// The only place this app writes to the browser's disk. Callers must seal whatever they store here.
export interface Local {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  del(key: string): Promise<void>
  keys(prefix: string): Promise<string[]>
}

export function memoryLocal(data = new Map<string, unknown>()): Local {
  return {
    get: async k => structuredClone(data.get(k)) as never,
    set: async (k, v) => { data.set(k, structuredClone(v)) },
    del: async (k) => { data.delete(k) },
    keys: async p => [...data.keys()].filter(k => k.startsWith(p)),
  }
}

export async function browserLocal(name = 'pocketdrive'): Promise<Local> {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const q = indexedDB.open(name, 1)
    q.onupgradeneeded = () => q.result.createObjectStore('kv')
    q.onsuccess = () => ok(q.result)
    q.onerror = () => no(q.error)
  })
  db.onversionchange = () => db.close()
  const run = <T>(mode: IDBTransactionMode, job: (s: IDBObjectStore) => IDBRequest) => new Promise<T>((ok, no) => {
    // "strict" waits for the disk, so a power cut cannot take back something we already relied on
    const tx = db.transaction('kv', mode, { durability: 'strict' })
    const q = job(tx.objectStore('kv'))
    tx.oncomplete = () => ok(q.result as T)
    tx.onerror = tx.onabort = () => no(tx.error ?? new Error('browser storage failed'))
  })
  return {
    get: k => run('readonly', s => s.get(k)),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)),
    keys: async p => (await run<IDBValidKey[]>('readonly', s => s.getAllKeys())).map(String).filter(k => k.startsWith(p)),
  }
}
