import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    watch: { ignored: ['**/work/**', '**/release/**', '**/release-experimental/**'] },
  },
  build: {
    outDir: 'dist',
    rollupOptions: { output: { manualChunks: { runtime: ['react', 'react-dom'] } } },
  },
});
