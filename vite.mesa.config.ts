import { resolve } from 'node:path'
import { defineConfig, normalizePath, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Build of the table app (pedido na mesa), served from its own Firebase
 * Hosting site at the root, so base is '/'. The delivery build
 * (vite.config.ts, GitHub Pages) does not change.
 */
/* Vite ids use forward slashes; on Windows resolve() does not, and the swap below silently never matched. */
const SHARED_FIREBASE = normalizePath(resolve('src/lib/firebase.ts'))
const MESA_FIREBASE = normalizePath(resolve('src/mesa/firebase.ts'))

/** Shared readers (menu, shop, theme, photos) import src/lib/firebase.ts; here they get the table app instead. */
function mesaFirebase(): Plugin {
  return {
    name: 'mesa-firebase',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !source.endsWith('firebase')) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      return resolved?.id === SHARED_FIREBASE ? MESA_FIREBASE : null
    },
  }
}

const APP_VERSION = process.env.GITHUB_SHA || `local-${Date.now().toString(36)}`

export default defineConfig({
  root: 'mesa',
  base: '/',
  envDir: resolve('.'),
  publicDir: resolve('public'),
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [mesaFirebase(), react()],
  build: {
    outDir: resolve('dist-mesa'),
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
  },
})
