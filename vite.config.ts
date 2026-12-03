import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: 'src/client',
  publicDir: '../../public',
  build: { outDir: '../../dist/client', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8787', '/media': 'http://127.0.0.1:8787', '/cal': 'http://127.0.0.1:8787' },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
} as never);
