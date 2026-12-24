// Automated run on the real Telegram account, through the real page. Uses its own two channels ("AutoTest <run>").
// Never prints credentials, passwords, names or session data.
// node test/live.mjs serve|login|<stage>[,<stage>...] <work dir> <media dir>
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { attach, open, openDrive, sleep, until } from './browser.mjs'
import { clickRow, drag, dropFiles, files, key, landed, list, onDisk, quiet, rnd, say, sha, spot, stored } from './hands.mjs'
import { serve } from './server.mjs'

const [stage, work, media] = process.argv.slice(2), dry = process.env.DRY === '1', solo = process.env.SOLO === '1' // one window, one QR code
const URL_ = 'http://127.0.0.1:5181/PocketDrive/', A = 9851, B = 9852
const PW = `${work}/drive-password`, down = path.resolve(work, 'down'), src = path.resolve(work, 'src')
const pw = () => fs.readFileSync(PW, 'utf8').split('\n').at(-1) // random, for the throw-away test drive only

// Lets a test cut the page's network without touching the computer's own connection.
const NET = `(()=>{const W=WebSocket,live=new Set();let cut=false;window.pdNet={set cut(v){cut=v;if(v)for(const s of [...live])s.close()},get cut(){return cut}};
window.WebSocket=new Proxy(W,{construct(T,a){const s=new T(...(cut?['wss://blocked.invalid/']:a));if(!cut){live.add(s);s.addEventListener('close',()=>live.delete(s))}return s}})})()`
const results = []
const check = (label, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} ${info}`) }
const wait = (f, ms, every) => until(f, ms, every)
const title = (p, t) => p.js(`document.title=${JSON.stringify(t)};(()=>{let b=document.getElementById('auto')||document.body.appendChild(Object.assign(document.createElement('div'),{id:'auto'}));b.textContent=${JSON.stringify(t)};b.style.cssText='position:fixed;z-index:99;top:0;left:0;right:0;background:#0b6e4f;color:#fff;padding:10px 16px;font-weight:700;text-align:center'})()`)
const ready = async (p) => { await p.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down, eventsEnabled: true }); return p }
/** Ends one test browser the hard way. Matches only this run's own profile folder. */
function killProfile(name) {
  const dir = path.resolve(work, name).replaceAll("'", "''")
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'chrome.exe','msedge.exe' -and $_.CommandLine -and $_.CommandLine.Contains('${dir}') -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { taskkill /F /T /PID $_.ProcessId | Out-Null }`])
}
const windows = { [A]: { profile: `${work}/profileA`, rect: [20, 20, 1000, 780] }, [B]: { profile: `${work}/profileB`, rect: [480, 40, 1000, 780], browser: 'edge' } }
const start = port => open({ port, url: URL_, preload: NET, keep: true, visible: !dry && stage === 'login', ...windows[port] }).then(ready)

