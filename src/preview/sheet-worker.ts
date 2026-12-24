// Reads spreadsheets beside the page, so a big one does not freeze it.
import * as XLSX from 'xlsx'

export interface Sheet { rows: (string | [string])[][], cols: number[], merges: [number, number, number, number][], cut: boolean }
const ROWS = 100_000, COLS = 256
let book: XLSX.WorkBook
function sheet(i: number): Sheet {
  const ws = book.Sheets[book.SheetNames[i]] as XLSX.DenseWorkSheet, data = ws['!data'] ?? [], ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { e: { r: -1, c: -1 } }
  const last = Math.min(ref.e.r + 1, ROWS), wide = Math.min(ref.e.c + 1, COLS), rows: Sheet['rows'] = [], cols = Array.from({ length: wide }, (_, c) => Math.round(ws['!cols']?.[c]?.wpx ?? 0))
  for (let r = 0; r < last; r++) {
    const from = data[r] ?? [], row: Sheet['rows'][number] = []
    for (let c = 0; c < Math.min(from.length, wide); c++) {
      const x = from[c]
      if (!x || x.t === 'z') { row.push(''); continue }
      const s = x.w ?? String(x.v ?? '')
      row.push(x.t === 'n' || x.t === 'd' ? [s] : s)
    }
    rows.push(row)
  }
  return { rows, cols, merges: ((ws['!merges'] ?? []) as XLSX.Range[]).filter(m => m.s.c < wide && m.s.r < last).map(m => [m.s.r, m.s.c, m.e.r, m.e.c]), cut: ref.e.r + 1 > ROWS || ref.e.c + 1 > COLS }
}
addEventListener('message', (e: MessageEvent<{ open?: Uint8Array, text?: string, sheet?: number }>) => {
  const { open, text, sheet: i } = e.data
  try {
    if (open || text !== undefined) {
      const how = { dense: true, cellFormula: false, cellHTML: false, cellStyles: true } as const
      book = open ? XLSX.read(open, { ...how, type: 'array' }) : XLSX.read(text!, { ...how, type: 'string', raw: true })
      return postMessage({ names: book.SheetNames, hidden: book.SheetNames.map((_, k) => !!book.Workbook?.Sheets?.[k]?.Hidden) })
    }
    postMessage({ sheet: sheet(i!) })
  } catch (x) { postMessage({ error: String((x as Error)?.message ?? x) }) }
})
