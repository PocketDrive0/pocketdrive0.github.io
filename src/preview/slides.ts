// PowerPoint (.pptx).
import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer'
import { h, iconButton, num } from '../ui/dom.ts'
import type { Preview } from './doc.ts'
import { CannotShow, isOldOffice, LOCKED, whole } from './doc.ts'

export const slides: Preview = async (d, box, ui) => {
  const b = await whole(d)
  if (isOldOffice(b)) throw new CannotShow(LOCKED)
  const list = h('div', { class: 'slides' }), place = h('span', { class: 'percent' })
  box.append(list)
  let v: PptxViewer, zoom = 100
  try { v = await PptxViewer.open(b, list, { zipLimits: RECOMMENDED_ZIP_LIMITS, lazySlides: true, lazyMedia: true, pdfjs: false, scrollContainer: box, listOptions: { windowed: true, showSlideLabels: false } }) } catch { throw new CannotShow('This PowerPoint file is damaged, or not a real .pptx file.') }
  const say = () => { place.textContent = `Slide ${num(v.currentSlideIndex + 1)} / ${num(v.slideCount)}` }
  const set = (z: number) => { zoom = Math.max(30, Math.min(400, z)); void v.setZoom(zoom) }
  v.on('slidechange', say)
  say()
  ui.tools(place, iconButton('Zoom out', 'minus', () => set(zoom / 1.2)), iconButton('Zoom in', 'plus', () => set(zoom * 1.2)))
  return () => v.destroy()
}