if (stage === 'serve') {
  serve(5181, `${work}/auto`, dry ? { latency: () => 80 + Math.random() * 100 } : {})
  console.log('serving')
} else if (stage === 'login') {
  fs.writeFileSync(PW, crypto.randomBytes(18).toString('base64url'))
  for (const d of [down, src]) fs.mkdirSync(d, { recursive: true })
  const a = await start(A)
  const keep = p => p.js(`document.querySelector('input[type=checkbox]').checked=true`)
  await keep(a)
  await title(a, solo ? 'Test window: log in with your QR code' : 'Window 1 of 2: log in with your QR code')
  if (dry) { await a.field('api_id', '1'); await a.field('api_hash', '0'.repeat(32)); await a.click('Log in with QR code') }
  const past = p => wait(() => p.js(`[...document.querySelectorAll('h1')].some(h=>/Create a new drive|Your drive was found/.test(h.textContent))`), 3 * 3600_000, 700)
  if (!await past(a)) throw new Error('window A: no login')
  console.log('A logged in')
  const fresh = await a.js(`/Create a new drive/.test(document.querySelector('h1').textContent)`)
  if (!fresh) throw new Error('these test channels already exist, build with another VITE_AUTO number')
  await openDrive(a, pw(), true)
  await title(a, 'Done here, please leave this window open')
  if (solo) { a.detach(); console.log('READY'); setTimeout(() => process.exit(0), 200); await new Promise(() => {}) }
  // Copied from window to window in memory, never written or printed.
  const cred = dry ? { id: 1, hash: '0'.repeat(32) } : JSON.parse(await a.js(`window.pdTest.tx.tg.getApiCredentials().then(c=>JSON.stringify(c))`))
  const b = await start(B)
  await keep(b)
  await b.field('api_id', String(cred.id))
  await b.field('api_hash', cred.hash)
  await b.click('Log in with QR code')
  await title(b, 'Window 2 of 2: scan this QR code too')
  if (!await past(b)) throw new Error('window B: no login')
  console.log('B logged in')
  console.log('B opens the drive A made:', await openDrive(b, pw()))
  await title(b, 'Done here, please leave this window open')
  a.detach()
  b.detach()
  console.log('READY')
  setTimeout(() => process.exit(0), 200)
} else {
  /** Use the running window. If it was closed, open it again without showing it: the saved login needs no QR code. */
  const join = async (port) => {
    if (await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false)) return attach({ port, preload: NET, match: URL_ }).then(ready)
    const p = await start(port)
    if (!await openDrive(p, pw())) throw new Error('did not open again')
    console.log(`      window ${port === A ? 'A' : 'B'} was closed, opened again with the password alone`)
    return p
  }
  let a = await join(A)
  let b = solo ? undefined : await join(B), two = solo ? [a] : [a, b]
  if (process.env.RELOAD) {
    await Promise.all(two.map(async (p) => {
      await p.call('Page.navigate', { url: 'about:blank' })
      await sleep(300)
      await p.call('Page.navigate', { url: URL_ })
      if (!await openDrive(p, pw())) throw new Error('did not open')
    }))
  }
  for (const p of two) await p.js(`document.getElementById('auto')?.remove()`)
  const home = p => p.js(`window.pdTest.view.go({k:'dir',id:'root'})`)
  /** Which Telegram messages hold this file? And are they still there? */
  const vols = name => a.js(`[...window.pdTest.drive.tree.items.values()].filter(x=>x.f&&x.n===${JSON.stringify(name)}).flatMap(x=>x.f.vols)`)
  const alive = ids => a.js(`(async()=>{let n=0;for(const v of ${JSON.stringify(ids)})n+=(await window.pdTest.tx.history('files',{after:v-1,before:v+1})).length;return n})()`)
  const documents = () => a.js(`(async()=>{let n=0,before;for(;;){const p=await window.pdTest.tx.history('files',{before});if(!p.length)return n;n+=p.filter(m=>m.file).length;before=p.at(-1).id}})()`)
  const stages = {
    async files() {
      await home(a)
      const f = ['১ প্রথম.txt', 'second.bin', 'third.jpg'].map((n, i) => rnd(src, n, 40_000 + i)), big = rnd(src, 'big.bin', 20_000_000)
      let t = Date.now()
      await a.file([...f, big], 0)
      await quiet(a, 120000)
      check('chosen files arrive', await files(a) === 4, `${((Date.now() - t) / 1000).toFixed(1)} s for 20 MB`)
      t = Date.now()
      await clickRow(a, 'big.bin')
      await a.click('Download')
      const g = await landed(down, 'big.bin', 120000)
      check('downloaded file is exact', g && sha(g) === sha(big), `${((Date.now() - t) / 1000).toFixed(1)} s`)
      for (let i = 0; i < 14; i++) rnd(path.join(src, 'ফোল্ডার'), i % 2 ? `ভেতরে/${i}.txt` : `${i}.txt`, 3000 + i)
      await dropFiles(a, { x: 620, y: 420 }, [path.join(src, 'ফোল্ডার')])
      await wait(async () => await files(a) >= 18, 60000)
      await quiet(a)
      check('dropped folder arrives', await files(a) === 18)
      await clickRow(a, 'ফোল্ডার')
      await a.click('Download')
      const zip = await landed(down, 'ফোল্ডার.zip', 60000)
      const got = zip && JSON.parse(execFileSync('python', ['-I', '-X', 'utf8', '-c', 'import zipfile,hashlib,json,sys\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nprint(json.dumps({i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.is_dir()}))', zip], { encoding: 'utf8' }))
      check('and comes back as an exact ZIP', got && Object.keys(got).length === 14 && Object.entries(got).every(([n, h]) => sha(path.join(src, n)) === h))
    },
    /** Many small files: does Telegram slow us down? */
    async many() {
      const box = `অনেক ${Date.now() % 1000}`
      await home(a)
      for (let i = 0; i < 60; i++) rnd(path.join(src, box), `${i}.txt`, 2000 + i)
      const n = await files(a), t = Date.now()
      await dropFiles(a, { x: 620, y: 420 }, [path.join(src, box)])
      await wait(async () => await files(a) >= n + 60, 200000)
      await quiet(a)
      const waits = await a.js('JSON.stringify(window.pdTest.tx.stats.waits)')
      check('60 small files arrive', await files(a) === n + 60, `${((Date.now() - t) / 1000).toFixed(0)} s, slowed down by Telegram: ${waits}`)
      check('B has them all', await wait(async () => await files(b) === n + 60, 40000), `slowed down on B: ${await b.js('JSON.stringify(window.pdTest.tx.stats.waits)')}`)
    },
    async sync() {
      await Promise.all([home(a), home(b)])
      check('B lists the same', await wait(async () => String(await list(b)) === String(await list(a)), 15000))
      const ms = [], tag = `-${Date.now() % 1000}`
      for (let i = 0; i < 4; i++) {
        const [from, to] = i % 2 ? [b, a] : [a, b], t = Date.now()
        await from.js(`void window.pdTest.drive.mkdir('s${i}${tag}')`)
        ms.push(await wait(async () => (await list(to)).includes(`s${i}${tag}`), 20000, 25) ? Date.now() - t : -1)
      }
      check('a change shows up on the other PC', ms.every(x => x > 0), `${ms} ms`)
      await clickRow(b, `s0${tag}`)
      await key(b, 'F2')
      await b.type('New name', `নাম দিল B${tag}`)
      await key(b, 'Enter')
      check('B renames, A sees it', await wait(async () => (await list(a)).includes(`নাম দিল B${tag}`), 15000))
      if ((await list(a)).includes('second.bin')) await drag(a, await spot(a, 'second.bin'), await spot(a, `নাম দিল B${tag}`))
      check('A drags a file into a folder, B sees it', await wait(async () => !(await list(b)).includes('second.bin'), 15000))
    },
    async video() {
      await home(a)
      await a.file(`${media}/phone25.mp4`, 0)
      await quiet(a, 200000)
      await home(b)
      await wait(async () => (await list(b)).includes('phone25.mp4'), 15000)
      const t = Date.now()
      await clickRow(b, 'phone25.mp4', { count: 2 })
      check('B plays the video A uploaded', await wait(() => b.js(`document.querySelector('video')?.currentTime>0.1&&document.querySelector('video').videoWidth===1920`), 60000, 50), `${Date.now() - t} ms`)
      const ms = await b.js(`(async()=>{const v=document.querySelector('video'),out=[];for(const f of [.5,.9,.1]){const t=performance.now(),s=new Promise(r=>{v.addEventListener('seeked',r,{once:true});setTimeout(r,30000)});v.currentTime=v.duration*f;await s;out.push(Math.round(performance.now()-t))}return out})()`)
      check('jumps', ms.every(x => x < 29000), `${ms} ms`)
      await b.click('Close')
      check('player closes', await wait(() => b.js(`!document.querySelector('video')`), 3000))
    },
    async interrupted() {
      const name = `half-${Date.now() % 100000}.bin`
      await home(a)
      const f = rnd(src, name, 20_000_000), job = `window.pdTest.queue.jobs.find(j=>j.src.name==='${name}')`
      await a.file(f, 0)
      await wait(() => a.js(`${job}?.bytes>4e6`), 60000, 40)
      await a.js(`window.pdTest.queue.pause(${job})`)
      await sleep(1500)
      const held = await a.js(`${job}.bytes`)
      await a.js(`window.pdTest.queue.resume(${job})`)
      await wait(() => a.js(`${job}?.bytes>9e6`), 60000, 40)
      check('pause and go on', held > 0 && held < 2e7, `${(held / 1e6).toFixed(1)} MB when paused`)
      if (!dry) { await a.js('window.pdNet.cut=true'); await sleep(6000); await a.js('window.pdNet.cut=false'); await wait(() => a.js(`${job}?.bytes>11e6`), 60000, 40) }
      await a.call('Page.navigate', { url: 'about:blank' })
      await wait(async () => await a.js('location.href') === 'about:blank')
      await a.call('Page.navigate', { url: URL_ })
      const t = Date.now()
      check('after closing the tab the password alone opens the drive', await openDrive(a, pw()), `${((Date.now() - t) / 1000).toFixed(1)} s`)
      check('it offers to finish the upload', await say(a, /1 upload did not finish last time/, 10000))
      await a.file(f, 2)
      await quiet(a, 120000)
      await a.js(`window.pdTest.view.go({k:'dir',id:'root'})`)
      await clickRow(a, name)
      await a.click('Download')
      const g = await landed(down, name, 120000)
      check('the finished file is exact, one document', g && sha(g) === sha(f) && (await vols(name)).length === 1)
    },
    async trash() {
      await home(a)
      const all = await documents(), gone = await vols('third.jpg'), stay = await vols('big.bin')
      check('before: both files are on Telegram', gone.length === 1 && await alive(gone) === 1 && await alive(stay) === 1)
      await clickRow(a, 'third.jpg')
      await key(a, 'Delete')
      await wait(async () => !(await list(a)).includes('third.jpg'))
      check('in the trash it still exists on Telegram', await alive(gone) === 1)
      await a.js(`document.querySelector('.place[data-k=bin]').click()`)
      await wait(async () => String(await list(a)) === 'third.jpg')
      await clickRow(a, 'third.jpg')
      await a.click('Restore')
      check('it can be restored', await wait(async () => !(await list(a)).length))
      await home(a)
      await clickRow(a, 'third.jpg')
      await key(a, 'Delete')
      await wait(async () => !(await list(a)).includes('third.jpg'))
      await a.js(`document.querySelector('.place[data-k=bin]').click()`)
      await wait(async () => String(await list(a)) === 'third.jpg') // nothing but our own test file is in there
      await a.click('Empty Trash')
      await wait(() => a.js(`!!document.querySelector('dialog[open]')`))
      await a.js(`document.querySelector('dialog footer .danger').click()`)
      check('deleting for ever removes it from Telegram', await wait(async () => await alive(gone) === 0, 20000))
      check('and nothing else', await alive(stay) === 1 && await documents() === all - 1)
      check('B no longer lists it', await wait(() => b.js(`![...window.pdTest.drive.tree.items.values()].some(x=>x.n==='third.jpg')`), 20000))
      const h = await a.js(`window.pdTest.drive.check().then(r=>[r.missing.length,r.unlisted.length,window.pdTest.drive.unreadable])`)
      check('drive check: nothing missing, nothing left over', String(h) === '0,0,0', String(h))
    },
    async password() {
      const old = pw(), next = crypto.randomBytes(18).toString('base64url')
      await a.click('Settings')
      await a.js(`document.querySelectorAll('dialog details')[0].open=true`)
      await a.field('Current password', old)
      await a.field('New password', next)
      await a.js(`(()=>{const l=[...document.querySelectorAll('dialog label')].find(l=>l.textContent==='New password again');l.querySelector('input').value=${JSON.stringify(next)}})()`)
      fs.appendFileSync(PW, `\n${next}`)
      await a.click('Change password')
      check('password changes', await say(a, /Password changed/, 30000))
      await a.click('Close')
      check('B is told', await say(b, /password was changed on another PC/, 20000))
      await b.click('OK')
      await b.field('Drive password', old)
      await b.click('Open')
      await b.field('New Drive password', next)
      await b.click('Open')
      check('B opens with the new one', await wait(() => b.js('!!window.pdTest'), 40000))
      const locks = await a.js(`(async()=>{let n=0,before;for(;;){const p=await window.pdTest.tx.history('index',{before});if(!p.length)return n;n+=p.filter(m=>m.text.startsWith('PD1K:')).length;before=p.at(-1).id}})()`)
      check('only one lock is left on Telegram', locks === 1)
    },
    async safety() {
      // Held in memory for the search only. Only yes or no is printed.
      const s = JSON.parse(await b.js(`(async()=>{const t=window.pdTest.tx,s=await t.session();const c=t.tg?await t.tg.getApiCredentials():{hash:'-'.repeat(32)};return JSON.stringify({s,h:c.hash})})()`))
      b.detach()
      killProfile('profileB')
      await sleep(2500)
      const d = onDisk(`${work}/profileB`, [['password', pw()], ['session', s.s.slice(-60)], ['session', s.s.slice(40, 100)], ...(dry ? [] : [['api_hash', s.h]]), ['file name', 'নাম দিল B']])
      check('after a sudden kill: no secret in the browser profile', !d.hits.length, `${d.n} files${d.hits.length ? `: ${d.hits.map(h => h.split(' in ')[0])}` : ''}`)
      b = await start(B)
      check('and the password alone opens it', await openDrive(b, pw()))
      const t = await a.js(`(async()=>{const tx=window.pdTest.tx,all=[...await tx.history('index',{}),...await tx.history('files',{})];return {n:all.length,leak:all.some(m=>/\\.mp4|\\.bin.*\\.bin|ফোল্ডার|"n":|"sha"/.test(m.text))}})()`)
      check('names on Telegram are unreadable', !t.leak, `${t.n} messages`)
      const out = await a.js(`Promise.all([fetch('https://example.com/',{mode:'no-cors'}).then(()=>1,()=>0),new Promise(r=>{const i=new Image();i.onload=()=>r(1);i.onerror=()=>r(0);i.src='https://example.com/x.png'})])`)
      check('the page cannot send data anywhere else', out.every(x => x === 0))
      check('no page errors', ![...a.logs, ...b.logs].some(l => l.startsWith('EXCEPTION')), [...a.logs, ...b.logs].filter(l => l.startsWith('EXCEPTION')).join().slice(0, 300))
      await a.js('window.pdTest.idle(60*60000)')
      check('locks by itself when unused', await wait(async () => /Open your drive/.test(await a.text()), 6000))
      check('and opens again', await openDrive(a, pw()))
    },
    /** Phase 3: pictures, PDF, player. About 60 MB up and 30 MB down. */
    async look() {
      const pics = () => a.js(`[...document.querySelectorAll('.row')].filter(r=>r.querySelector('.pic img')?.naturalWidth).length`), rows = () => a.js(`document.querySelectorAll('.row').length`)
      const video = x => a.js(`(v=>${x})(document.querySelector('.viewer video'))`), got = () => a.js('window.pdBytes')
      const shut = async () => { await a.click('Close'); await wait(() => a.js(`!document.querySelector('.viewer')`), 3000) }
      const waits = () => a.js('JSON.stringify(window.pdTest.tx.stats.waits)')
      // counts what is really fetched from Telegram
      const count = () => a.js(`(()=>{const t=window.pdTest.tx,g=t.getRange.bind(t);window.pdBytes=0;window.pdGets=0;t.getRange=async(...x)=>{const r=await g(...x);window.pdBytes+=r.length;window.pdGets++;return r}})()`)
      await a.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
      await home(a)
      await count()
      const name = f => path.basename(f), album = ['photo1.jpg', 'photo2.jpg', 'transparent.png', 'web.webp', 'moving.gif'].map(n => `${media}/album/${n}`)
      let t = Date.now()
      await a.file([...album, ...['live.pdf', 'live.mp4', 'live.srt'].map(n => `${media}/${n}`)], 0)
      await quiet(a, 200000)
      check('everything arrives', await files(a) === 8, `${((Date.now() - t) / 1000).toFixed(0)} s`)
      check('each with a small picture, except the text file', await wait(async () => await pics() === 7, 5000), `${await pics()}`)
      check('one document per file', await documents() === 8)
      for (const f of ['photo1.jpg', 'live.pdf']) {
        await clickRow(a, f)
        await a.click('Download')
        const g = await landed(down, f, 90000)
        check(`${f} comes back exactly, although its picture travels with it`, g && sha(g) === sha([...album, `${media}/live.pdf`].find(x => name(x) === f)))
      }
      await dropFiles(a, { x: 620, y: 420 }, [`${media}/few`])
      await wait(async () => await files(a) >= 48, 90000)
      await quiet(a, 90000)
      check('a folder with 40 photos', await files(a) === 48, `Telegram said slow down: ${await waits()}`)
      // Like another PC: nothing on this disk, so all the small pictures have to come from Telegram.
      await sleep(1800)
      await a.js(`new Promise((r,j)=>{const q=indexedDB.open('pocketdrive');q.onsuccess=()=>{const s=q.result.transaction('kv','readwrite'),o=s.objectStore('kv'),k=o.getAllKeys();k.onsuccess=()=>k.result.filter(x=>String(x).startsWith('th:')).forEach(x=>o.delete(x));s.oncomplete=()=>r();s.onerror=j}})`)
      await a.call('Page.navigate', { url: 'about:blank' })
      await wait(async () => await a.js('location.href') === 'about:blank')
      await a.call('Page.navigate', { url: URL_ })
      if (!await openDrive(a, pw())) throw new Error('did not open')
      await count()
      check('small pictures come from Telegram', await wait(async () => await pics() === 7, 20000, 40), `${await pics()}`)
      if (!await a.js(`!!document.querySelector('.list.tiles')`)) await a.click('Show as pictures')
      t = Date.now()
      await a.js(`(()=>{const d=window.pdTest.drive.tree;window.pdTest.view.go({k:'dir',id:d.list('root').find(i=>d.isDir(i))})})()`)
      check('a full screen of tiles', await wait(async () => await pics() === await rows() && await rows() >= 20, 30000, 40), `${await rows()} in ${Date.now() - t} ms, slow down: ${await waits()}`)
      await home(a)
      // a photo
      t = Date.now()
      await clickRow(a, 'photo2.jpg', { count: 2 })
      const photo = `(i=>i?.naturalWidth)(document.querySelector('.viewer .photo:not(.blur)'))`
      check('a 3.7 MB photo opens, upright', await wait(async () => await a.js(photo) === 3024, 30000, 40), `${Date.now() - t} ms`)
      await sleep(1500)
      t = Date.now()
      await key(a, 'ArrowRight', 0, { n: 39 })
      check('the next one', await wait(async () => await a.js(photo) === 900, 20000, 20), `${Date.now() - t} ms`)
      await shut()
      // PDF
      let before = await got()
      t = Date.now()
      await clickRow(a, 'live.pdf', { count: 2 })
      const page = n => a.js(`(()=>{const g=document.querySelector('.page[data-page-number="${n}"]');return g?.querySelector('canvas')?.width>0&&!!g.querySelector('.textLayer')?.textContent.includes('Page ${n}')})()`)
      check('PDF: first page', await wait(() => page(1), 40000, 40), `${Date.now() - t} ms, ${((await got() - before) / 1e6).toFixed(1)} of ${(fs.statSync(`${media}/live.pdf`).size / 1e6).toFixed(0)} MB fetched`)
      t = Date.now()
      await a.js(`document.querySelector('.pdf').scrollTop=document.querySelector('.pdf').scrollHeight*0.985`)
      check('PDF: jump to the last page', await wait(() => page(60), 40000, 40), `${Date.now() - t} ms`)
      await shut()
      // video
      t = Date.now()
      await clickRow(a, 'live.mp4', { count: 2 })
      check('video plays', await wait(() => video('v.currentTime>0.1&&v.videoWidth===1280'), 40000, 40), `${Date.now() - t} ms`)
      check('subtitles', await wait(() => video(`v.textTracks[0]?.activeCues?.[0]?.text.startsWith('বাংলা subtitle')`), 15000))
      const steps = []
      for (const f of [0.8, 0.3]) {
        t = Date.now()
        await a.js(`(()=>{const r=document.querySelector('.seek');r.value=${f}*r.max;r.dispatchEvent(new Event('input'));r.dispatchEvent(new Event('change'))})()`)
        await wait(() => video(`!v.seeking&&Math.abs(v.currentTime/v.duration-${f})<0.05`), 30000, 40)
        steps.push(Date.now() - t)
      }
      const at0 = await video('v.currentTime')
      for (let i = 0; i < 4; i++) await key(a, 'ArrowRight', 0, { n: 39 })
      t = Date.now()
      check('four quick steps are forty seconds', await wait(() => video(`!v.seeking&&v.currentTime>${at0 + 38}`), 30000, 40), `${Date.now() - t} ms, jumps ${steps} ms`)
      const run = await a.js(`(async()=>{const v=document.querySelector('.viewer video'),from=v.currentTime,t=performance.now();await new Promise(r=>setTimeout(r,8000));return [v.currentTime-from,(performance.now()-t)/1000]})()`)
      check('and it keeps playing', run[0] > run[1] - 1.5, `${run[0].toFixed(1)} of ${run[1].toFixed(1)} s`)
      const left = await video('v.currentTime')
      await shut()
      await sleep(1500)
      check('where it was left is in the index', await wait(() => a.js(`[...window.pdTest.drive.tree.items.values()].some(x=>x.s&&Math.abs(x.s[0]-${left})<4)`), 8000))
      await clickRow(a, 'live.mp4', { count: 2 })
      check('it goes on from there', await wait(() => video(`v.currentTime>${left - 4}`), 30000), `${left.toFixed(0)} s`)
      await shut()
      const h = await a.js(`window.pdTest.drive.check().then(r=>[r.missing.length,r.unlisted.length,window.pdTest.drive.unreadable])`)
      check('drive check: nothing missing, nothing left over', String(h) === '0,0,0', String(h))
      const secret = JSON.parse(await a.js(`(async()=>{const t=window.pdTest.tx,s=await t.session();return JSON.stringify({s,h:t.tg?(await t.tg.getApiCredentials()).hash:'-'.repeat(32)})})()`))
      check('no page errors', !a.logs.some(l => /EXCEPTION|Content Security/.test(l)), a.logs.filter(l => /EXCEPTION|Content Security/.test(l)).join().slice(0, 300))
      console.log(`      fetched after the reload: ${((await got()) / 1e6).toFixed(0)} MB in ${await a.js('window.pdGets')} requests`)
      a.detach()
      killProfile('profileA')
      await sleep(2500)
      const d = onDisk(`${work}/profileA`, [['password', pw()], ['session', secret.s.slice(-60)], ...(dry ? [] : [['api_hash', secret.h]]), ['photo', 'EXIFSECRETqzx7'], ['name', 'transparent.png'], ['subtitle', 'বাংলা subtitle 3']])
      check('after a sudden kill: no secret, no picture, no name on the disk', !d.hits.length, `${d.n} files${d.hits.length ? `: ${d.hits.map(x => x.split(' in ')[0])}` : ''}`)
      a = await start(A)
      check('and the password alone opens it', await openDrive(a, pw()))
    },
    /** Leaves nothing of ours behind: every file here was uploaded by this script. Then both logins end. */
    async finish() {
      const n = await documents()
      await a.js(`(async()=>{const d=window.pdTest.drive;await d.purge(d.tree.children('root'))})()`)
      check('all test files are deleted from Telegram', await wait(async () => await documents() === 0, 30000), `${n} documents`)
      for (const [name, p] of solo ? [['A', a]] : [['B', b], ['A', a]]) {
        await p.click('Settings')
        await p.click('Logout')
        check(`${name} logged out, nothing stored`, await wait(async () => /Log in with Telegram/.test(await p.text()), 20000) && !(await stored(p)).length, String(await stored(p)))
      }
      await Promise.all([a, ...(solo ? [] : [b])].map(p => p.close()))
    },
  }
  for (const s of stage.split(',')) {
    const t = Date.now()
    try { await stages[s]() } catch (e) { check(`${s} completed`, false, e.message.slice(0, 500)) }
    console.log(`      [${s} ${((Date.now() - t) / 1000).toFixed(0)} s]`)
  }
  if (!stage.includes('finish') && !stage.includes('look')) console.log('      Telegram "slow down" answers:', await a.js('window.pdTest?JSON.stringify(window.pdTest.tx.stats.waits):"-"'))
  setTimeout(() => process.exit(results.every(Boolean) ? 0 : 1), 200)
}
