import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    port: 5173,
    host: true,
    // Permite acessar via túnel (ngrok etc.) — libera qualquer Host no dev server.
    allowedHosts: true,
    // API relativa (/api) no mesmo host: funciona via localhost E via túnel ngrok.
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
