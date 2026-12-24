// Everything before the drive is open: saved login, first login, creating a drive, recovery.
import qrcode from 'qrcode-generator'
import { CannotOpen } from '../crypto.ts'
import { Drive } from '../drive.ts'
import type { Local } from '../local.ts'
import { memoryLocal } from '../local.ts'
import type { LoginUi, Transport } from '../telegram.ts'
import { PASSWORD_MIN, weak } from '../password.ts'
import { connectTelegram, errText, SessionEnded, waitOf } from '../telegram.ts'
import { forgetVault, hasVault, openVault, saveVault } from '../vault.ts'
import type { Kid } from './dom.ts'
import { button, clockAt, confirmBox, duration, h, line, num, toast } from './dom.ts'

export interface Session { tx: Transport, drive: Drive, local: Local, guest: boolean }
const connect: typeof connectTelegram = async (l, ui) =>
  (import.meta.env.VITE_MOCK ? (await import('../../test/mock.ts')).connectMock : connectTelegram)(l, ui)

const LOGIN_ERRORS: Record<string, string> = {
  API_ID_INVALID: 'api_id or api_hash is wrong. Check them again at my.telegram.org.',
  API_ID_PUBLISHED_FLOOD: 'Telegram blocked this api_id because others use it too. Get your own api_id.',
}
export const explain = (e: unknown): string => {
  const t = errText(e)
  if (LOGIN_ERRORS[t]) return LOGIN_ERRORS[t]
  if (/NotReadable|NotFoundError/.test((e as Error)?.name ?? '')) return 'The file on your PC can no longer be read. Was it moved or deleted?'
  // The parts of the page have new names after an update, and this window still knows the old ones.
  if (/dynamically imported module|importing a module script/i.test(t)) return 'PocketDrive has been updated. Reload the page, then this works again.'
  const wait = waitOf(e)
  return !wait ? t : `Telegram asks to wait ${duration(wait)}${wait < 60 ? '' : `, until ${clockAt(Date.now() + wait * 1000)}. Trying earlier does not help`}.`
}

class Screen {
  status = h('p', { class: 'status', role: 'status' })
  el = h('main', { class: 'gate' })
  show(title: string, ...kids: Kid[]) {
    this.status = h('p', { class: 'status', role: 'status' })
    this.el.replaceChildren(h('div', { class: 'gate-card' }, h('p', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), 'PocketDrive'), h('h1', {}, title), ...kids, this.status))
    ;(this.el.querySelector('.line, input:not([type=checkbox])') as HTMLElement | null)?.focus()
  }
  say(text: string, cls = '') { this.status.textContent = text; this.status.className = `status ${cls}` }
}
const field = (label: string, hint?: string) => {
  const input = h('input', { type: 'password', autocomplete: 'off' })
  return { input, el: h('label', {}, h('span', {}, label), input, hint ? h('small', {}, hint) : null) }
}
const plain = (label: string, numeric = false) => {
  const input = line(label, { numeric })
  return { input, el: h('div', { class: 'field' }, h('span', { 'aria-hidden': 'true' }, label), input.el) }
}
/** A form whose button is off while its work runs. */
function form(action: string, run: () => Promise<void>, ...kids: Kid[]) {
  const go = h('button', { type: 'submit', class: 'go wide' }, action)
  return h('form', { onsubmit: async (e: Event) => { e.preventDefault(); if (go.disabled) return; go.disabled = true; try { await run() } finally { go.disabled = false } } }, ...kids, go)
}

