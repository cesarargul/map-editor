import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [vue()],
  optimizeDeps: { exclude: ['gdal3.js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
