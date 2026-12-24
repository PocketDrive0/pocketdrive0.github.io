// pdf.js looks at every page before the one it needs, so opening a scan of 500 pages would fetch 500 pieces of the file.
// In most PDFs (Word, scanners) all pages stand in one flat list. There the page can be taken directly.
// Added while building, the package itself stays as it is. A new version without these lines stops the build.
const CHANGES: [string, string][] = [
  ['      for (let last = kids.length - 1; last >= 0; last--) {\n        const lastKid = kids[last];\n', `      if (count === kids.length && kids[pageIndex - currentPageIndex] instanceof Ref) {
        const kid = kids[pageIndex - currentPageIndex], page = await xref.fetchAsync(kid);
        if (page instanceof Dict && !page.has("Kids")) {
          if (!pageKidsCountCache.has(kid)) pageKidsCountCache.put(kid, 1);
          if (!pageIndexCache.has(kid)) pageIndexCache.put(kid, pageIndex);
          return [page, kid];
        }
      }
`],
  ['      const kidPromises = [];\n      let found = false;\n', `      const flat = kids.findIndex(k => k instanceof Ref && isRefsEqual(k, ref));
      if (flat >= 0 && await parent.getAsync("Count") === kids.length) {
        total += flat;
        ref = parentRef;
        continue;
      }
`],
]
export function flatPages(code: string): string {
  for (const [before, add] of CHANGES) {
    if (code.split(before).length !== 2) throw new Error('pdf.js has changed, check pdf-patch.ts')
    code = code.replace(before, () => add + before)
  }
  return code
}
