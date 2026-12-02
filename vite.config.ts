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
    // The TypeScript compiler alone is most of the bundle. Splitting it from React
    // and the app code means repeat visits reuse the cached vendor chunks instead
    // of re-downloading one 1.2 MB file whenever app code changes.
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/typescript')) return 'vendor-typescript';
          if (id.includes('node_modules/highlight.js')) return 'vendor-highlight';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});
