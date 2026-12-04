import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  optimizeDeps: { exclude: ['monaco-editor'] }, // prebundle separa el registro de lenguajes/contribuciones de Monaco: en dev no había SQL ni snippets
  server: { port: 1420, strictPort: true },
})