export function signIn(root: HTMLElement, disk: Local, onLine: (up: boolean) => void, notice?: string): Promise<Session> {
  const s = new Screen()
  root.replaceChildren(s.el)
  return new Promise((done) => {
    let quiet = 0
    const base = {
      onLine,
      onStatus(t: string) {
        if (document.getElementById('qr')) s.show('The QR code worked', h('p', { class: 'soft' }, 'Please leave this page open for a moment.'))
        s.say(t)
      },
      onWait(sec: number) {
        if (sec < 10) return
        const t = `Telegram asks to wait ${duration(sec)}${sec < 60 ? '' : `, until ${clockAt(Date.now() + sec * 1000)}`}. It continues by itself, please leave this page open.`
        if (s.el.isConnected) s.say(t)
        else if (Date.now() > quiet) { quiet = Date.now() + sec * 1000; toast(t, { label: 'OK', run: () => {} }, sec * 1000) }
      },
    }

    async function saved() {
      const pw = field('Drive password')
      s.show('Open your drive', form('Open', async () => {
        const word = pw.input.value
        pw.input.value = ''
        let tx: Transport | undefined
        try {
          s.say('Opening...')
          const login = await openVault(disk, word)
          tx = await connect(login, { ...base, onQr: () => {}, askPassword: async () => { throw new SessionEnded() } })
          s.say('Getting the file list...')
          try {
            const drive = await Drive.open(tx, disk, { password: word }), places = tx.places()
            if (places && JSON.stringify(places) !== JSON.stringify(login.places)) void saveVault(disk, word, { ...login, places }).catch(() => {})
            done({ tx, drive, local: disk, guest: false })
          } catch (e) {
            if (!(e instanceof CannotOpen)) throw e
            changedElsewhere(tx, login)
          }
        } catch (e) {
          await tx?.close().catch(() => {})
          if (e instanceof SessionEnded) { await forgetVault(disk); first(e.message) } else {
            s.say(e instanceof CannotOpen ? 'Wrong password' : explain(e), 'bad')
            pw.input.focus()
          }
        }
      }, pw.el), button('Remove the login from this PC', null, async () => {
        if (!await confirmBox('Remove the login?', ['The login and the copy of the file list are deleted from this PC. The files on Telegram stay. You need the QR code to get in again.', ' To end this login at Telegram as well, open Telegram on your phone, go to Settings, then Devices, and end "PocketDrive (web)".'], 'Remove', true)) return
        await forgetVault(disk)
        await Drive.forgetLocal(disk)
        first()
      }, 'link'))
    }
    /** The old password still opened the login saved here, but the drive has a new one. */
    function changedElsewhere(tx: Transport, login: Awaited<ReturnType<typeof openVault>>) {
      const pw = field('New Drive password')
      s.show('Password changed', h('p', { class: 'soft' }, 'The Drive password was changed on another PC. Enter the new one here too.'), form('Open', async () => {
        const word = pw.input.value
        pw.input.value = ''
        try {
          const drive = await Drive.open(tx, disk, { password: word })
          await saveVault(disk, word, { ...login, places: tx.places() })
          done({ tx, drive, local: disk, guest: false })
        } catch (e) { s.say(e instanceof CannotOpen ? 'This password is not right' : explain(e), 'bad') }
      }, pw.el))
    }

    function first(why = notice, was = { id: '', hash: '', keep: false }) {
      const id = plain('api_id', true), hash = field('api_hash')
      const keep = h('input', { type: 'checkbox' })
      s.show('Log in with Telegram', h('p', { class: 'soft' }, 'Get your own api_id and api_hash at ', h('a', { href: 'https://my.telegram.org/apps', target: '_blank', rel: 'noopener noreferrer' }, 'my.telegram.org'), '. They go straight from this browser to Telegram and nowhere else.'),
        form('Log in with QR code', async () => {
          const apiId = Number(id.input.value.trim()), apiHash = hash.input.value.trim()
          if (!Number.isInteger(apiId) || apiId <= 0 || !/^[0-9a-f]{32}$/i.test(apiHash)) return s.say('api_id is a number, and api_hash has 32 characters', 'bad')
          let tx: Transport | undefined
          try {
            s.say('Connecting to Telegram...')
            tx = await connect({ apiId, apiHash }, { ...base, onQr: showQr, askPassword: twoStep })
            const local = keep.checked ? disk : memoryLocal() // on someone else's PC nothing is written, not even encrypted
            const on = tx, finish = async (drive: Drive, password: string) => {
              if (keep.checked) await saveVault(disk, password, { apiId, apiHash, session: await on.session(), places: on.places() })
              return { tx: on, drive, local, guest: !keep.checked }
            }
            if (await Drive.exists(on)) open(on, local, finish)
            else create(on, local, finish)
          } catch (e) { await tx?.logout().catch(() => {}); first(undefined, { id: String(apiId), hash: apiHash, keep: keep.checked }); s.say(`Login failed: ${explain(e)}`, 'bad') }
        }, id.el, hash.el, h('label', { class: 'tick' }, keep, h('span', {}, 'Keep me logged in on this PC', h('small', {}, 'Locked with your password, so no QR code is needed next time. Leave this off on a PC that is not yours.')))))
      id.input.value = was.id
      hash.input.value = was.hash
      keep.checked = was.keep
      if (why) s.say(why, 'warn')
    }
    function showQr(url: string) {
      const q = qrcode(0, 'M')
      q.addData(url)
      q.make()
      const n = q.getModuleCount(), m = 4, k = 6
      const c = h('canvas', { id: 'qr', width: (n + m * 2) * k, height: (n + m * 2) * k, role: 'img', 'aria-label': 'Telegram login QR code' })
      const g = c.getContext('2d')!
      g.fillStyle = '#fff'
      g.fillRect(0, 0, c.width, c.height)
      g.fillStyle = '#000'
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + m) * k, (y + m) * k, k, k)
      s.show('Scan with your phone', h('ol', { class: 'steps' }, h('li', {}, 'Open Telegram on your phone'), h('li', {}, 'Go to Settings, then Devices'), h('li', {}, 'Tap Link Desktop Device and scan this QR code')), c)
    }
    const twoStep: LoginUi['askPassword'] = retry => new Promise((ok) => {
      const pw = field('Telegram 2-Step password')
      s.show('One more step', h('p', { class: 'soft' }, '2-Step Verification is on for this account.'), form('Continue', async () => { s.say('Checking...'); ok(pw.input.value) }, pw.el))
      if (retry) s.say('Wrong password, try again', 'bad')
    })

    type Finish = (drive: Drive, password: string) => Promise<Session>
    function open(tx: Transport, local: Local, finish: Finish) {
      const pw = field('Drive password')
      s.show('Your drive was found', form('Open', async () => {
        const word = pw.input.value
        pw.input.value = ''
        try { s.say('Opening...'); done(await finish(await Drive.open(tx, local, { password: word }), word)) } catch (e) { s.say(e instanceof CannotOpen ? 'Wrong password' : explain(e), 'bad'); pw.input.focus() }
      }, pw.el), button('I forgot the password but have the recovery key', null, () => recover(tx, local, finish), 'link'))
    }
    function recover(tx: Transport, local: Local, finish: Finish) {
      const key = plain('Recovery key'), a = field('New Drive password', `At least ${num(PASSWORD_MIN)} characters. Four or more words that do not belong together are good.`), b = field('New password again')
      s.show('Open with the recovery key', form('Open', async () => {
        const bad = weak(a.input.value, b.input.value)
        if (bad) return s.say(bad, 'bad')
        try {
          s.say('Opening...')
          const secret = { recoveryKey: key.input.value }, word = a.input.value
          const drive = await Drive.open(tx, local, secret)
          await drive.setPassword(secret, word)
          done(await finish(drive, word))
        } catch (e) { s.say(e instanceof CannotOpen ? 'Wrong recovery key' : explain(e), 'bad') }
      }, key.el, a.el, b.el), button('Back', null, () => open(tx, local, finish), 'link'))
    }
    function create(tx: Transport, local: Local, finish: Finish) {
      const a = field('Drive password', `At least ${num(PASSWORD_MIN)} characters. Four or more words that do not belong together are good. Do not use your Telegram password.`), b = field('Password again')
      s.show('Create a new drive', h('p', { class: 'soft' }, 'There is no drive in this Telegram account yet. If there should be one, stop here: you may have logged in with another account.'), form('Create new drive', async () => {
        const bad = weak(a.input.value, b.input.value)
        if (bad) return s.say(bad, 'bad')
        try {
          s.say('Creating your drive...')
          const word = a.input.value, r = await Drive.create(tx, local, word)
          const session = await finish(r.drive, word)
          recoveryKey(r.recoveryKey, () => done(session))
        } catch (e) { s.say(explain(e), 'bad') }
      }, a.el, b.el))
    }
    function recoveryKey(key: string, next: () => void) {
      s.show('Write down the recovery key', keyNote(), h('pre', { id: 'recovery' }, key), copyKey(key),
        button('I wrote it down, open the drive', null, next, 'go wide'))
    }
    void hasVault(disk).then(yes => yes ? saved() : first())
  })
}
export const keyNote = () => h('p', {}, 'If you forget the password, this is the ', h('strong', {}, 'only way'), ' to open your files. It will not be shown again. Keep it on paper or in a password manager.')
export const copyKey = (key: string) => {
  const b = button('Copy', null, () => void navigator.clipboard.writeText(key).then(() => { b.lastElementChild!.textContent = 'Copied. Save it, then clear the clipboard.' }, () => getSelection()?.selectAllChildren(document.getElementById('recovery')!)), 'wide')
  return b
}
