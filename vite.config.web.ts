import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

// Web-only build config — for uploading to IONOS (or any static host)
// Differences from vite.config.ts:
//   - base: '/'            (not GitHub Pages path)
//   - Tauri packages stubbed out so bundle is self-contained

export default defineConfig({
  plugins: [react()],
  base: '/',
  build: {
    outDir: 'dist-web',
  },
  resolve: {
    alias: {
      // Stub out Tauri packages — isTauri is always false on the web,
      // so bluetooth-native.ts is never invoked, but bundler still resolves it
      '@mnlphlp/plugin-blec': resolve(__dirname, 'src/stubs/tauri-stub.ts'),
      '@tauri-apps/api': resolve(__dirname, 'src/stubs/tauri-stub.ts'),
    },
  },
})
