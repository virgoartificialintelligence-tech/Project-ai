import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// GitHub Pages serves the app from /<repo>/, so assets need that prefix. Vercel and
// the local dev server both serve from the root. Controlled by an env var so the
// existing deployments keep working unchanged.
const base = process.env.VITE_BASE_PATH || '/';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'client'),
  base,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/client'),
    emptyOutDir: true,
  },
});
