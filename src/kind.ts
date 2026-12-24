// What a file is, how it is shown, and which types this site hands to the browser.
export type Kind = 'image' | 'picture' | 'video' | 'audio' | 'pdf' | 'word' | 'sheet' | 'slides' | 'plain' | 'book' | 'markdown' | 'notebook' | 'text' | 'archive' | 'font' | 'other'

const EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', apng: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  // The browser is asked to try these. Many play, some do not, and then the player says so.
  '3gp': 'video/3gpp', '3g2': 'video/3gpp', avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv', flv: 'video/x-flv', m2ts: 'video/mp2t', mts: 'video/mp2t',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', weba: 'audio/webm', amr: 'audio/amr', wma: 'audio/x-ms-wma', aif: 'audio/aiff', aiff: 'audio/aiff',
  pdf: 'application/pdf', ai: 'application/pdf', // Illustrator files normally carry a PDF inside
}
const GROUPS: [Kind, string][] = [
  ['picture', 'heic heif hif tif tiff psd psb dng cr2 cr3 nef nrw arw srf sr2 orf rw2 raf pef srw'],
  ['word', 'docx docm dotx dotm'], ['sheet', 'xlsx xlsm xltx xltm xlsb xls xlt ods csv tsv'], ['slides', 'pptx pptm ppsx ppsm potx'],
  ['plain', 'doc dot rtf odt ott odp otp ppt pps'], ['book', 'epub'], ['markdown', 'md markdown mdown'], ['notebook', 'ipynb'],
  ['archive', 'zip jar apk cbz 7z rar cbr tar gz tgz bz2 tbz2 xz txz iso cab'], ['font', 'ttf otf woff woff2'],
  ['text', 'txt text log json jsonl geojson xml html htm xhtml css scss less js mjs cjs jsx tsx vue svelte py pyw r m c h cpp cc cxx hpp cs java kt swift go rs rb php pl lua sql sh bash zsh bat cmd ps1 psm1 ini cfg conf toml yml yaml env properties tex bib sty cls srt vtt ass lrc diff patch v sv vh vhd vhdl asm s cir sp net lib dart scala jl hs f f90 for tcl cmake gradle dockerfile makefile gitignore editorconfig lock csl ics vcf eml drawio kicad_sch kicad_pcb gcode'],
]
const KIND = new Map(GROUPS.flatMap(([k, list]) => list.split(' ').map(e => [e, k] as const)))
const NATIVE = /^(image\/(jpeg|png|gif|webp|avif|bmp|svg\+xml|x-icon)|video\/(mp4|webm|quicktime|x-matroska|ogg|3gpp|x-msvideo|mpeg|x-ms-wmv|x-flv|mp2t)|audio\/[\w.+-]+|application\/pdf)$/

export const extOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? name.toLowerCase()
/** Windows does not know every type, and calls some by strange names, so the ending of the name goes first. */
export function typeOf(name: string, mime: string): string {
  const e = extOf(name)
  if (e === 'ts') return 'application/octet-stream' // program code or a TV recording: decided by looking inside
  return EXT[e] ?? (KIND.has(e) || !mime ? 'application/octet-stream' : mime)
}
export function kindOf(name: string, mime: string): Kind {
  const t = typeOf(name, mime)
  if (NATIVE.test(t)) return t === 'application/pdf' ? 'pdf' : t.split('/')[0] as Kind
  return KIND.get(extOf(name)) ?? (/^text\/|json|xml/.test(t) ? 'text' : 'other')
}
/**
 * The type the browser is told. Never one that it could run as a page.
 * Phone .mov files are normally H.264 in an MP4-like container. Chrome plays them when labelled as MP4.
 */
export const servedType = (t: string): string =>
  !NATIVE.test(t) || t === 'application/pdf' ? 'application/octet-stream' : /^video\/(quicktime|3gpp|x-msvideo|mpeg|x-ms-wmv|x-flv|mp2t)$/.test(t) ? 'video/mp4' : t
