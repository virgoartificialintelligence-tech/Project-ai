import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// GitHub Pages serves the app from /<repo>/, so assets need that prefix. Vercel and
// the local dev server both serve from the root. Controlled by an env var so the
// existing deployments keep working unchanged.
const base = process.env.VITE_BASE_PATH || '/';

/**
 * Vite rewrites the paths it owns in `index.html`, but files copied verbatim from
 * `public/` keep whatever they contain. The web app manifest is the one that
 * matters: `start_url: "/"` and `icons[].src: "/icon.svg"` are root-absolute, so
 * an installed PWA on GitHub Pages would launch `https://<user>.github.io/`
 * instead of `/Project-ai/`, and the icon would 404.
 *
 * Rewriting the emitted manifest in `closeBundle` keeps a single source file
 * correct for both the root deployments (Vercel, dev) and the path-prefixed one
 * (Pages), so the two cannot drift apart.
 */
function rewriteManifest(base: string) {
  return {
    name: 'rewrite-manifest-base',
    apply: 'build' as const,
    closeBundle() {
      const file = path.resolve(import.meta.dirname, 'dist/client/manifest.webmanifest');
      if (!existsSync(file)) return;
      try {
        const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
          start_url?: string;
          scope?: string;
          icons?: Array<{ src?: string }>;
        };
        const withBase = (value: string | undefined) => {
          if (!value || !value.startsWith('/')) return value;
          if (base === '/' || value.startsWith(base)) return value;
          return base.replace(/\/$/, '') + value;
        };
        manifest.start_url = withBase(manifest.start_url);
        manifest.scope = withBase(manifest.scope);
        for (const icon of manifest.icons ?? []) icon.src = withBase(icon.src) ?? icon.src;
        writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
      } catch {
        // A malformed manifest must not fail the build; it is cosmetic metadata.
      }
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'client'),
  base,
  plugins: [react(), tailwindcss(), rewriteManifest(base)],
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
