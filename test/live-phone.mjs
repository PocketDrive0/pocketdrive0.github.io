// Login by phone number on the real Telegram account. The person types number and code into the test window themselves.
// Never prints or keeps what is typed. Ends the login at Telegram afterwards. Nothing is uploaded, no channel is made.
// node test/live-phone.mjs <build with VITE_AUTO> <work dir>        DRY=1: against the stand-in, types by itself
import fs from 'node:fs'
import { open, sleep, until } from './browser.mjs'
import { serve } from './server.mjs'

const [dist, work] = process.argv.slice(2), dry = process.env.DRY === '1', URL_ = 'http://127.0.0.1:5181/PocketDrive/'
const PHONE = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36'
const st = serve(5181, dist, {}, { github: true })
if (dry) st.phone = { number: '12025550143', code: '73915', log: [] }
// Cuts the connection of this page only, the way a phone does when another app comes to the front.
const HOOKS = `(()=>{window.pdConnecting=t=>{window.pdTg=t};const W=WebSocket,live=new Set();let cut=false,n=0;window.pdNet={set cut(v){cut=v;if(v)for(const s of [...live]){n++;s.close()}},get closed(){return n}};
window.WebSocket=new Proxy(W,{construct(T,a){const s=new T(...(cut?['wss://blocked.invalid/']:a));if(!cut){live.add(s);s.addEventListener('close',()=>live.delete(s))}return s}})})()`
let failed = 0
const check = (label, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} ${info}`) }
fs.rmSync(`${work}/phone-live`, { recursive: true, force: true, maxRetries: 5 })
const a = await open({ port: 9861, profile: `${work}/phone-live`, visible: !dry, rect: dry ? undefined : [260, 10, 520, 800] })
await a.call('Emulation.setUserAgentOverride', { userAgent: PHONE, platform: 'Android' })
await a.call('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS })
await a.call('Page.navigate', { url: URL_ })
await until(() => a.js(`!!document.querySelector('.gate h1')`), 10000)
const title = t => a.js(`(()=>{let b=document.getElementById('auto')||document.body.appendChild(Object.assign(document.createElement('div'),{id:'auto'}));b.textContent=${JSON.stringify(t)};b.style.cssText='position:fixed;z-index:99;top:0;left:0;right:0;background:#0b6e4f;color:#fff;padding:8px 14px;font-weight:700;text-align:center'})()`)
const look = () => a.js(`({h:document.querySelector('.gate h1')?.textContent??'',s:document.querySelector('.status')?.textContent??''})`)
await title('Test window. Log in with your phone number')
if (dry) { await a.type('api_id', '1'); await a.type('api_hash', '0'.repeat(32)); await a.click('Log in with phone number'); await a.type('Phone number', '+12025550143'); await a.click('Send me a code') }
console.log('READY')

let last = '', cutDone = false, codes = 0
const end = Date.now() + (dry ? 60_000 : 3 * 3600_000)
for (;;) {
  if (a.closed) { console.log('the test window was closed'); process.exit(3) }
  if (Date.now() > end) { console.log('nobody came'); await a.close(); process.exit(4) }
  const { h, s } = await look().catch(() => ({ h: '', s: '' })), now = `${h} | ${s}`
  if (now !== last) { last = now; console.log(new Date().toTimeString().slice(0, 8), now) }
  if (h === 'Enter the code' && !cutDone) {
    cutDone = true
    codes++
    await title('Connection test, please wait 10 seconds')
    await a.js(`window.pdNet.cut=true`)
    await sleep(dry ? 1500 : 7000)
    await a.js(`window.pdNet.cut=false`)
    await sleep(dry ? 200 : 2000)
    await title('Now type the code here')
    if (dry) { await a.type('Code', '73915'); await a.click('Continue') }
  }
  if (/^(Your drive was found|Create a new drive)$/.test(h)) break
  await sleep(300)
}
check('logged in with number and code, the connection was lost in between', cutDone, `connections cut: ${await a.js('window.pdNet.closed')}`)
if (!dry) {
  const calls = await a.js('window.pdCalls')
  console.log('asked of Telegram:', JSON.stringify(calls))
  check('the library asked for one code only, and for no QR code', calls['auth.sendCode'] >= 1 && !calls['auth.exportLoginToken'], `codes: ${calls['auth.sendCode']}`)
  check('the drive of the earlier test was found', last.startsWith('Your drive was found'))
  check('no phone number, code or key in the storage of the browser', await a.js(`indexedDB.databases().then(async d=>{for(const x of d){const n=await new Promise(r=>{const q=indexedDB.open(x.name);q.onsuccess=()=>{const s=[...q.result.objectStoreNames];if(!s.length)return r(0);const g=q.result.transaction(s[0]).objectStore(s[0]).count();g.onsuccess=()=>r(g.result)}});if(n)return false}return !localStorage.length&&!sessionStorage.length&&!document.cookie})`))
  const out = await a.js(`window.pdTg.logOut().then(()=>'ended',e=>'error '+(e.text??e.message))`)
  check('the test login was ended at Telegram', out === 'ended', out)
}
await title('Done. This window closes by itself')
await sleep(dry ? 100 : 2500)
await a.close()
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)
