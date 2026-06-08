import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Standalone preview of the availability grid against a saved booking.html.
// Deliberately omits the @crxjs plugin so it serves like a normal web page.
const projectRoot = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: resolve(projectRoot, 'dev'),
  // booking.html lives in dev/ and is served at /booking.html by the dev server.
  publicDir: false,
  server: {
    port: 5199,
    strictPort: true,
    fs: {
      // Allow importing the shared modules that live under <root>/src.
      allow: [projectRoot],
    },
  },
})
