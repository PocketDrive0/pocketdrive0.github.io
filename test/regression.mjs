// Uses the real page in real browsers against the stand-in for Telegram.
// node test/regression.mjs <mock build> <media dir> <work dir> [scenario,scenario]
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { enter, open, openDrive, reopen, sleep, until } from './browser.mjs'
import { banner, clickRow, drag, dropFiles, files, key, landed, list, onDisk, quiet, rnd, say, sha, spot, stored } from './hands.mjs'
import { serve } from './server.mjs'

const [dist, media, work] = process.argv.slice(2), only = process.argv[5]?.split(',')
let failed = 0, port = 9600 + Number(process.env.PORT_SHIFT ?? 0) // lets several runs work side by side
const PW = 'correct horse battery staple', OTHER = 'marble window under seven rivers'
const jitter = (spikes = 0) => () => 80 + Math.random() * 150 + (Math.random() < spikes ? 1500 + Math.random() * 1000 : 0)

async function scenario(name, net, job, devices = 1) {
  if (only && !only.includes(name)) return
  const base = (port += 10), st = serve(base, dist, net), pages = [], t = Date.now(), url = `http://127.0.0.1:${base}/PocketDrive/`
  const check = (label, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${label} ${info}`) }
  const down = path.resolve(work, `down${base}`)
  try {
    fs.rmSync(down, { recursive: true, force: true })
    fs.mkdirSync(down, { recursive: true })
    // always a brand-new browser: a profile left by an earlier run would still have its saved login
    for (let i = 0; i < devices; i++) fs.rmSync(`${work}/p${base}_${i}`, { recursive: true, force: true, maxRetries: 5 })
    for (let i = 0; i < devices; i++) {
      const p = await open({ port: base + 1 + i, profile: `${work}/p${base}_${i}`, url, browser: i ? 'edge' : 'chrome' })
      await p.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down, eventsEnabled: true })
      pages.push(p)
    }
    await job({ st, check, a: pages[0], b: pages[1], profile: `${work}/p${base}_0`, url, down })
    check('no Telegram rule broken', !st.tg.broken.length, st.tg.broken.slice(0, 3).join())
    const bad = pages.flatMap(p => p.logs).filter(l => /EXCEPTION|Content Security/.test(l))
    check('no page errors', !bad.length, bad.slice(0, 3).join())
    const strange = pages.flatMap(p => p.downloads).filter(u => !u.startsWith(url))
    if (strange.length) console.log(`      ${name}: the browser itself also fetched ${[...new Set(strange.map(u => new URL(u).host + new URL(u).pathname.slice(0, 40)))]}`)
  } catch (e) { check('completed', false, e.message.slice(0, 700)) }
  await Promise.all(pages.map(p => p.close()))
  console.log(`      ${name}: ${((Date.now() - t) / 1000).toFixed(0)} s`)
}

await Promise.all([
  scenario('mouse and keyboard', { latency: () => 20 }, async ({ st, check, a, down }) => {
    await enter(a, PW, { create: true })
    const src = path.join(down, 'src')
    const f = ['b.txt', 'a.txt', 'c.txt'].map((n, i) => rnd(src, n, 5000 + i))
    await a.file(f, 0)
    await quiet(a)
    check('chosen files arrive, sorted by name', String(await list(a)) === 'a.txt,b.txt,c.txt')
    // new folder through the button and the dialog
    await a.click('New')
    await a.click('New folder')
    await a.field('Name', 'a.txt')
    await a.click('Create')
    check('a used name is refused', await say(a, /already used here/, 3000))
    await a.field('Name', 'নথি')
    await a.click('Create')
    await until(async () => (await list(a)).includes('নথি'))
    check('folders come first', (await list(a))[0] === 'নথি')
    await clickRow(a, 'a.txt')
    await clickRow(a, 'c.txt', { mod: 8 })
    check('shift selects a range', await a.js('window.pdTest.view.sel.size') === 3)
    await clickRow(a, 'b.txt', { mod: 2 })
    check('ctrl takes one away', await a.js('window.pdTest.view.sel.size') === 2)
    await drag(a, await spot(a, 'a.txt'), await spot(a, 'নথি'))
    check('dragging moves the selection into a folder', String(await list(a)) === 'নথি,b.txt')
    await a.click('Undo')
    check('undo brings it back', await until(async () => String(await list(a)) === 'নথি,a.txt,b.txt,c.txt'))
    await clickRow(a, 'নথি', { count: 2 })
    check('double click opens a folder', await a.js(`document.querySelector('.crumbs h1')?.textContent`) === 'নথি')
    await a.js('history.back()')
    check('browser back returns', await until(async () => (await list(a)).length === 4))
    // keyboard only
    await clickRow(a, 'a.txt')
    await key(a, 'ArrowDown')
    await key(a, 'F2')
    await a.field('New name', 'বদলানো নাম.txt')
    await key(a, 'Enter')
    check('F2 and Enter rename', await until(async () => (await list(a)).includes('বদলানো নাম.txt')))
    await clickRow(a, 'a.txt')
    await key(a, 'Delete')
    check('Delete sends to trash', await until(async () => !(await list(a)).includes('a.txt')))
    await key(a, 'a', 2)
    check('Ctrl+A selects all', await a.js('window.pdTest.view.sel.size') === 3)
    await key(a, 'Escape')
    // right click
    await clickRow(a, 'c.txt', { button: 'right' })
    await a.click('Move')
    await a.js(`[...document.querySelectorAll('.folders button')].find(b=>b.textContent.includes('নথি')).click()`)
    await a.click('Move here')
    check('move without dragging', await until(async () => !(await list(a)).includes('c.txt')))
    await a.js(`(()=>{const s=document.querySelector('.search .line');s.textContent='C.TX';s.dispatchEvent(new Event('input'))})()`)
    check('search finds it inside the folder', await until(async () => String(await list(a)) === 'c.txt'))
    await a.js(`(()=>{const s=document.querySelector('.search .line');s.textContent='';s.dispatchEvent(new Event('input'))})()`)
    // trash and deleting for ever
    await until(async () => (await list(a)).length === 2)
    const docs = st.tg.channels.files.length
    await a.js(`document.querySelector('.place[data-k=bin]').click()`)
    check('trash shows it', await until(async () => String(await list(a)) === 'a.txt'))
    await a.click('Empty Trash')
    await a.click('Cancel')
    check('cancel deletes nothing', st.tg.channels.files.length === docs)
    await a.click('Empty Trash')
    await until(() => a.js(`!!document.querySelector('dialog[open]')`))
    await a.js(`document.querySelector('dialog footer .danger').click()`)
    check('confirming deletes exactly one file on Telegram too', await until(() => st.tg.channels.files.length === docs - 1) && await files(a) === 2)
  }),
  scenario('folders from the PC', { latency: () => 15 }, async ({ st, check, a, down }) => {
    await enter(a, PW, { create: true })
    const src = path.join(down, 'src', 'ছবি'), tree = { 'নদী.jpg': 300_000, 'ভেতরে/x.bin': 700_000, 'ভেতরে/আরও/y.txt': 10, 'ভেতরে/খালি.txt': 0 }
    for (const [n, s] of Object.entries(tree)) rnd(src, n, s)
    fs.mkdirSync(path.join(src, 'ফাঁকা folder'))
    for (let i = 0; i < 130; i++) rnd(src, `many/${i}.txt`, 100 + i) // more than the browser lists in one go
    const mid = { x: 560, y: 420 }
    check('says where it will land', /My Drive/.test(await dropFiles(a, mid, [src])))
    await until(async () => await a.js('window.pdTest.queue.jobs.length') === 134)
    await quiet(a)
    const want = Object.keys(tree).length + 130
    check('a dropped folder arrives with everything in it', await files(a) === want, `${await files(a)} files`)
    const dirs = await a.js(`[...window.pdTest.drive.tree.items.values()].filter(x=>!x.f).map(x=>x.n).sort().join()`)
    check('and all its folders, also the empty one', dirs.split(',').length === 5 && dirs.includes('ফাঁকা folder'), dirs)
    await dropFiles(a, mid, [src])
    await until(async () => await a.js('window.pdTest.queue.jobs.length') >= 268)
    await quiet(a)
    check('dropping it again makes no copies', await files(a) === want && st.tg.channels.files.length === want - 1)
    // the whole folder back as a ZIP
    await clickRow(a, 'ছবি')
    await a.click('Download')
    const zip = await landed(down, 'ছবি.zip')
    check('folder downloads as one ZIP', !!zip)
    const { execFileSync } = await import('node:child_process')
    const got = JSON.parse(execFileSync('python', ['-I', '-X', 'utf8', '-c', 'import zipfile,hashlib,json,sys\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nprint(json.dumps({i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.is_dir()}))', zip], { encoding: 'utf8' }))
    check('every file in the ZIP is exact', Object.keys(got).length === want && Object.keys(tree).every(n => got[`ছবি/${n}`] === sha(path.join(src, n))))
  }),
  scenario('transfers', { latency: () => 120 }, async ({ st, check, a, down }) => {
    await enter(a, PW, { create: true, remember: true })
    const src = path.join(down, 'src'), big = rnd(src, 'বড় ফাইল (১).bin', 30_000_000), two = rnd(src, 'two.bin', 9_000_000)
    await a.file([big, two], 0)
    await until(() => st.tg.sent >= 12)
    await a.click('Pause')
    check('paused, the next one goes on', await until(async () => (await a.js(`window.pdTest.queue.jobs.map(j=>j.state).join()`)) === 'paused,running'))
    await until(async () => (await a.js(`window.pdTest.queue.jobs[1].state`)) === 'done')
    // close the tab in the middle
    await a.call('Page.navigate', { url: 'about:blank' })
    await until(async () => await a.js('location.href') === 'about:blank')
    await a.call('Page.navigate', { url: `http://127.0.0.1:${st.port}/PocketDrive/` })
    await openDrive(a, PW)
    check('next visit offers to finish it', await say(a, /1 upload did not finish last time/, 5000))
    const sent = st.tg.sent
    await a.file(big, 2)
    await quiet(a)
    const parts = Math.ceil((30_000_000 + 115 * 16) / 524288)
    check('only the rest is sent', st.tg.sent - sent < parts - 5 && await files(a) === 2, `${st.tg.sent - sent} of ${parts} parts`)
    check('one document per file on Telegram', st.tg.channels.files.length === 2)
    // download, long enough to outlive an idle service worker
    st.net.mbps = 6
    await clickRow(a, 'বড় ফাইল (১).bin')
    await a.click('Download')
    check('panel shows the download', await say(a, /Downloading/, 5000))
    const f = await landed(down, 'বড় ফাইল (১).bin', 70000)
    check('a slow 40 s download is exact', !!f && sha(f) === sha(big))
    st.net.mbps = 20
    await clickRow(a, 'two.bin')
    await a.click('Download')
    await until(() => a.js('window.pdTest.saving().some(s=>s.got>1e6)'))
    await a.js(`[...document.querySelectorAll('#transfers li')].find(l=>l.textContent.includes('two.bin')).querySelector('button').click()`)
    check('a cancelled download leaves no file', await until(() => a.js('!window.pdTest.saving().length')) && !fs.existsSync(path.join(down, 'two.bin')))
    st.net.mbps = 0
    for (const m of st.tg.channels.files) if (m.data.length < 1e7) m.data[4_000_000] ^= 1
    await a.click('Download')
    check('a damaged file is reported, not saved', await say(a, /Could not download/, 15000) && !fs.existsSync(path.join(down, 'two.bin')))
  }),
  scenario('two devices', { latency: jitter() }, async ({ st, check, a, b }) => {
    await enter(a, PW, { create: true })
    await b.field('api_id', '1')
    await b.field('api_hash', '0'.repeat(32))
    await b.click('Log in with QR code')
    await b.field('Drive password', 'wrong password 1')
    await b.click('Open')
    check('wrong password is refused', await say(b, /Wrong password/))
    check('same drive opens', await openDrive(b, PW))
    const t = Date.now()
    await a.js(`window.pdTest.drive.mkdir('from A')`)
    check('a change on A appears on B', await until(async () => (await list(b)).includes('from A'), 5000, 50), `${Date.now() - t} ms`)
    await a.file(`${media}/hevc.mp4`, 0)
    await quiet(a)
    await until(async () => (await list(b)).includes('hevc.mp4'))
    const y0 = (await spot(b, 'hevc.mp4')).y
    await clickRow(b, 'hevc.mp4')
    check('selecting a file does not move the list', (await spot(b, 'hevc.mp4')).y === y0)
    await clickRow(b, 'hevc.mp4', { count: 2 })
    const shown = () => b.js(`document.querySelector('video')?.videoWidth>0`)
    check('HEVC in Edge: picture or a clear warning, never silent', await until(async () => await shown() || /HEVC/.test(await b.text()), 20000), await shown() ? 'picture' : 'warning')
    await b.click('Close')
    await a.file(`${media}/phone25.mp4`, 0)
    await quiet(a)
    await until(async () => (await list(b)).includes('phone25.mp4'))
    await clickRow(b, 'phone25.mp4', { count: 2 })
    check('B plays the video A uploaded', await until(() => b.js(`(()=>{const v=document.querySelector('video');return v?.videoWidth===1920&&v.currentTime>0.5})()`), 20000))
    await b.click('Close')
    await sleep(1200) // what was already in the air may still arrive
    const gets = st.gets
    await sleep(2000)
    check('closing the player stops the download', st.gets === gets && !await b.js(`!!document.querySelector('video')`), `${st.gets - gets} more requests, video element ${await b.js(`!!document.querySelector('video')`)}`)
  }, 2),
  scenario('phone video', { latency: () => 10 }, async ({ st, check, a }) => {
    await enter(a, PW, { create: true })
    await a.file(`${media}/phone25.mp4`, 0)
    await quiet(a)
    st.net.mbps = 30
    st.net.latency = jitter(0.02)
    await clickRow(a, 'phone25.mp4', { count: 2 })
    check('17 Mbps video starts', await until(() => a.js(`document.querySelector('video')?.currentTime>0.2`), 15000))
    const ms = await a.js(`(async()=>{const v=document.querySelector('video'),out=[];for(const f of [.5,.9,.1,.65,.3]){const t=performance.now(),s=new Promise(r=>v.addEventListener('seeked',r,{once:true}));v.currentTime=v.duration*f;await s;out.push(Math.round(performance.now()-t));await new Promise(r=>setTimeout(r,900))}return out})()`)
    check('five jumps', Math.max(...ms) < 6000, `${ms} ms`)
    const w = await a.js(`(async()=>{const v=document.querySelector('video');let stalled=0,since=0;v.addEventListener('waiting',()=>{since||=performance.now()});v.addEventListener('playing',()=>{if(since){stalled+=performance.now()-since;since=0}});v.currentTime=0.1;await v.play();const from=v.currentTime,t=performance.now();await new Promise(r=>setTimeout(r,14000));return {played:v.currentTime-from,clock:(performance.now()-t)/1000,stalled:stalled/1000}})()`)
    check('plays through short pauses', w.played > w.clock - 3, JSON.stringify(w))
  }),
  scenario('bad network', { latency: () => 60 }, async ({ st, check, a, down }) => {
    await enter(a, PW, { create: true, remember: true })
    st.net.down = true
    await a.call('Page.reload')
    await a.field('Drive password', PW)
    await a.click('Open')
    check('says that there is no internet', await until(() => banner(a), 8000))
    st.net.down = false
    check('opens by itself when it is back', await until(() => a.js('!!window.pdTest')) && await until(async () => !await banner(a), 5000))
    const f = rnd(path.join(down, 'src'), 'f.bin', 12_000_000)
    await a.file(f, 0)
    await until(() => st.tg.sent >= 6)
    st.net.down = true
    check('says so during an upload too', await until(() => banner(a), 8000))
    await sleep(1500)
    st.net.down = false
    await quiet(a)
    st.net.failGets = 0.15
    await clickRow(a, 'f.bin')
    await a.click('Download')
    const g = await landed(down, 'f.bin')
    check('upload and download are exact, one copy', !!g && sha(g) === sha(f) && st.tg.channels.files.length === 1, g ? `docs ${st.tg.channels.files.length} same ${sha(g) === sha(f)}` : JSON.stringify(await a.js(`({panel:document.getElementById('transfers').innerText,toast:document.getElementById('toasts')?.innerText,sel:window.pdTest.view.sel.size,files:window.pdTest.drive.tree.items.size})`)) + fs.readdirSync(down))
  }),
  scenario('saved login', {}, async ({ st, check, a, profile, url }) => {
    const hash = randomBytes(16).toString('hex'), secretName = `secret${randomBytes(6).toString('hex')}`
    const code = await enter(a, PW, { create: true, remember: true, hash })
    check('recovery key is shown', /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(code))
    await a.js(`window.pdTest.drive.mkdir('${secretName}')`)
    await a.js(`(()=>{const s=document.querySelector('.search .line');s.textContent='${secretName}';s.dispatchEvent(new Event('input'))})()`)
    const session = [...st.sessions][0]
    // proves that this search would find something stored in the clear
    const probe = `PLAIN${randomBytes(12).toString('hex')}`
    await a.js(`new Promise((r,j)=>{const q=indexedDB.open('pocketdrive');q.onsuccess=()=>{const t=q.result.transaction('kv','readwrite',{durability:'strict'});t.objectStore('kv').put({x:'${probe}'},'probe');t.oncomplete=()=>r(1);t.onerror=()=>j(1)}})`)
    await sleep(1800)
    await a.call('Page.reload')
    await a.field('Drive password', 'wrong password 1')
    await a.click('Open')
    check('wrong password: stays locked', await say(a, /Wrong password/))
    check('right password: opens without QR', await openDrive(a, PW) && st.sessions.size === 1)
    check('folder is still there', (await list(a)).includes(secretName))
    await a.close()
    await sleep(1500)
    const d = onDisk(profile, [['api_hash', hash], ['session', session.slice(12, 60)], ['password', PW], ['recovery key', code], ['recovery key', code.replaceAll('-', '')], ['folder name', secretName], ['probe', probe]])
    const real = d.hits.filter(h => !h.startsWith('probe'))
    check('disk search works (finds the deliberate plain text)', d.hits.length > real.length, `${d.n} files`)
    check('no secret anywhere in the browser profile', !real.length, real.join('; '))
    st.sessions.clear() // ended from another device
    const p = await open({ port: port + 900, profile, url })
    await p.field('Drive password', PW)
    await p.click('Open')
    check('ended login: asks to log in again, saved copy is gone', await say(p, /please log in again/) && !(await stored(p)).includes('vault'))
    await p.close()
  }),
  scenario('passwords', {}, async ({ st, check, a, b, profile }) => {
    const code = await enter(a, PW, { create: true })
    check('guest: nothing is stored', !(await stored(a)).length && await a.js('localStorage.length') === 0)
    await enter(b, PW, { remember: true })
    await a.click('Settings')
    await a.js(`document.querySelectorAll('dialog details')[0].open=true`)
    await a.field('Current password', PW)
    await a.field('New password', OTHER)
    await a.js(`(()=>{const l=[...document.querySelectorAll('dialog label')].find(l=>l.textContent==='New password again');l.querySelector('input').value='${OTHER}'})()`)
    await a.click('Change password')
    check('password changes', await say(a, /Password changed/))
    check('B is told', await say(b, /password was changed on another PC/))
    await b.click('OK')
    await b.field('Drive password', PW)
    await b.click('Open')
    await b.field('New Drive password', OTHER)
    await b.click('Open')
    check('B asks for the new one and opens', await until(() => b.js('!!window.pdTest')))
    check('which is enough next time', await reopen(b, OTHER))
    check('no old lock is left on Telegram', st.tg.channels.index.filter(m => m.text.startsWith('PD1K:')).length === 1)
    // logout, then in with the recovery key
    await b.click('Show as pictures')
    await b.click('Settings')
    await b.click('Logout')
    await sleep(900)
    check('logout leaves nothing', !(await stored(b)).length && st.sessions.size === 1)
    await b.field('api_id', '1')
    await b.field('api_hash', '0'.repeat(32))
    await b.click('Log in with QR code')
    await b.click('I forgot the password but have the recovery key')
    await b.type('Recovery key', code.toLowerCase())
    await b.field('New Drive password', 'seven quiet lanterns drift north')
    await b.field('New password again', 'seven quiet lanterns drift north')
    await b.click('Open')
    check('recovery key opens and sets a new password', await until(() => b.js('!!window.pdTest')))
    // Edge remembers what is typed into ordinary fields. Type for real, then look.
    await b.js(`window.pdTest.drive.mkdir('start')`)
    await until(async () => (await list(b)).includes('start'))
    await clickRow(b, 'start')
    await key(b, 'F2')
    await b.type('New name', 'TypedNameQzx7')
    await key(b, 'Enter')
    check('typing a name works', await until(async () => (await list(b)).includes('TypedNameQzx7')))
    await b.type('search', 'typednameqz')
    check('typing a search works', await until(async () => String(await list(b)) === 'TypedNameQzx7' && await b.js(`window.pdTest.view.view.k==='find'`)))
    await sleep(1500)
    await b.close()
    await sleep(1800)
    const d = onDisk(profile.replace(/_0$/, '_1'), [['recovery key', code.toLowerCase()], ['recovery key', code], ['name', 'TypedNameQzx7'], ['search', 'typednameqz'], ['password', 'seven quiet lanterns drift north']])
    check('Edge keeps nothing that was typed', !d.hits.length, `${d.n} files ${d.hits.join('; ')}`)
  }, 2),
  scenario('lock by itself', {}, async ({ st, check, a, b }) => {
    await enter(a, PW, { create: true, remember: true })
    await a.js('window.pdTest.idle(14.7*60000)')
    check('warns first', await say(a, /will lock in/, 4000))
    await a.click('I am here')
    await sleep(1500)
    check('staying is respected', await a.js('!!window.pdTest'))
    st.net.latency = () => 500
    await a.file(`${media}/hevc.mp4`, 0)
    await a.js('window.pdTest.idle(60*60000)')
    await sleep(2500)
    check('never during an upload', await a.js('!!window.pdTest'))
    st.net.latency = () => 0
    await quiet(a)
    await a.js('window.pdTest.idle(60*60000)')
    check('then it locks', await until(async () => !await a.js('!!window.pdTest') && /Open your drive/.test(await a.text()), 6000))
    await enter(b, PW)
    await b.js('window.pdTest.idle(60*60000)')
    check('on a guest PC it logs out', await until(async () => /Log in with Telegram/.test(await b.text()), 6000) && st.sessions.size === 1)
  }, 2),
  scenario('big folder', {}, async ({ check, a }) => {
    await enter(a, PW, { create: true })
    const ms = await a.js(`(async()=>{const {drive,view}=window.pdTest;for(let i=0;i<20000;i++)drive.tree.apply({t:'file',id:i.toString(16).padStart(16,'0'),p:'root',n:'ফাইল '+i+'.txt',at:i,f:{size:i,mime:'text/plain',fk:'',sha:'',vols:[]}});const T=async f=>{const t=performance.now();f();await new Promise(r=>requestAnimationFrame(()=>setTimeout(r)));return Math.round(performance.now()-t)};const l=document.querySelector('.list');return {open:await T(()=>view.refresh()),scroll:await T(()=>{l.scrollTop=400000}),select:await T(()=>view.pick(view.ids)),search:await T(()=>view.go({k:'find',q:'1999'})),rows:document.querySelectorAll('.row').length}})()`)
    check('stays quick', ms.open < 1200 && ms.scroll < 120 && ms.select < 300 && ms.search < 500 && ms.rows < 60, JSON.stringify(ms))
    await a.js(`window.pdTest.view.go({k:'dir',id:'root'})`)
    await clickRow(a, 'ফাইল 0.txt')
    await key(a, 'End')
    check('End jumps to the last file', await a.js(`document.activeElement.dataset.id`) === (19999).toString(16).padStart(16, '0'))
  }),
])
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED')
setTimeout(() => process.exit(failed ? 1 : 0), 300)
