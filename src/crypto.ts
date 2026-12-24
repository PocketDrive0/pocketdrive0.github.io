// PocketDrive format 1. Everything on Telegram and in this browser is encrypted with keys that never leave the page.
//
//   Drive password --PBKDF2--> locks the master key          (stored on Telegram, record "PD1K:")
//   recovery key   --HKDF----> locks the same master key     (same record)
//   master key     --HKDF----> index key, caption key, local cache key
//   every file has its own random key, kept inside the encrypted index and the encrypted caption
//
// File data is AES-256-GCM in chunks of 256 KB on Telegram (16 of those bytes are the tag).
export type Bytes = Uint8Array<ArrayBuffer>

export const PART = 512 * 1024 // Telegram upload part
export const CT = 256 * 1024 // one encrypted chunk
export const PT = CT - 16 // plaintext per chunk
export const PBKDF2_ITER = 600_000

const te = new TextEncoder()
const td = new TextDecoder()
export const utf8 = (s: string): Bytes => te.encode(s) as Bytes
export const text = (b: Uint8Array): string => td.decode(b)
export const rand = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n))
export const hex = (b: Uint8Array): string => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
export const newId = (): string => hex(rand(8))

export function b64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192))
  return btoa(s)
}
export const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), c => c.charCodeAt(0))
export const sha256 = async (b: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest('SHA-256', b))

/** Wrong password, wrong recovery key or altered data. */
export class CannotOpen extends Error {}

// ---------- small sealed records: random nonce, purpose bound in ----------
export async function seal(k: CryptoKey, purpose: string, data: Bytes): Promise<Bytes> {
  const iv = rand(12)
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(`pd1|${purpose}`) }, k, data))
  const out = new Uint8Array(12 + ct.length)
  out.set(iv)
  out.set(ct, 12)
  return out
}
export async function unseal(k: CryptoKey, purpose: string, b: Bytes): Promise<Bytes> {
  if (b.length < 28) throw new CannotOpen('too short')
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b.slice(0, 12), additionalData: utf8(`pd1|${purpose}`) }, k, b.slice(12)))
  } catch { throw new CannotOpen(`cannot open ${purpose}`) }
}
export const sealJson = async (k: CryptoKey, purpose: string, v: unknown) => b64(await seal(k, purpose, utf8(JSON.stringify(v))))
export const openJson = async <T>(k: CryptoKey, purpose: string, s: string): Promise<T> => {
  let raw: Bytes
  try { raw = unb64(s) } catch { throw new CannotOpen('not a sealed record') }
  return JSON.parse(text(await unseal(k, purpose, raw))) as T
}

const AES = { name: 'AES-GCM', length: 256 } as const
export async function passwordKey(password: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  if (!(iterations >= 100_000 && iterations <= 10_000_000)) throw new CannotOpen('unreasonable iteration count')
  const base = await crypto.subtle.importKey('raw', utf8(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, AES, false, ['encrypt', 'decrypt'])
}
const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8(`pocketdrive/1/${info}`) })
async function subKey(secret: Bytes, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(hkdf(info), base, AES, false, ['encrypt', 'decrypt'])
}

// ---------- master key ----------
export interface Keys { kid: string, index: CryptoKey, meta: CryptoKey, local: CryptoKey }
/** `e` counts the changes of the lock, so that an older lock can never pass for the newest one. */
export interface KeyRecord { v: 1, kid: string, i: number, s: string, p: string, r: string, e?: number }
export const epoch = (r: KeyRecord) => r.e ?? 0

async function keysFrom(master: Bytes): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits'])
  const kid = hex(new Uint8Array(await crypto.subtle.deriveBits(hkdf('id'), base, 64)))
  const [index, meta, local] = await Promise.all(['index', 'meta', 'local'].map(x => subKey(master, x)))
  return { kid, index, meta, local }
}

