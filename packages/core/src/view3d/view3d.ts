import type { IControl, Map as MlMap, RasterDEMSourceSpecification } from 'maplibre-gl';
import type { Layer } from '@deck.gl/core';
import type { MapboxOverlay } from '@deck.gl/mapbox';
import type { Scene } from './scene.js';

/**
 * Vista 3D: relieve del terreno (MapLibre) y capas con Z dibujadas a su cota (deck.gl, cargado
 * solo al activarla). Las capas siguen pintándose también en el mapa, pegadas al terreno, como su
 * «sombra»: así se ve dónde caen y se pueden seleccionar y editar como siempre.
 */

export interface View3DSettings {
  /** Relieve del terreno (cotas absolutas). Sin él, la Z se mide desde la mínima de las capas. */
  terrain: boolean;
  /** Exageración vertical (del relieve y de las cotas). */
  exaggeration: number;
  /** Líneas verticales hasta el suelo. */
  dropLines: boolean;
  /** Teselas de elevación (plantilla `{z}/{x}/{y}`). */
  terrainUrl: string;
  /** Codificación de las teselas: `terrarium` (por defecto) o `mapbox` (Terrain-RGB). */
  terrainEncoding: 'terrarium' | 'mapbox';
  /** Zoom máximo de las teselas de elevación. */
  terrainMaxZoom: number;
  /** Atribución de las teselas de elevación (HTML). */
  terrainAttribution: string;
}

/** Teselas de elevación públicas de AWS (Tilezen/Mapzen, codificación terrarium, con CORS). */
export const DEFAULT_TERRAIN_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export const DEFAULT_VIEW3D: View3DSettings = {
  terrain: true,
  exaggeration: 1,
  dropLines: true,
  terrainUrl: DEFAULT_TERRAIN_URL,
  terrainEncoding: 'terrarium',
  terrainMaxZoom: 15,
  terrainAttribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Relieve: Tilezen Joerd</a>',
};

export function normalizeView3DSettings(s: Partial<View3DSettings> | undefined, prev: View3DSettings = DEFAULT_VIEW3D): View3DSettings {
  const out = { ...prev, ...Object.fromEntries(Object.entries(s ?? {}).filter(([, v]) => v !== undefined)) } as View3DSettings;
  out.exaggeration = Number.isFinite(out.exaggeration) && out.exaggeration > 0 ? Math.min(out.exaggeration, 50) : 1;
  out.terrainEncoding = out.terrainEncoding === 'mapbox' ? 'mapbox' : 'terrarium';
  out.terrainUrl = out.terrainUrl?.trim() || DEFAULT_TERRAIN_URL;
  out.terrainMaxZoom = Number.isFinite(out.terrainMaxZoom) && out.terrainMaxZoom > 0 ? out.terrainMaxZoom : 15;
  return out;
}

export const TERRAIN_SOURCE = 'me-terrain';
const HILLSHADE_SOURCE = 'me-hillshade';
const HILLSHADE_LAYER = 'me-hillshade';

type DeckModules = { MapboxOverlay: typeof MapboxOverlay; layers: typeof import('@deck.gl/layers') };
let deckModules: Promise<DeckModules> | null = null;

/** Carga deck.gl (una vez). */
function loadDeck(): Promise<DeckModules> {
  deckModules ??= Promise.all([import('@deck.gl/mapbox'), import('@deck.gl/layers')]).then(([m, layers]) => ({ MapboxOverlay: m.MapboxOverlay, layers }));
  deckModules.catch(() => (deckModules = null));
  return deckModules;
}

