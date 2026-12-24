// Subtitles from a .srt or .vtt file that lies next to the video.
import { decodeText } from './preview/doc.ts'

export interface Cue { from: number, to: number, text: string }

const TIME = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/
const seconds = (h: string | undefined, m: string, s: string, ms: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000

export function parseSubtitles(b: Uint8Array): Cue[] {
  const out: Cue[] = []
  for (const block of decodeText(b).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/)) {
    const lines = block.split('\n'), at = lines.findIndex(l => TIME.test(l))
    if (at < 0) continue
    const m = TIME.exec(lines[at])!, from = seconds(m[1], m[2], m[3], m[4]), to = seconds(m[5], m[6], m[7], m[8])
    // Fonts and positions of the .srt world mean nothing here. Bold and italic do.
    const text = lines.slice(at + 1).join('\n').replace(/\{\\[^}]*\}/g, '').replace(/<(?!\/?[biu]>)[^>]*>/gi, '').trim()
    if (text && to > from) out.push({ from, to, text })
  }
  return out
}
/** "film.srt" and "film.en.srt" belong to "film.mp4". */
export function belongsTo(sub: string, video: string): boolean {
  const base = video.replace(/\.[^.]*$/, '').toLowerCase(), m = /^(.*)\.(srt|vtt)$/i.exec(sub.toLowerCase())
  return !!m && (m[1] === base || (m[1].startsWith(`${base}.`) && m[1].length - base.length <= 12))
}
