import * as core from '@map-editor/web-component';
import { setMapLibreWorkerUrl, type MapEditor } from '@map-editor/web-component';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// MapLibre 6 carga su worker desde un fichero aparte: con un bundler hay que indicar su URL.
setMapLibreWorkerUrl(workerUrl);

const el = document.querySelector('map-editor')!;

// Idioma: el elegido en el selector (se recuerda) o el del navegador
const DEMO_TEXT: Record<string, Record<string, string>> = {
  es: { samples: 'Datos de ejemplo:', water: 'Red de abastecimiento (3D)', streets: 'Calles (3D)', parcels: 'Parcelas (Shapefile)', hydrants: 'Hidrantes (GeoPackage)', errors: 'Geometrías con errores' },
  en: { samples: 'Sample data:', water: 'Water network (3D)', streets: 'Streets (3D)', parcels: 'Parcels (Shapefile)', hydrants: 'Hydrants (GeoPackage)', errors: 'Invalid geometries' },
};
const langSelect = document.querySelector<HTMLSelectElement>('#lang')!;
for (const code of core.SUPPORTED_LOCALES) langSelect.add(new Option(core.LOCALE_NAMES[code], code));
const setLang = (lang: string) => {
  el.lang = lang;
  langSelect.value = lang;
  document.documentElement.lang = lang;
  const text = DEMO_TEXT[lang] ?? DEMO_TEXT['en']!;
  for (const node of document.querySelectorAll<HTMLElement>('[data-text]')) node.textContent = text[node.dataset['text']!] ?? node.textContent;
};
let saved: string | null = null;
try {
  saved = localStorage.getItem('map-editor-demo-lang');
} catch {
  // sin almacenamiento (modo privado): se usa el del navegador
}
setLang(saved ?? core.detectLocale());
langSelect.addEventListener('change', () => {
  setLang(langSelect.value);
  try {
    localStorage.setItem('map-editor-demo-lang', langSelect.value);
  } catch {
    // sin almacenamiento
  }
});

// Accesible desde la consola y desde las pruebas e2e
el.whenReady.then((editor: MapEditor) => {
  Object.assign(window, { editor, mapEditorCore: core });
  document.body.dataset['ready'] = 'true';
});

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-sample]')) {
  btn.addEventListener('click', async () => {
    const name = btn.dataset['sample']!;
    const res = await fetch(new URL(`samples/${name}`, document.baseURI));
    const file = new File([await res.arrayBuffer()], name);
    await el.loadFiles([file]);
  });
}
