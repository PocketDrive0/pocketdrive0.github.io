import { CannotOpen } from '../crypto.ts'
import { weak } from '../password.ts'
import { hasVault, openVault, saveVault } from '../vault.ts'
import { HERE, button, confirmBox, dialog, h, many, num, size, toast } from './dom.ts'
import type { Session } from './login.ts'
import { copyKey, explain, keyNote } from './login.ts'

export const LOCK_CHOICES = [5, 15, 60, 0]
export const lockAfter = async (s: Session) => await s.local.get<number>('lock-after') ?? 15

export function settings(s: Session, act: { lock(): void, logout(): void, lockChanged(min: number): void }) {
  const field = (label: string) => { const input = h('input', { type: 'password', autocomplete: 'off' }); return { input, el: h('label', {}, h('span', {}, label), input) } }
  const files = [...s.drive.tree.items.values()].filter(x => x.f), bytes = files.reduce((n, x) => n + x.f!.size, 0)

  // password
  const old = field('Current password'), a = field('New password'), b = field('New password again'), said = h('p', { class: 'status', role: 'status' })
  const say = (t: string, cls = '') => { said.textContent = t; said.className = `status ${cls}` }
  const pwForm = h('form', { onsubmit: async (e: Event) => {
    e.preventDefault()
    const was = old.input.value, now = a.input.value, bad = weak(now, b.input.value)
    if (bad) return say(bad, 'bad')
    try {
      say('Changing...')
      await s.drive.setPassword({ password: was }, now)
      if (!s.guest && await hasVault(s.local)) await saveVault(s.local, now, await openVault(s.local, was))
      for (const f of [old, a, b]) f.input.value = ''
      say('Password changed. Other PCs will ask for the new one next time. If somebody may know the old one, also open Telegram on your phone, go to Settings, then Devices, and end the logins that you do not use.', 'ok')
    } catch (x) { say(x instanceof CannotOpen ? 'The current password is not right' : explain(x), 'bad') }
  } }, old.el, a.el, b.el, h('button', { type: 'submit' }, 'Change password'), said)

  // recovery key
  const pw = field('Drive password'), keyBox = h('div'), keySaid = h('p', { class: 'status', role: 'status' })
  const keyForm = h('form', { onsubmit: async (e: Event) => {
    e.preventDefault()
    if (!await confirmBox('Create a new recovery key?', ['The old recovery key will stop working.'], 'Create')) return
    try {
      const key = await s.drive.newRecoveryKey(pw.input.value)
      pw.input.value = ''
      keySaid.textContent = ''
      keyBox.replaceChildren(keyNote(), h('pre', { id: 'recovery' }, key), copyKey(key))
    } catch (x) { keySaid.textContent = x instanceof CannotOpen ? 'Wrong password' : explain(x); keySaid.className = 'status bad' }
  } }, h('p', { class: 'soft' }, 'If the old one is lost or someone has seen it, create a new one.'), pw.el, h('button', { type: 'submit' }, 'New recovery key'), keySaid, keyBox)

  // health
  const health = h('p', { class: 'status', role: 'status' })
  const check = button('Check my drive', null, async () => {
    check.disabled = true
    health.textContent = 'Comparing with Telegram...'
    try {
      const r = await s.drive.check()
      health.textContent = r.missing.length ? `${many(r.missing.length, 'file')} missing on Telegram: ${r.missing.slice(0, 5).map(id => s.drive.tree.items.get(id)!.n).join(', ')}` : `Everything is fine: ${many(files.length, 'file')} on Telegram.`
      health.className = `status ${r.missing.length ? 'bad' : 'ok'}`
      if (r.lost.length) health.append(` Found ${many(r.lost.length, 'file')} on Telegram outside the list. `, button('Add to the list', null, async () => { const n = await s.drive.recover(); toast(`${many(n, 'file')} added to the "Recovered" folder`); health.textContent = '' }, 'link'))
    } catch (x) { health.textContent = explain(x); health.className = 'status bad' } finally { check.disabled = false }
  })

  const lock = h('select', { onchange: () => { const n = Number(lock.value); void s.local.set('lock-after', n); act.lockChanged(n) } },
    ...LOCK_CHOICES.map(n => h('option', { value: n }, n ? `After ${num(n)} minutes` : 'Never')))
  void lockAfter(s).then((n) => { lock.value = String(n) })
  const part = (title: string, ...kids: (Node | string)[]) => h('section', {}, h('h3', {}, title), ...kids)
  const more = (title: string, form: Node) => h('details', {}, h('summary', {}, title), form)
  dialog('Settings', [
    part('Drive', h('p', {}, `${many(files.length, 'file')}, ${size(bytes)}`), h('div', { class: 'btns' }, check), health),
    part('Security', h('label', {}, h('span', {}, s.guest ? 'Log out by itself when not used' : 'Lock by itself when not used'), lock), more('Change Drive password', pwForm), more('New recovery key', keyForm)),
    part(`This ${HERE}`, h('p', { class: 'soft' }, s.guest ? `Nothing was saved on this ${HERE}. Always log out when you are done.` : `After locking, only the password is needed. Logging out removes the login from this ${HERE}, and you have to log in with Telegram again.`),
      h('div', { class: 'btns' }, s.guest ? '' : button('Lock now', 'lock', act.lock), button('Logout', 'logout', act.logout))),
  ], [], 'settings')
}
