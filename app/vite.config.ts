import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const PDFJS_ASSET_DIRS = ['wasm', 'cmaps', 'standard_fonts'] as const
const PDFJS_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), 'node_modules/pdfjs-dist')
const EXCALIDRAW_ASSET_DIRS = ['fonts'] as const
const EXCALIDRAW_PROD_ROOT = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  'node_modules/@excalidraw/excalidraw/dist/prod',
)

function isSkippedPdfAsset(name: string): boolean {
  // ADR 0009 §2.1: use the WebAssembly path and do not ship *_nowasm_fallback.js.
  return name.endsWith('_nowasm_fallback.js')
}

function mimeForPdfAsset(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.wasm':
      return 'application/wasm'
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8'
    case '.json':
      return 'application/json'
    default:
      return 'application/octet-stream'
  }
}

function copyFilteredDir(srcDir: string, dstDir: string): void {
  if (!existsSync(srcDir)) return
  mkdirSync(dstDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (isSkippedPdfAsset(entry.name)) continue
    const src = join(srcDir, entry.name)
    const dst = join(dstDir, entry.name)
    if (entry.isDirectory()) copyFilteredDir(src, dst)
    else if (entry.isFile()) copyFileSync(src, dst)
  }
}

function pdfjsAssetsPlugin(): Plugin {
  return {
    name: 'workbench-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0] ?? ''
        const m = rawUrl.match(/^\/pdfjs\/(wasm|cmaps|standard_fonts)\/(.+)$/)
        if (!m) return next()
        const [, bucket, rel] = m
        let decoded: string
        try {
          decoded = decodeURIComponent(rel)
        } catch {
          res.statusCode = 400
          res.end()
          return
        }
        if (decoded.includes('..') || decoded.startsWith('/') || isSkippedPdfAsset(decoded)) {
          res.statusCode = 403
          res.end()
          return
        }
        const baseDir = resolve(PDFJS_ROOT, bucket)
        const target = resolve(baseDir, decoded)
        if (
          !target.startsWith(`${baseDir}/`) ||
          !existsSync(target) ||
          !statSync(target).isFile()
        ) {
          res.statusCode = 404
          res.end()
          return
        }
        res.setHeader('Content-Type', mimeForPdfAsset(target))
        res.end(readFileSync(target))
      })
    },
    writeBundle(outputOptions) {
      const outDir =
        outputOptions.dir ?? resolve(fileURLToPath(new URL('.', import.meta.url)), 'dist')
      for (const bucket of PDFJS_ASSET_DIRS) {
        copyFilteredDir(join(PDFJS_ROOT, bucket), join(outDir, 'pdfjs', bucket))
      }
    },
  }
}

function mimeForExcalidrawAsset(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.woff2':
      return 'font/woff2'
    case '.woff':
      return 'font/woff'
    case '.ttf':
      return 'font/ttf'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.svg':
      return 'image/svg+xml'
    default:
      return 'application/octet-stream'
  }
}

function copyDirRecursive(srcDir: string, dstDir: string): void {
  if (!existsSync(srcDir)) return
  mkdirSync(dstDir, { recursive: true })
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name)
    const dst = join(dstDir, entry.name)
    if (entry.isDirectory()) copyDirRecursive(src, dst)
    else if (entry.isFile()) copyFileSync(src, dst)
  }
}

function excalidrawAssetsPlugin(): Plugin {
  return {
    name: 'workbench-excalidraw-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0] ?? ''
        const m = rawUrl.match(/^\/excalidraw\/(fonts)\/(.+)$/)
        if (!m) return next()
        const [, bucket, rel] = m
        let decoded: string
        try {
          decoded = decodeURIComponent(rel)
        } catch {
          res.statusCode = 400
          res.end()
          return
        }
        if (decoded.includes('..') || decoded.startsWith('/') || decoded.includes('\\')) {
          res.statusCode = 403
          res.end()
          return
        }
        const baseDir = resolve(EXCALIDRAW_PROD_ROOT, bucket)
        const target = resolve(baseDir, decoded)
        if (
          !target.startsWith(`${baseDir}${sep}`) ||
          !existsSync(target) ||
          !statSync(target).isFile()
        ) {
          res.statusCode = 404
          res.end()
          return
        }
        res.setHeader('Content-Type', mimeForExcalidrawAsset(target))
        res.end(readFileSync(target))
      })
    },
    writeBundle(outputOptions) {
      const outDir =
        outputOptions.dir ?? resolve(fileURLToPath(new URL('.', import.meta.url)), 'dist')
      for (const bucket of EXCALIDRAW_ASSET_DIRS) {
        copyDirRecursive(join(EXCALIDRAW_PROD_ROOT, bucket), join(outDir, 'excalidraw', bucket))
      }
    },
  }
}

// Tauri expects a fixed dev port and relative asset base.
export default defineConfig({
  base: './',
  plugins: [react(), pdfjsAssetsPlugin(), excalidrawAssetsPlugin()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              // Keep Excalidraw's tiny DOM-free runtime/env helpers out of the main
              // React/DOM Excalidraw chunk so `subset-worker.chunk` (loaded inside a
              // module Web Worker during offline SVG font subsetting) never imports a
              // chunk that references `document` at module evaluation time.
              name: 'excalidraw-worker-runtime',
              test: /@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]chunk-(SRAX5OIU|ZUYEQ4TG)\.js$/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
  test: {
    environment: 'node',
    css: true,
  },
})
