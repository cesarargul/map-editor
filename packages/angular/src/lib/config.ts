import { InjectionToken, makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';
import type { BasemapDef, LayerOrderMode, SearchProvider, SnapConfig, ValidationConfig } from '@map-editor/web-component';

/** Valores por defecto para todos los `<me-map-editor>` de la aplicación. */
export interface MapEditorConfig {
  /** URL del worker de MapLibre (p. ej. copiado a /assets con la configuración de `angular.json`). */
  workerUrl?: string;
  /** URL de `sql-wasm.wasm` (GeoPackage). */
  sqlWasmUrl?: string;
  /** Carpeta de GDAL-WASM (formatos adicionales). */
  gdalPath?: string;
  /** URL de teselas OSM para producción. */
  osmTileUrl?: string;
  /** Servidor de glifos de las etiquetas; `none` las desactiva. */
  glyphs?: string;
  basemap?: string;
  basemaps?: BasemapDef[];
  snapping?: Partial<SnapConfig>;
  /** Tolerancias XY/Z y reglas de la validación de geometrías. */
  validation?: Partial<ValidationConfig>;
  /** Proxy CORS para servicios WMS (ver `proxy/` del repositorio) y cuándo usarlo. */
  wmsProxy?: string;
  wmsProxyMode?: 'auto' | 'always' | 'never';
  /** Dónde se colocan las capas cargadas: `geometry` (polígonos abajo, puntos arriba; por defecto) o `load`. */
  layerOrder?: LayerOrderMode;
  /** Servicios del buscador de lugares (por defecto `cartociudad`, `ngbe` y `nominatim`). */
  searchSources?: SearchProvider[];
  /** Teselas de elevación de la vista 3D (plantilla `{z}/{x}/{y}`) y su codificación. */
  terrainUrl?: string;
  terrainEncoding?: 'terrarium' | 'mapbox';
  /** Idioma de la interfaz (`es`, `en`…). Sin valor, el del navegador (o inglés si no hay traducción). */
  lang?: string;
}

export const MAP_EDITOR_CONFIG = new InjectionToken<MapEditorConfig>('MAP_EDITOR_CONFIG', {
  providedIn: 'root',
  factory: () => ({}),
});

/**
 * Configuración global del editor:
 *
 * ```ts
 * bootstrapApplication(App, { providers: [provideMapEditor({ workerUrl: '/assets/maplibre/maplibre-gl-worker.mjs' })] });
 * ```
 */
export function provideMapEditor(config: MapEditorConfig): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: MAP_EDITOR_CONFIG, useValue: config }]);
}
