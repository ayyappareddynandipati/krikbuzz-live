import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The React app lives in client/. In production the Node server serves client/dist,
// so the page, /api and /ws share one origin. In dev, Vite proxies to the server.
export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws': { target: 'ws://localhost:3000', ws: true },
    },
  },
});
