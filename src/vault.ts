// The saved Telegram login. Without the Drive password it is useless, even to someone who copies the whole browser profile.
import { b64, openJson, passwordKey, PBKDF2_ITER, rand, sealJson, unb64 } from './crypto.ts'
import type { Local } from './local.ts'
import type { Places } from './telegram.ts'

export interface Login { apiId: number, apiHash: string, session: string, places?: Places }
interface Vault { v: 1, i: number, s: string, d: string }
const KEY = 'vault'

export const hasVault = async (local: Local) => await local.get<Vault>(KEY) !== undefined
export const forgetVault = (local: Local) => local.del(KEY)

/** Own salt, so the lock on this PC is unrelated to the lock on Telegram even though the password is the same. */
export async function saveVault(local: Local, password: string, login: Login, iterations = PBKDF2_ITER): Promise<void> {
  const salt = rand(16)
  const d = await sealJson(await passwordKey(password, salt, iterations), 'vault', login)
  await local.set(KEY, { v: 1, i: iterations, s: b64(salt), d } satisfies Vault)
}

/** Throws CannotOpen when the password is wrong. */
export async function openVault(local: Local, password: string): Promise<Login> {
  const v = await local.get<Vault>(KEY)
  if (!v) throw new Error('no saved login')
  return openJson<Login>(await passwordKey(password, unb64(v.s), v.i), 'vault', v.d)
}

/** The phase 0 test page kept the login unencrypted. Remove whatever it left in this browser. */
export async function removeOldPlainLogin(): Promise<boolean> {
  const had = localStorage.getItem('pd0.api') !== null || (await indexedDB.databases()).some(d => d.name === 'pocketdrive-phase0')
  localStorage.removeItem('pd0.api')
  await new Promise<void>((ok) => {
    const q = indexedDB.deleteDatabase('pocketdrive-phase0')
    q.onsuccess = q.onerror = q.onblocked = () => ok()
  })
  return had
}