/** WebGL2 disponible (deck.gl 9 lo necesita). */
export function webgl2Available(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

/**
 * deck.gl (9.4) lee `map.transform.elevation` para situar la cámara cuando hay relieve, pero
 * MapLibre 6 ya no expone `transform`. Se le da un objeto equivalente con la API pública.
 */
function shimTransform(map: MlMap): void {
  if ('transform' in map) return;
  Object.defineProperty(map, 'transform', {
    configurable: true,
    value: {
      get elevation() {
        return map.getTerrain() ? map.getCenterElevation() : 0;
      },
      get height() {
        return map.getCanvas().clientHeight;
      },
    },
  });
}

export class View3D {
  private overlay: MapboxOverlay | null = null;
  private deck: DeckModules | null = null;
  private active = false;

  constructor(
    private readonly map: MlMap,
    private settings: View3DSettings,
  ) {}

  isActive(): boolean {
    return this.active;
  }

  getSettings(): View3DSettings {
    return { ...this.settings };
  }

  /** Activa la vista: carga deck.gl, pone el relieve e inclina el mapa. */
  async enable(): Promise<void> {
    if (this.active) return;
    if (!webgl2Available()) throw new Error('webgl2');
    this.deck = await loadDeck();
    this.active = true;
    shimTransform(this.map);
    this.overlay = new this.deck.MapboxOverlay({ interleaved: true, layers: [] });
    this.map.addControl(this.overlay as unknown as IControl);
    this.map.setMaxPitch(85);
    this.applyTerrain();
    if (this.map.getPitch() < 30) this.map.easeTo({ pitch: 60, duration: 800 });
  }

  /** Vuelve al mapa plano. */
  disable(): void {
    if (!this.active) return;
    this.active = false;
    if (this.overlay) {
      this.map.removeControl(this.overlay as unknown as IControl);
      this.overlay = null;
    }
    this.removeTerrain();
    this.map.easeTo({ pitch: 0, duration: 600 });
  }

  update(settings: View3DSettings): void {
    const terrainChanged = settings.terrain !== this.settings.terrain || settings.terrainUrl !== this.settings.terrainUrl || settings.terrainEncoding !== this.settings.terrainEncoding || settings.terrainMaxZoom !== this.settings.terrainMaxZoom;
    this.settings = settings;
    if (!this.active) return;
    if (terrainChanged) this.removeTerrain();
    this.applyTerrain();
  }

  /** Tras cambiar el mapa base (estilo nuevo): vuelve a poner el relieve. */
  styleChanged(): void {
    if (this.active) this.applyTerrain();
  }

  /** Altura del terreno (ya exagerada) en un punto, si está cargada. */
  groundAt(lng: number, lat: number): number | null {
    if (!this.active || !this.settings.terrain || !this.map.getTerrain()) return null;
    try {
      return this.map.queryTerrainElevation([lng, lat]);
    } catch {
      return null;
    }
  }

  /** Dibuja la escena con deck.gl. */
  render(scene: Scene): void {
    if (!this.active || !this.overlay || !this.deck) return;
    const { PathLayer, SolidPolygonLayer, ScatterplotLayer, LineLayer } = this.deck.layers;
    // Por encima del terreno siempre: las tuberías enterradas también se ven («rayos X»)
    const parameters = { depthCompare: 'always' as const, depthWriteEnabled: false };
    const layers: Layer[] = [
      new SolidPolygonLayer({ id: 'me3d-polygons', data: scene.polygons, getPolygon: (d) => d.polygon, getFillColor: (d) => d.color, _full3d: true, parameters }),
      new LineLayer({ id: 'me3d-drops', data: scene.drops, getSourcePosition: (d) => d.from, getTargetPosition: (d) => d.to, getColor: [90, 90, 90, 170], getWidth: 1, widthUnits: 'pixels', parameters }),
      new PathLayer({ id: 'me3d-paths', data: scene.paths, getPath: (d) => d.path, getColor: (d) => d.color, getWidth: (d) => Math.max(d.width, 1), widthUnits: 'pixels', capRounded: true, jointRounded: true, billboard: true, parameters }),
      new ScatterplotLayer({
        id: 'me3d-points',
        data: scene.points,
        getPosition: (d) => d.position,
        getFillColor: (d) => d.color,
        getLineColor: (d) => d.stroke,
        getRadius: (d) => d.radius,
        radiusUnits: 'pixels',
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 1.5,
        billboard: true,
        parameters,
      }),
    ];
    this.overlay.setProps({ layers });
  }

  private applyTerrain(): void {
    const map = this.map;
    if (!this.settings.terrain) {
      this.removeTerrain();
      return;
    }
    const spec = (): RasterDEMSourceSpecification => ({
      type: 'raster-dem',
      tiles: [this.settings.terrainUrl],
      tileSize: 256,
      maxzoom: this.settings.terrainMaxZoom,
      encoding: this.settings.terrainEncoding,
      attribution: this.settings.terrainAttribution,
    });
    if (!map.getSource(TERRAIN_SOURCE)) map.addSource(TERRAIN_SOURCE, spec());
    // El sombreado usa su propia fuente (recomendación de MapLibre)
    if (!map.getSource(HILLSHADE_SOURCE)) map.addSource(HILLSHADE_SOURCE, { ...spec(), attribution: '' });
    if (!map.getLayer(HILLSHADE_LAYER)) {
      // Encima del mapa base y debajo de las capas del editor
      const before = map.getStyle().layers.find((l) => l.id.startsWith('me-') || l.id.startsWith('wms-'))?.id;
      map.addLayer({ id: HILLSHADE_LAYER, type: 'hillshade', source: HILLSHADE_SOURCE, paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#3d3d3d' } }, before);
    }
    map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: this.settings.exaggeration });
  }

  private removeTerrain(): void {
    const map = this.map;
    if (map.getTerrain()) map.setTerrain(null);
    if (map.getLayer(HILLSHADE_LAYER)) map.removeLayer(HILLSHADE_LAYER);
    for (const s of [HILLSHADE_SOURCE, TERRAIN_SOURCE]) if (map.getSource(s)) map.removeSource(s);
  }
}
