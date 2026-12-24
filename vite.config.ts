import fs from 'node:fs'
import type { Plugin } from 'vite'
import { defineConfig } from 'vite'
import { flatPages } from './pdf-patch.ts'

/** What pdf.js fetches by itself: character maps, standard fonts, decoders for rare picture formats. */
const pdfFiles = (): Plugin => ({
  name: 'pdf-files',
  apply: 'build',
  generateBundle() {
    for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
      for (const f of fs.readdirSync(`node_modules/pdfjs-dist/${dir}`)) {
        if (/quickjs/i.test(f)) continue // scripts inside a PDF are never run
        this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${f}`, source: fs.readFileSync(`node_modules/pdfjs-dist/${dir}/${f}`) })
      }
    }
  },
})

/** The unpacker for RAR, 7z and tar loads its two files by itself. */
const archiveFiles = (): Plugin => ({
  name: 'archive-files',
  apply: 'build',
  generateBundle() { for (const f of ['worker-bundle.js', 'libarchive.wasm']) this.emitFile({ type: 'asset', fileName: `libarchive/${f}`, source: fs.readFileSync(`node_modules/libarchive.js/dist/${f}`) }) },
})

/** Rules for the host (Cloudflare Pages reads this file). The security policy is the one of index.html, so the two never differ. */
const hostFiles = (): Plugin => ({
  name: 'host-files',
  apply: 'build',
  generateBundle() {
    const policy = /Content-Security-Policy" content="([^"]+)"/.exec(fs.readFileSync('index.html', 'utf8'))![1]
    this.emitFile({ type: 'asset', fileName: '_headers', source: `/*
  Content-Security-Policy: ${policy}; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex, nofollow
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/sw.js
  Cache-Control: no-cache
/
  Cache-Control: no-cache
` })
    this.emitFile({ type: 'asset', fileName: 'robots.txt', source: 'User-agent: *\nDisallow: /\n' })
  },
})

export default defineConfig({
  base: './', // works both on localhost and under username.github.io/repo/
  plugins: [pdfFiles(), archiveFiles(), hostFiles()],
  worker: { format: 'es', plugins: () => [{ name: 'pdf-flat-pages', transform: (code, id) => /pdf\.worker\.mjs/.test(id) ? { code: flatPages(code), map: null } : undefined }] },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 4000 },
  preview: { host: '127.0.0.1', port: 5180, strictPort: true },
})
