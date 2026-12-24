// Login by phone number and code, in a real browser that pretends to be a phone. Telegram is the stand-in of server.mjs.
// node test/phone.mjs <mock build> <work dir> [scenario,scenario]      BROWSER=edge PORT_SHIFT=200 SHOTS=<dir>
import fs from 'node:fs'
import path from 'node:path'
import { open, openDrive, reopen, sleep, until } from './browser.mjs'
import { files, onDisk, quiet, say, stored } from './hands.mjs'
import { serve } from './server.mjs'

const [dist, work] = process.argv.slice(2), only = process.argv[4]?.split(','), shots = process.env.SHOTS
// The code is longer than a real one: five digits turn up by chance in the big files that Chrome downloads for itself.
const PW = 'correct horse battery staple', HASH = 'ab'.repeat(16), NUMBER = '12025550143', CODE = '7391546028', TWO = 'second-step-secret-9'
const PHONE = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36'
let failed = 0, port = 9400 + Number(process.env.PORT_SHIFT ?? 0)

async function scenario(name, job, mobile = true) {
  if (only && !only.includes(name)) return
  const base = (port += 10), st = serve(base, dist, { latency: () => 5 }, { github: true }), t = Date.now(), url = `http://127.0.0.1:${base}/PocketDrive/`, profile = `${work}/p${base}`
  st.phone = { number: NUMBER, code: CODE, log: [] }
  const check = (label, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${label} ${ok && typeof info === 'object' ? '' : typeof info === 'object' ? JSON.stringify(info) : info}`) }
  let a
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    a = await open({ port: base + 1, profile, browser: process.env.BROWSER ?? 'chrome' })
    if (mobile) {
      await a.call('Emulation.setUserAgentOverride', { userAgent: PHONE, platform: 'Android' })
      await a.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true })
      await a.call('Emulation.setTouchEmulationEnabled', { enabled: true })
    } else await a.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 760, deviceScaleFactor: 1, mobile: false })
    await a.call('Page.navigate', { url })
    await until(() => a.js(`!!document.querySelector('.gate h1')`), 8000)
    const h1 = () => a.js(`document.querySelector('.gate h1')?.textContent??''`), at = t => until(async () => await h1() === t, 6000)
    const status = () => a.js(`document.querySelector('.status')?.textContent??''`), told = re => until(async () => re.test(await status()), 6000)
    /** The first page, with real key presses. */
    const begin = async (button = 'Log in with phone number') => { await a.type('api_id', '4711'); await a.type('api_hash', HASH); await a.click(button) }
    const number = async (n = `+${NUMBER}`) => { await a.type('Phone number', n); await a.click('Send me a code') }
    const code = async (c = CODE) => { await a.type('Code', c); await a.click('Continue') }
    const shot = async (n) => { if (shots) await a.shot(`${shots}/${n}.png`) }
    const wide = () => a.js(`document.documentElement.scrollWidth>innerWidth||[...document.querySelectorAll('.gate button,.gate .line,.gate input,.gate p')].some(e=>{const r=e.getBoundingClientRect();return r.right>innerWidth+1||r.left<-1})`)
    await job({ st, w: st.phone, check, a, h1, at, status, told, begin, number, code, shot, wide, profile })
  } catch (e) { check('completed', false, `${e.message.slice(0, 500)} ${a?.logs.slice(-3).join(' | ')}`) }
  await a?.close()
  console.log(`      ${name}: ${((Date.now() - t) / 1000).toFixed(0)} s`)
}
const asked = (w, m) => w.log.filter(x => x._ === m)

await Promise.all([
  scenario('whole way', async ({ st, w, check, a, at, told, begin, number, code, shot, wide, profile }) => {
    w.password = TWO
    const buttons = () => a.js(`[...document.querySelectorAll('.gate button')].map(b=>b.textContent)`)
    check('on a phone the phone number comes first', (await buttons()).join() === 'Log in with phone number,Log in with QR code', await buttons())
    check('it speaks of a phone, not a PC', await a.js(`/on this phone/.test(document.body.innerText)&&!/PC/.test(document.body.innerText)`))
    check('nothing sticks out of the small screen', !await wide())
    await shot('1-first')
    await a.js(`document.querySelector('input[type=checkbox]').checked=true`)
    await begin()
    check('asks for the number', await at('Your phone number'))
    check('with the keyboard for phone numbers', await a.js(`document.querySelector('.line').inputMode`) === 'tel')
    for (const bad of ['02025550143', '2025550143', '+0202555014', '+88', 'abc']) { await number(bad); if (!await told(/with its country code/)) check(`"${bad}" is not sent`, false) }
    check('a number without its country code never leaves the page', !asked(w, 'auth.sendCode').length)
    await shot('2-number')
    await number('+12025550199')
    check('a wrong number: asked again, still there', await told(/does not know this number/) && await a.js(`document.querySelector('.line').textContent`) === '+12025550199' && !await wide())
    await number('+১ ২০২-৫৫৫-০১৪৩')
    check('Bengali digits, spaces and a dash are fine', await at('Enter the code') && asked(w, 'auth.sendCode').at(-1).phoneNumber === NUMBER)
    check('it says where the code is, and warns', await a.js(`/chat named Telegram/.test(document.body.innerText)&&/cancels a code that is sent/.test(document.body.innerText)`) && !await wide())
    await shot('3-code')
    await code('hello')
    check('letters are not sent', await told(/only digits/) && !asked(w, 'auth.signIn').length)
    await code('11111')
    check('a wrong code: says how many tries are left', await told(/not right\. 4 more tries/))
    await code('739-154-6028')
    check('then the 2-Step password', await at('One more step'))
    await a.type('Telegram 2-Step password', 'wrong'); await a.click('Continue')
    check('a wrong one is asked for again', await told(/Wrong password/))
    await shot('4-two-step')
    await a.type('Telegram 2-Step password', TWO); await a.click('Continue')
    check('logged in, a new drive can be made', await at('Create a new drive'))
    await openDrive(a, PW, true)
    const f = path.join(work, 'from-phone.txt')
    fs.writeFileSync(f, 'sent from the phone')
    await a.file(f, 0)
    await quiet(a)
    check('a file goes up', await files(a) === 1)
    await sleep(1500)
    check('the saved login is there', (await stored(a)).includes('vault'))
    check('later only the Drive password is needed', await reopen(a, PW) && await files(a) === 1 && st.sessions.size === 1)
    await a.click('Settings')
    check('the settings speak of a phone too', await say(a, /This phone/, 3000))
    check('neither number nor code goes along in the page address', !/\d{5}/.test((await a.js('location.href+document.title')).replace(/^\S+?\/PocketDrive/, '')))
    await a.close()
    await sleep(1200)
    const d = onDisk(profile, [['phone number', NUMBER], ['phone number', NUMBER.slice(3)], ['code', `${CODE}`], ['2-Step password', TWO], ['Drive password', PW], ['api_hash', HASH], ['session', 'MOCKSESSION-']])
    check(`nothing of it is readable on the disk (${d.n} files)`, d.n > 20 && !d.hits.length, d.hits)
  }),

  scenario('going back', async ({ st, w, check, a, at, status, begin, number, code }) => {
    await begin()
    await at('Your phone number')
    await a.click('Back')
    check('from the number: the first page, with what was typed', await at('Log in with Telegram') && await a.js(`document.querySelector('.line').textContent==='4711'&&document.querySelector('input[type=password]').value.length===32`) && !await status())
    await a.click('Log in with phone number'); await number()
    await at('Enter the code')
    await a.click('Back')
    check('from the code: the unused code is cancelled at Telegram', await at('Log in with Telegram') && await until(() => w.cancelled === 1, 4000))
    await a.click('Log in with phone number'); await number()
    check('codes are not asked for in a rush', await until(async () => /asked for less than a minute ago/.test(await status()), 4000) && asked(w, 'auth.sendCode').length === 1, await status())
    await sleep(3000)
    await a.click('Send me a code')
    await at('Enter the code')
    // goes back while Telegram is still checking: the login must not come through afterwards
    w.slow = 900
    await code()
    await sleep(150)
    await a.click('Back')
    await sleep(1600)
    check('back at the last moment: no login comes of it', await a.js(`document.querySelector('.gate h1').textContent`) === 'Log in with Telegram' && !st.sessions.size && !await status())
    st.holdQr = true
    await a.click('Log in with QR code')
    check('the QR code has a way back too', await at('Scan with your phone'))
    await a.click('Back')
    await at('Log in with Telegram')
    st.holdQr = false
    await sleep(500)
    check('and nothing comes of it either', await a.js(`document.querySelector('.gate h1').textContent`) === 'Log in with Telegram' && !st.sessions.size)
    await a.click('Log in with QR code')
    check('the QR code still works', await at('Create a new drive') && st.sessions.size === 1)
  }),

  scenario('when it fails', async ({ st, w, check, a, at, status, told, begin, number, code }) => {
    await begin()
    await number()
    await at('Enter the code')
    for (const left of ['4 more tries', '3 more tries', '2 more tries', 'One more try']) { await code('00000'); await told(new RegExp(left)) }
    await code('00000')
    check('five wrong codes: over, and the code is cancelled', await told(/Login failed: the code was wrong too often/) && w.cancelled === 1 && asked(w, 'auth.signIn').length === 5)
    const again = async () => { await sleep(3000); await a.click('Log in with phone number'); await number(); await at('Enter the code') }
    await again()
    w.expired = true
    await code()
    check('an expired code: says so, does not ask for ever', await told(/Login failed: this code is no longer valid/), await status())
    w.expired = false
    w.nobody = true
    await again(); await code()
    check('a number without Telegram', await told(/there is no Telegram account/) && !st.sessions.size, await status())
    w.nobody = false
    w.type = 'auth.sentCodeTypeEmailCode'
    await again()
    check('a code by email is announced', await a.js(`/email address of your Telegram account/.test(document.body.innerText)`))
    await code()
    check('and accepted', await at('Create a new drive') && st.sessions.size === 1)
    await a.js('location.reload()')
    await until(() => a.js(`!!document.querySelector('.gate .line')`), 6000)
    w.type = 'auth.sentCodeTypeSetUpEmailRequired'
    await begin(); await number()
    check('no code possible: the way out is named', await told(/Use the QR code/), await status())
    for (const [error, re] of [['PHONE_NUMBER_FLOOD', /too many codes\. Wait a day/], ['FLOOD_WAIT_7200', /asks to wait 2\.0 hours, until/], ['UPDATE_APP_TO_LOGIN', /Use the QR code/], ['PHONE_NUMBER_BANNED', /banned/]]) {
      w.sendError = error
      await sleep(3000)
      await a.click('Log in with phone number'); await number()
      check(error, await told(re), await status())
    }
  }),

  scenario('on a PC', async ({ check, a, at, begin, number, code, w, st, shot }) => {
    check('the QR code comes first', (await a.js(`[...document.querySelectorAll('.gate button')].map(b=>b.textContent).join()`)) === 'Log in with QR code,Log in with phone number')
    check('the words of the printed note are still right', await a.js(`/Keep me logged in on this PC/.test(document.body.innerText)`))
    await shot('5-pc')
    await begin(); await number()
    await at('Enter the code')
    await shot('6-pc-code')
    // a phone loses the connection when the person looks at the other app
    st.net.down = true
    await code()
    await sleep(4000)
    const banner = await a.js(`!document.getElementById('offline').hidden`)
    st.net.down = false
    check('a lost connection while the code is checked: it says so and goes on by itself', banner && await at('Create a new drive') && asked(w, 'auth.sendCode').length === 1)
    await openDrive(a, PW, true)
    check('not kept: nothing is stored in this browser', !(await stored(a).catch(() => [])).length)
    await a.click('Done, log out')
    await sleep(800)
    check('logging out ends the login at Telegram', !st.sessions.size)
  }, false),
])
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)
