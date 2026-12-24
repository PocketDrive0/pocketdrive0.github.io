// HTML from inside a file. Scripts, forms, styles and anything that loads from outside are removed; the page's own
// security rules would stop them as well.
import DOMPurify from 'dompurify'
import { marked } from 'marked'

export function safeHtml(html: string): DocumentFragment {
  const f = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'object', 'embed', 'audio', 'video', 'link', 'meta', 'dialog', 'map', 'area', 'template', 'slot'], FORBID_ATTR: ['style', 'id', 'name', 'srcset', 'ping'] }) as DocumentFragment
  for (const e of f.querySelectorAll('[class]')) { const lang = /language-[\w+#-]+/.exec(e.className)?.[0]; e.removeAttribute('class'); if (lang) e.className = lang } // nothing may dress up as a part of this site
  // Links open in a new tab. A link of any other kind, for example inside a drawing, would replace this page with another site.
  for (const e of f.querySelectorAll('*')) {
    e.removeAttribute('xlink:href')
    if (e instanceof HTMLAnchorElement && /^https?:|^mailto:/i.test(e.getAttribute('href') ?? '')) { e.target = '_blank'; e.rel = 'noopener noreferrer nofollow' } else e.removeAttribute('href')
  }
  for (const i of f.querySelectorAll('img')) if (!/^data:image\//i.test(i.getAttribute('src') ?? '')) i.replaceWith(`[${i.getAttribute('alt') || 'picture'}]`)
  return f
}
export const safeMarkdown = (s: string) => safeHtml(marked.parse(s, { async: false, gfm: true }))
