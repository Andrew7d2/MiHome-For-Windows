import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { createRequire } from 'node:module';
const { brandConfig } = createRequire(import.meta.url)('./scripts/brand-config.cjs');
const brand = brandConfig();
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'mihome-brand-favicon',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) => html.replace('/assets/icon.png', `/${brand.png}`),
      },
    },
  ],
  resolve: { alias: [{ find: '../../assets/icon.png', replacement: path.resolve(brand.png) }] },
  cacheDir: `node_modules/.vite-mihome-${brand.mode}`,
  base: './',
  server: {
    host: '127.0.0.1',
    fs:
      brand.mode === 'public'
        ? {
            deny: [
              '.env',
              '.env.*',
              '*.{crt,pem}',
              '**/.git/**',
              '**/private-brand/**',
              '**/work/private-build/**',
            ],
          }
        : undefined,
    watch: { ignored: ['**/work/**', '**/release/**', '**/release-experimental/**'] },
  },
  build: {
    outDir: brand.renderer,
    rollupOptions: {
      input: { main: 'index.html', tray: 'tray.html' },
      output: { manualChunks: { runtime: ['react', 'react-dom'] } },
    },
  },
});
