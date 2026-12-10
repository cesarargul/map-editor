import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  // Las pruebas son independientes: en CI se reparten por pruebas (no por ficheros) entre trabajos con --shard
  fullyParallel: true,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 1400, height: 900 },
    // La interfaz sigue el idioma del navegador: las pruebas usan los textos en español
    locale: 'es-ES',
    trace: 'off',
    // En CI: captura y traza del intento que falle, para poder diagnosticarlo descargando el artefacto
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
