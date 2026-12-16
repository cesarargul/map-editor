import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * Demo de un PR (`DEMO_PR=46`, ver .github/workflows/demo-pr.yml): la sesión se guarda aparte de la
 * demo principal y de las de otros PR (comparten origen en GitHub Pages) y la cabecera lo indica.
 */
function demoPr(pr: string | undefined): Plugin {
  return {
    name: 'demo-pr',
    transformIndexHtml(html) {
      if (!pr) return html;
      if (!/^\d+$/.test(pr)) throw new Error(`DEMO_PR no válido: ${pr}`);
      const out = html
        .replace('storage-key="demo"', `storage-key="demo-pr-${pr}"`)
        .replace('<strong>Map Editor</strong>', `<strong>Map Editor · PR #${pr}</strong>`)
        .replace(/<title>[^<]*<\/title>/, `<title>Map Editor · PR #${pr}</title>`);
      if (!out.includes(`storage-key="demo-pr-${pr}"`)) throw new Error('index.html: no se encuentra storage-key="demo"');
      return out;
    },
  };
}

/**
 * Proxy CORS de las demos publicadas (`DEMO_WMS_PROXY`, ver pages.yml y demo-pr.yml): WMS sin CORS y
 * proveedores de IA que no aceptan peticiones del navegador (OpenCode). Las pruebas e2e no lo llevan.
 */
function demoProxy(url: string | undefined): Plugin {
  return {
    name: 'demo-proxy',
    transformIndexHtml(html) {
      if (!url) return html;
      if (!/^https:\/\/[\w.-]+\/?$/.test(url)) throw new Error(`DEMO_WMS_PROXY no válido: ${url}`);
      const out = html.replace('<map-editor id="editor"', `<map-editor id="editor" wms-proxy="${url}"`);
      if (out === html) throw new Error('index.html: no se encuentra <map-editor id="editor"');
      return out;
    },
  };
}

// En desarrollo se usan las fuentes de los paquetes (HMR sin compilar).
export default defineConfig({
  // Rutas relativas: la demo funciona igual en la raíz de un dominio que en GitHub Pages (/map-editor/)
  base: './',
  plugins: [demoPr(process.env['DEMO_PR']), demoProxy(process.env['DEMO_WMS_PROXY'])],
  resolve: {
    alias: {
      '@map-editor/web-component': fileURLToPath(new URL('../../packages/web-component/src/index.ts', import.meta.url)),
      '@map-editor/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
  optimizeDeps: { exclude: ['gdal3.js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  server: { port: 5173 },
  preview: { port: 4173 },
});
