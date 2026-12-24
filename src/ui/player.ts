// Video and sound. Own controls, because the browser's have no ten-second steps, no Bengali and hide the speed in a menu.
import type { Drive } from '../drive.ts'
import { shrink } from '../picture.ts'
import { forget, startWorker, streamUrl } from '../stream.ts'
import type { Cue } from '../subtitles.ts'
import { belongsTo, parseSubtitles } from '../subtitles.ts'
import { kindOf } from '../kind.ts'
import { button, h, icon, iconButton, menu, num } from './dom.ts'
import type { IconName } from './dom.ts'
import type { Shown, Stage } from './viewer.ts'
import { fullscreen } from './viewer.ts'

let open = 0
export const playing = () => open > 0 && [...document.querySelectorAll('video')].some(v => !v.paused)
const kept = { volume: 1, muted: false, speed: 1 } // the same for the next file, until the page is closed
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const STEP = 10
const SHORT = 120 // seconds; shorter ones always start at the beginning

const two = (n: number) => num(n).padStart(2, num(0))
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0)), hours = Math.floor(s / 3600), min = Math.floor(s / 60) % 60
  return hours ? `${num(hours)}:${two(min)}:${two(s % 60)}` : `${num(min)}:${two(s % 60)}`
}

export function player(drive: Drive, id: string, st: Stage): Shown {
  const x = drive.tree.items.get(id)!, reader = drive.reader(id), sound = kindOf(x.n, x.f!.mime) === 'audio'
  const video = h('video', { autoplay: true, playsinline: true, preload: 'auto' })
  let closed = false, broken = false
  open++

  // ---------- controls ----------
  const swap = (b: HTMLButtonElement, i: IconName, label: string) => { b.replaceChildren(icon(i)); b.title = label; b.setAttribute('aria-label', label) }
  const toggle = () => { if (video.paused) void video.play().catch(() => {}); else video.pause() }
  const play = iconButton('Play', 'play', toggle)
  const bar = h('input', { type: 'range', class: 'seek', min: 0, max: 1, step: 'any', value: 0, 'aria-label': 'Time', autocomplete: 'off' })
  const hint = h('output', { class: 'hint', hidden: true }), time = h('span', { class: 'time' })
  const mute = iconButton('Mute', 'sound', () => { video.muted = !video.muted })
  const volume = h('input', { type: 'range', class: 'volume', min: 0, max: 1, step: 0.05, 'aria-label': 'Volume', autocomplete: 'off', oninput: () => { video.volume = Number(volume.value); video.muted = !video.volume } })
  const speed = h('button', { type: 'button', class: 'ib speed', title: 'Speed', onclick: () => choose(speed, SPEEDS.map(s => ({ label: s === 1 ? 'Normal' : `${num(s, s % 1 ? (s * 10 % 1 ? 2 : 1) : 0)}×`, on: video.playbackRate === s, run: () => { video.playbackRate = s } }))) })
  const cc = iconButton('Subtitle', 'cc', () => choose(cc, [{ label: 'Off', on: track < 0, run: () => pickTrack(-1) }, ...tracks.map((t, i) => ({ label: t.name, on: i === track, run: () => pickTrack(i) }))]))
  const pip = iconButton('Small window', 'pip', () => void (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture()).catch(() => {}))
  const full = iconButton('Full screen', 'full', () => fullscreen(st.el.parentElement!))
  cc.hidden = true
  pip.hidden = sound || !document.pictureInPictureEnabled
  full.hidden = sound
  const controls = h('div', { class: 'controls' }, h('div', { class: 'line1' }, hint, bar),
    h('div', { class: 'line2' }, play, ten(-1), ten(1), mute, volume, time, h('span', { class: 'gap' }), cc, speed, pip, full))
  function ten(way: 1 | -1) {
    const b = iconButton(`${num(STEP)} seconds ${way < 0 ? 'back' : 'forward'}`, way < 0 ? 'back10' : 'on10', () => step(way * STEP), 'ten')
    b.append(h('small', { 'aria-hidden': 'true' }, num(STEP)))
    return b
  }
  const spin = h('div', { class: 'spin', hidden: true }), flash = h('div', { class: 'flash', 'aria-hidden': 'true' })
  const screen_ = h('div', { class: `screen${sound ? ' sound' : ''}` }, sound ? icon('audio') : null, video, spin, flash)
  st.el.replaceChildren(screen_, controls)

  /** A menu inside the window: the normal one would lie behind the full screen. */
  function choose(by: HTMLElement, list: { label: string, on: boolean, run: () => void }[]) {
    const r = by.getBoundingClientRect()
    menu(list.map(i => ({ label: i.label, icon: i.on ? 'check' : 'none', run: i.run })), r.left, r.top - list.length * 40 - 20, st.el.parentElement!)
  }

  // ---------- jumping ----------
  // Several quick steps become one jump. Every jump throws away what is on its way from Telegram, so fewer are faster.
  let goal: number | undefined, soon: ReturnType<typeof setTimeout> | undefined
  const long = () => Number.isFinite(video.duration) ? video.duration : 0
  const at = () => goal ?? video.currentTime
  const jump = (to: number, wait = 0) => {
    if (!long()) return
    goal = Math.max(0, Math.min(long() - 0.05, to))
    clearTimeout(soon)
    soon = setTimeout(() => { video.currentTime = goal! }, wait)
    show()
    wake()
  }
  const step = (by: number) => {
    jump(at() + by, 250)
    flash.className = `flash ${by < 0 ? 'left' : 'right'}`
    flash.textContent = `${by < 0 ? '−' : '+'}${num(Math.abs(by))}`
    void flash.offsetWidth // starts the short animation again
    flash.classList.add('on')
  }
  video.addEventListener('seeked', () => { if (goal !== undefined && Math.abs(video.currentTime - goal) < 0.5) goal = undefined; show() })
  let dragged = false
  bar.addEventListener('input', () => { dragged = true; time.textContent = `${clock(Number(bar.value))} / ${clock(long())}`; paint(Number(bar.value)) })
  bar.addEventListener('change', () => { dragged = false; jump(Number(bar.value)) })
  bar.addEventListener('pointermove', (e) => {
    const r = bar.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.x) / r.width))
    hint.hidden = !long()
    hint.textContent = clock(f * long())
    hint.style.left = `${f * r.width}px`
  })
  bar.addEventListener('pointerleave', () => { hint.hidden = true })

  // ---------- what is shown ----------
  const paint = (t: number) => {
    let ready = 0
    for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= t + 0.5) ready = Math.max(ready, video.buffered.end(i))
    bar.style.setProperty('--at', `${long() ? t / long() * 100 : 0}%`)
    bar.style.setProperty('--ready', `${long() ? Math.max(t, ready) / long() * 100 : 0}%`)
  }
  const show = () => {
    if (dragged) return
    bar.max = String(long() || 1)
    bar.value = String(at())
    bar.setAttribute('aria-valuetext', `${clock(at())} of ${clock(long())}`)
    time.textContent = `${clock(at())} / ${clock(long())}`
    paint(at())
  }
  const sounds = () => {
    swap(mute, video.muted || !video.volume ? 'mute' : 'sound', video.muted ? 'Unmute' : 'Mute')
    volume.value = String(video.muted ? 0 : video.volume)
    volume.style.setProperty('--at', `${Number(volume.value) * 100}%`)
    kept.volume = video.volume
    kept.muted = video.muted
  }
  const pace = () => {
    kept.speed = video.playbackRate
    speed.textContent = `${num(video.playbackRate, video.playbackRate % 1 ? (video.playbackRate * 10 % 1 ? 2 : 1) : 0)}×`
    speed.setAttribute('aria-label', `Speed ${speed.textContent}`)
    if (long()) reader.rate = x.f!.size / long() * Math.max(1, video.playbackRate) // how much to keep ready
  }
  video.volume = kept.volume
  video.muted = kept.muted
  video.playbackRate = video.defaultPlaybackRate = kept.speed
  video.addEventListener('volumechange', sounds)
  video.addEventListener('ratechange', pace)
  video.addEventListener('timeupdate', show)
  video.addEventListener('progress', show)
  sounds()
  pace()
  show()

  // Controls and the mouse pointer disappear while it plays and nobody touches anything.
  let rest: ReturnType<typeof setTimeout> | undefined
  const wake = () => {
    st.calm(false)
    clearTimeout(rest)
    if (!sound) rest = setTimeout(() => { if (!video.paused && !controls.matches(':focus-within:has(:focus-visible)') && !document.querySelector('.menu')) st.calm(true) }, 2800)
  }
  const area = st.el.parentElement!, quit = new AbortController()
  for (const k of ['pointermove', 'pointerdown', 'focusin']) area.addEventListener(k, (e) => { if ((e as PointerEvent).pointerType !== 'touch' || controls.contains(e.target as Node)) wake() }, { signal: quit.signal })
  video.addEventListener('play', () => { swap(play, 'pause', 'Pause'); wake() })
  video.addEventListener('pause', () => { swap(play, 'play', 'Play'); wake(); remember(true) })

  // Mouse: click to stop, double click for the full screen. Finger: tap to see the controls, double tap for ten seconds.
  let tap = { t: 0, x: 0 }
  screen_.addEventListener('pointerup', (e) => {
    if (e.button || broken) return
    if (e.pointerType !== 'touch') return toggle()
    const r = screen_.getBoundingClientRect(), side = (e.clientX - r.x) / r.width
    if (e.timeStamp - tap.t < 320 && Math.abs(e.clientX - tap.x) < 60) {
      if (side < 0.35) step(-STEP); else if (side > 0.65) step(STEP); else toggle()
      tap = { t: e.timeStamp, x: e.clientX } // a third tap is ten more
    } else {
      tap = { t: e.timeStamp, x: e.clientX }
      if (area.closest('.calm')) wake(); else if (!video.paused) st.calm(true)
    }
  })
  screen_.addEventListener('dblclick', () => { if (!matchMedia('(pointer: coarse)').matches && !sound) fullscreen(area) })

  // ---------- state ----------
  const cannot = 'This browser cannot show the picture of this video (many iPhone HEVC videos are like this). Open it in Chrome, or download it and use VLC.'
  let slow: ReturnType<typeof setTimeout> | undefined
  const waits = () => { spin.hidden = false; clearTimeout(slow); slow = setTimeout(() => { if (!spin.hidden && !video.seeking) st.say('Slow connection, waiting for more data...') }, 4000) }
  const goes = () => { spin.hidden = true; clearTimeout(slow); if (!broken) st.say('') }
  waits()
  video.addEventListener('waiting', waits)
  video.addEventListener('seeking', waits)
  video.addEventListener('playing', goes)
  video.addEventListener('canplay', goes)
  video.addEventListener('loadedmetadata', () => { pace(); show(); resume() })
  video.addEventListener('loadeddata', () => { if (!video.videoWidth && !sound) { broken = true; goes(); st.cannot(cannot) } })
  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return
    broken = true
    goes()
    st.cannot(video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? 'This format does not play in a browser. Download it and use VLC.' : 'This cannot be played. Open it again, or download it.')
  })

  // ---------- where it was left ----------
  let told: HTMLElement | undefined
  const resume = () => {
    const from = drive.place(id)
    if (long() < SHORT || from < STEP || from > long() - STEP) return
    video.currentTime = from
    told = h('div', { class: 'resumed' }, h('span', {}, `Resumed at ${clock(from)}`), button('Start over', null, () => { told?.remove(); jump(0) }))
    st.el.append(told)
    setTimeout(() => told?.remove(), 8000)
  }
  let noted = 0
  const remember = (share: boolean) => {
    if (long() < SHORT || (!share && Date.now() - noted < 5000)) return
    const t = at(), done = t > long() - Math.max(STEP, long() * 0.03)
    if (t < STEP && !drive.place(id)) return
    noted = Date.now()
    // Pausing writes to this PC only. The other devices are told once, when the player closes.
    void drive.setPlace(id, done || t < STEP ? 0 : Math.floor(t), share && closed).catch(() => {})
  }
  video.addEventListener('timeupdate', () => { if (!video.paused) remember(false) })

  // A picture for the list, if it was uploaded without one.
  if (!sound && !drive.thumbs.has(id)) {
    const take = () => {
      if (video.currentTime < 1 || !video.videoWidth) return
      video.removeEventListener('timeupdate', take)
      void shrink(video, video.videoWidth, video.videoHeight).then(b => b && drive.thumbs.add(id, b)).catch(() => {})
    }
    video.addEventListener('timeupdate', take)
  }

  // ---------- subtitles ----------
  const tracks: { name: string, id: string, cues?: Cue[] }[] = drive.tree.list(x.p).flatMap((k) => { const s = drive.tree.items.get(k)!; return s.f && s.f.size < 3_000_000 && belongsTo(s.n, x.n) ? [{ name: s.n, id: k }] : [] })
  let track = -1, lines: TextTrack | undefined
  const pickTrack = async (i: number) => {
    track = i
    cc.classList.toggle('on', i >= 0)
    lines ??= video.addTextTrack('subtitles', 'Subtitle')
    lines.mode = 'showing'
    for (const c of [...lines.cues ?? []]) lines.removeCue(c)
    if (i < 0) return
    const t = tracks[i]
    try {
      if (!t.cues) {
        const parts: BlobPart[] = []
        await drive.download(t.id, (b) => { parts.push(b) }, { signal: quit.signal })
        t.cues = parseSubtitles(new Uint8Array(await new Blob(parts).arrayBuffer()))
      }
      if (track !== i || closed) return
      for (const c of t.cues) { const v = new VTTCue(c.from, c.to, c.text); v.line = -3; lines.addCue(v) }
    } catch { if (!closed) st.say('Could not load the subtitles', true) }
  }
  cc.hidden = !tracks.length || sound
  // The picture first, then the text: both use the same connection.
  if (!cc.hidden) video.addEventListener('playing', () => void pickTrack(0), { once: true })

  startWorker().then(() => { if (!closed) video.src = streamUrl(reader) }, e => st.say(e.message, true))
  return {
    key(e) {
      const k = e.key, on = e.target as Element
      if (e.ctrlKey || e.altKey || e.metaKey) return false
      if ((k === ' ' || k === 'Enter') && on.closest('button')) return false
      if (k === ' ' || k.toLowerCase() === 'k') toggle()
      else if (on === volume && k.startsWith('Arrow')) return false
      else if (k === 'ArrowRight' || k.toLowerCase() === 'l') step(STEP)
      else if (k === 'ArrowLeft' || k.toLowerCase() === 'j') step(-STEP)
      else if (k === 'ArrowUp' || k === 'ArrowDown') { video.muted = false; video.volume = Math.max(0, Math.min(1, Math.round((video.volume + (k === 'ArrowUp' ? 0.1 : -0.1)) * 20) / 20)) } else if (k.toLowerCase() === 'm') video.muted = !video.muted
      else if (k.toLowerCase() === 'c' && !cc.hidden) void pickTrack(track + 1 < tracks.length ? track + 1 : -1)
      else if (k === '>' || k === '<') video.playbackRate = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(video.playbackRate) + (k === '>' ? 1 : -1)))]
      else if (k === 'Home') jump(0)
      else if (/^[0-9]$/.test(k)) jump(long() * Number(k) / 10)
      else return false
      wake()
      return true
    },
    close() {
      closed = true
      open--
      remember(true)
      for (const t of [soon, rest, slow]) clearTimeout(t)
      quit.abort()
      st.calm(false)
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {})
      video.pause()
      video.removeAttribute('src')
      video.load() // lets go of the stream, so nothing keeps downloading
      forget(reader)
    },
  }
}
