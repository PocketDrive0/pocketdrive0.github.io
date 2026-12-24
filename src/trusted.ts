// The last gate for code and HTML (Trusted Types, switched on in index.html). Whatever a library wants to run or to
// put into the page as HTML has to pass here, so a mistake in one of them cannot become an attack.
import DOMPurify from 'dompurify'

interface Factory { createPolicy(name: 'default', rules: { createHTML(s: string, type: string, sink: string): string, createScriptURL(s: string): string, createScript(): null }): unknown }
export function guard() {
  const home = new URL('.', document.baseURI).href
  ;(globalThis as { trustedTypes?: Factory }).trustedTypes?.createPolicy('default', {
    // Reading a file with DOMParser runs and loads nothing. Only what goes into the page is cleaned.
    createHTML: (s, _, sink) => sink.startsWith('DOMParser') || !s.includes('<') ? s : DOMPurify.sanitize(s, { FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select'] }), // nothing that asks for a password
    // Program code comes from the folder of this site and from nowhere else, not even from another site on the same address.
    createScriptURL(s) {
      const u = new URL(s, document.baseURI).href
      if (u.startsWith(home) || u.startsWith(`blob:${location.origin}/`)) return u
      throw new TypeError('This program code does not belong to PocketDrive')
    },
    createScript: () => null,
  })
}
