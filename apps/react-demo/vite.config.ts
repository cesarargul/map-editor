import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  optimizeDeps: { exclude: ['gdal3.js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
