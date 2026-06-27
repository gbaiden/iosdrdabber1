import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],

  // Use relative base so the app works at any deploy path
  base: './',

  // Don't bundle Tauri plugin - it will be resolved at runtime
  optimizeDeps: {
    exclude: ['@mnlphlp/plugin-blec', '@tauri-apps/api'],
  },

  build: {
    rollupOptions: {
      external: ['@mnlphlp/plugin-blec', '@tauri-apps/api'],
    },
  },
})