export async function createKeys(password: string, iterations = PBKDF2_ITER) {
  const master = rand(32), salt = rand(16), code = rand(20)
  const keys = await keysFrom(master)
  const record: KeyRecord = {
    v: 1, kid: keys.kid, i: iterations, s: b64(salt),
    p: b64(await seal(await passwordKey(password, salt, iterations), 'master', master)),
    r: b64(await seal(await subKey(code, 'recovery'), 'master', master)),
  }
  master.fill(0)
  return { keys, record, recoveryKey: showCode(code) }
}
const openMaster = async (r: KeyRecord, secret: { password: string } | { recoveryKey: string }) =>
  'password' in secret
    ? unseal(await passwordKey(secret.password, unb64(r.s), r.i), 'master', unb64(r.p))
    : unseal(await subKey(readCode(secret.recoveryKey), 'recovery'), 'master', unb64(r.r))

export async function openKeys(r: KeyRecord, secret: { password: string } | { recoveryKey: string }): Promise<Keys> {
  const master = await openMaster(r, secret)
  const keys = await keysFrom(master)
  master.fill(0)
  if (keys.kid !== r.kid) throw new CannotOpen('key record does not match')
  return keys
}
/** A new lock for the same master key, so no file has to be uploaded again. The recovery key keeps working. */
export async function changePassword(r: KeyRecord, old: { password: string } | { recoveryKey: string }, password: string, iterations = PBKDF2_ITER): Promise<KeyRecord> {
  const master = await openMaster(r, old)
  const salt = rand(16)
  const p = b64(await seal(await passwordKey(password, salt, iterations), 'master', master))
  master.fill(0)
  return { ...r, i: iterations, s: b64(salt), p, e: epoch(r) + 1 }
}

/** Replaces a lost or leaked recovery key. Needs the password. */
export async function changeRecoveryKey(r: KeyRecord, password: string): Promise<{ record: KeyRecord, recoveryKey: string }> {
  const master = await openMaster(r, { password })
  const code = rand(20)
  const box = b64(await seal(await subKey(code, 'recovery'), 'master', master))
  master.fill(0)
  return { record: { ...r, r: box, e: epoch(r) + 1 }, recoveryKey: showCode(code) }
}

// ---------- recovery key: 160 random bits as 8 groups of 4 letters or digits ----------
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // no I, L, O or U, which are easy to misread
export function showCode(b: Uint8Array): string {
  let bits = 0, n = 0, out = ''
  for (const x of b) {
    bits = bits << 8 | x
    n += 8
    while (n >= 5) { out += ABC[bits >> (n -= 5) & 31]; bits &= (1 << n) - 1 }
  }
  return out.match(/.{4}/g)!.join('-')
}
export function readCode(s: string): Bytes {
  const clean = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (clean.length !== 32 || [...clean].some(c => !ABC.includes(c))) throw new CannotOpen('recovery key must have 32 letters and digits')
  const out = new Uint8Array(20)
  let bits = 0, n = 0, i = 0
  for (const c of clean) {
    bits = bits << 5 | ABC.indexOf(c)
    n += 5
    if (n >= 8) { out[i++] = bits >> (n -= 8); bits &= (1 << n) - 1 }
  }
  return out
}

// ---------- file chunks ----------
export const fileKey = (raw: Bytes) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
// The chunk number is the nonce. A file key is random and used for one file only, so a nonce never repeats under one key.
// File id, total size and position are bound in: chunks cannot be reordered, cut off or moved to another file.
function chunkParams(file: string, i: number, size: number) {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setBigUint64(4, BigInt(i))
  return { name: 'AES-GCM', iv, additionalData: utf8(`pd1|chunk|${file}|${size}|${i}`) }
}
export const encChunk = async (k: CryptoKey, file: string, i: number, size: number, pt: Bytes): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.encrypt(chunkParams(file, i, size), k, pt))
export async function decChunk(k: CryptoKey, file: string, i: number, size: number, ct: Bytes): Promise<Bytes> {
  try { return new Uint8Array(await crypto.subtle.decrypt(chunkParams(file, i, size), k, ct)) } catch {
    throw new CannotOpen('Part of this file is damaged or was changed, so it was not opened')
  }
}
