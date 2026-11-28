import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Local API used only by the optional dev server (`npm run dev`).
// The production build is served by the API itself from the same origin.
const devApiTarget = 'http://localhost:5080'

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../QueueBoard.Api/wwwroot',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': devApiTarget,
      '/healthz': devApiTarget,
    },
  },
})
