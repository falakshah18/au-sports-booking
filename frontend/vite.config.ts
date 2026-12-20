import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { precacheList, renderServiceWorker } from './src/pwa/buildServiceWorker.ts';

// `/api` requests the mock backend does not handle (all of them with VITE_MOCK_AREAS empty) are
// proxied to the FastAPI backend (the compose nginx is http://localhost:8080). Override the target with API_PROXY_TARGET if it runs elsewhere.
const apiProxyTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:8000';

/** `public/mockServiceWorker.js` is for `pnpm dev` only: never ship it in `dist/`. */
function dropMockServiceWorker(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'drop-mock-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
      root = config.root;
    },
    closeBundle() {
      rmSync(resolve(root, outDir, 'mockServiceWorker.js'), { force: true });
    },
  };
}

interface ManifestSource {
  icons: { src: string; sizes: string; type: string; purpose: string }[];
  [key: string]: unknown;
}

/**
 * Serves `src/assets/brand/manifest.json` as `/manifest.webmanifest`. The manifest keeps a stable
 * URL (browsers re-fetch it), but its icons are emitted as content-hashed `/assets/` files like any
 * other asset, so they get the immutable one-year cache. The JSON in src lists bare icon file names
 * under `src/assets/brand/icons/`; this plugin swaps in the real URLs.
 */
function webManifest(): Plugin {
  const brandDir = 'src/assets/brand';
  let root = process.cwd();
  let base = '/';
  const readSource = () =>
    JSON.parse(readFileSync(resolve(root, brandDir, 'manifest.json'), 'utf8')) as ManifestSource;
  const withIcons = (urlOf: (file: string) => string) => {
    const source = readSource();
    return JSON.stringify({
      ...source,
      icons: source.icons.map((icon) => ({ ...icon, src: urlOf(icon.src) })),
    });
  };
  return {
    name: 'web-manifest',
    configResolved(config) {
      root = config.root;
      base = config.base;
    },
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (_req, res) => {
        res.setHeader('Content-Type', 'application/manifest+json');
        res.end(withIcons((file) => `/${brandDir}/icons/${file}`));
      });
    },
    generateBundle() {
      const hashed = new Map<string, string>();
      for (const { src } of readSource().icons) {
        const id = this.emitFile({
          type: 'asset',
          name: src,
          source: readFileSync(resolve(root, brandDir, 'icons', src)),
        });
        hashed.set(src, `${base}${this.getFileName(id)}`);
      }
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: withIcons((file) => hashed.get(file) ?? file),
      });
    },
  };
}

/**
 * Writes `dist/sw.js` (ADR-015): `src/pwa/sw.js` with the list of every built file filled in, once
 * the bundle is on disk. Production builds only; `pnpm dev` has no worker of its own (the mock
 * backend's worker owns the scope there).
 */
function appServiceWorker(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  const listFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? listFiles(full) : [full];
    });
  return {
    name: 'app-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      root = config.root;
    },
    closeBundle() {
      // Every built file feeds the build id; only the shell and what index.html loads are kept on
      // install (precacheList). Never source maps or the worker itself.
      const files = listFiles(outDir)
        .map((file) => `/${relative(outDir, file).split('\\').join('/')}`)
        .filter(
          (file) =>
            file === '/index.html' ||
            file === '/manifest.webmanifest' ||
            (file.startsWith('/assets/') && !file.endsWith('.map')),
        );
      const template = readFileSync(resolve(root, 'src/pwa/sw.js'), 'utf8');
      const keep = precacheList(readFileSync(resolve(outDir, 'index.html'), 'utf8'));
      writeFileSync(resolve(outDir, 'sw.js'), renderServiceWorker(template, keep, files).source);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), webManifest(), dropMockServiceWorker(), appServiceWorker()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: false },
      // Invite friends link previews (ADR-018): the API answers /invite and /invite/card.jpg.
      '^/invite(/|$|\\?)': { target: apiProxyTarget, changeOrigin: false },
    },
  },
  preview: {
    port: 4173,
  },
});
