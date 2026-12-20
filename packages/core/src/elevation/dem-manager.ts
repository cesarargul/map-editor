/**
 * MDT cargados en el editor: la lista, su guardado (IndexedDB, con la clave de la sesión), el
 * protocolo de MapLibre que genera sus teselas (relieve 3D y sombreado) y las capas de sombreado.
 */
import * as maplibregl from 'maplibre-gl';
import type { Map as MlMap } from 'maplibre-gl';
import { createStore, del, get, keys, set, clear, type UseStore } from 'idb-keyval';
import type { HeightGrid } from './grid.js';
import { Dem, type DemInfo } from './dem.js';
import { baseTileHeights, demTileHeights, encodeTerrarium, hillshade, pixelMeters, rgbaToPng, tileBounds, tileTouchesDems, zoomForCell } from './dem-tiles.js';
import { decodeImage, type RgbaImage } from './sources.js';

/** Dónde se guardan las rejillas de los MDT. */
export interface DemStorage {
  get(id: string): Promise<{ grid: HeightGrid; crs: string } | null>;
  put(id: string, data: { grid: HeightGrid; crs: string }): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

export class IndexedDbDemStorage implements DemStorage {
  private store: UseStore | null = null;
  constructor(private readonly namespace = 'default') {}

  private db(): UseStore {
    this.store ??= createStore('map-editor-dems', 'dems');
    return this.store;
  }

  private key(id: string) {
    return `${this.namespace}/${id}`;
  }

  async get(id: string) {
    try {
      return ((await get(this.key(id), this.db())) as { grid: HeightGrid; crs: string } | undefined) ?? null;
    } catch {
      return null;
    }
  }

  async put(id: string, data: { grid: HeightGrid; crs: string }) {
    await set(this.key(id), data, this.db());
  }

  async delete(id: string) {
    await del(this.key(id), this.db());
  }

  async clear() {
    const prefix = `${this.namespace}/`;
    const all = (await keys(this.db())).map(String);
    if (all.every((k) => k.startsWith(prefix))) await clear(this.db());
    else await Promise.all(all.filter((k) => k.startsWith(prefix)).map((k) => del(k, this.db())));
  }
}

/** Relieve base de la vista 3D (el de los ajustes), sobre el que se ponen los MDT. */
export interface BaseTerrain {
  url: string;
  encoding: 'terrarium' | 'mapbox';
  maxzoom: number;
}

/** Fuente de relieve para la vista 3D cuando hay MDT. */
export interface DemTerrainSpec {
  tiles: string;
  maxzoom: number;
}

const SHADE_PREFIX = 'dem-shade-';
const BASE_CACHE = 96;
let protocolSeq = 0;

export class DemManager {
  private dems: Dem[] = [];
  private version = 0;
  private readonly protocol = `me-dem-${++protocolSeq}`;
  private baseCache = new Map<string, Promise<{ img: RgbaImage; bytes: ArrayBuffer } | null>>();
  private emptyPng: Promise<ArrayBuffer> | null = null;
  private shaded = new Map<string, string>();

  constructor(
    private readonly map: MlMap,
    private readonly opts: {
      base: () => BaseTerrain;
      fetchBlob: (url: string, signal?: AbortSignal) => Promise<Blob>;
      storage: DemStorage | null;
    },
  ) {
    maplibregl.addProtocol(this.protocol, (params, abort) => this.tile(params.url, abort.signal).then((data) => ({ data })));
  }

  dispose(): void {
    maplibregl.removeProtocol(this.protocol);
  }

  list(): Dem[] {
    return this.dems;
  }

  infos(): DemInfo[] {
    return this.dems.map((d) => ({ ...d.info }));
  }

  get(id: string): Dem | undefined {
    return this.dems.find((d) => d.info.id === id);
  }

  visible(): Dem[] {
    return this.dems.filter((d) => d.info.visible);
  }

  async add(info: DemInfo, grid: HeightGrid, persist = true): Promise<Dem> {
    const dem = new Dem(info, grid);
    this.dems = [...this.dems.filter((d) => d.info.id !== info.id), dem];
    this.changed();
    if (persist) await this.opts.storage?.put(info.id, { grid, crs: info.crs }).catch(() => undefined);
    return dem;
  }

  /** Vuelve a cargar los MDT guardados de una sesión (los que ya no están en el almacén se saltan). */
  async restore(infos: DemInfo[]): Promise<number> {
    let n = 0;
    for (const info of infos) {
      const saved = await this.opts.storage?.get(info.id);
      if (!saved) continue;
      await this.add({ ...info }, saved.grid, false);
      n++;
    }
    return n;
  }

  remove(id: string): void {
    if (!this.get(id)) return;
    this.dems = this.dems.filter((d) => d.info.id !== id);
    this.changed();
    void this.opts.storage?.delete(id).catch(() => undefined);
  }

  update(id: string, patch: Partial<Pick<DemInfo, 'name' | 'visible' | 'opacity'>>): void {
    const d = this.get(id);
    if (!d) return;
    const relief = patch.visible !== undefined && patch.visible !== d.info.visible;
    d.info = { ...d.info, ...patch, opacity: Math.max(0, Math.min(1, patch.opacity ?? d.info.opacity)) };
    if (relief) this.changed();
    else this.sync();
  }

  /** Borra lo guardado (al descartar la sesión) y vuelve a guardar los MDT abiertos ahora. */
  async resetStorage(): Promise<void> {
    const st = this.opts.storage;
    if (!st) return;
    await st.clear().catch(() => undefined);
    for (const d of this.dems) await st.put(d.info.id, { grid: d.grid, crs: d.info.crs }).catch(() => undefined);
  }

  /** Cambió el relieve base (ajustes de la vista 3D): las teselas generadas ya no valen. */
  baseChanged(): void {
    this.baseCache.clear();
    this.version++;
  }

  private changed(): void {
    this.version++;
    this.sync();
  }

  /** Relieve 3D con los MDT visibles encima del base, o `null` si no hay ninguno. */
  terrainSpec(): DemTerrainSpec | null {
    const vis = this.visible();
    if (!vis.length) return null;
    const base = this.opts.base();
    // Zoom en el que un píxel de tesela ya es como la celda (2 m → 16): más sería mucho más trabajo
    // para la GPU sin ganar detalle
    const z = Math.max(...vis.map((d) => Math.ceil(zoomForCell(d.info.cellSize, (d.info.bbox[1] + d.info.bbox[3]) / 2) - 0.05)));
    return { tiles: `${this.protocol}://3d/{z}/{x}/{y}?v=${this.version}`, maxzoom: Math.max(base.maxzoom, Math.min(17, z)) };
  }

  /** Capas de sombreado en el mapa, por debajo de las capas de imagen (WMS/WMTS) y las del editor. */
  sync(): void {
    const map = this.map;
    if (!map.getStyle()) return;
    const ids = new Set(this.dems.map((d) => d.info.id));
    for (const [id] of this.shaded) {
      if (ids.has(id)) continue;
      if (map.getLayer(SHADE_PREFIX + id)) map.removeLayer(SHADE_PREFIX + id);
      if (map.getSource(SHADE_PREFIX + id)) map.removeSource(SHADE_PREFIX + id);
      this.shaded.delete(id);
    }
    const before = () => map.getStyle().layers.find((l) => l.id.startsWith('wms-') || l.id.startsWith('me-'))?.id;
    for (const d of this.dems) {
      const id = SHADE_PREFIX + d.info.id;
      if (!map.getSource(id)) {
        const lat = (d.info.bbox[1] + d.info.bbox[3]) / 2;
        map.addSource(id, {
          type: 'raster',
          tiles: [`${this.protocol}://shade/${d.info.id}/{z}/{x}/{y}`],
          tileSize: 256,
          bounds: d.info.bbox,
          maxzoom: Math.max(1, Math.min(18, Math.round(zoomForCell(d.info.cellSize, lat)))),
        });
      }
      if (!map.getLayer(id)) map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, before());
      map.setPaintProperty(id, 'raster-opacity', d.info.opacity);
      map.setLayoutProperty(id, 'visibility', d.info.visible ? 'visible' : 'none');
      this.shaded.set(d.info.id, id);
    }
  }

  /** Tras cambiar el estilo (mapa base): las capas de sombreado hay que volver a crearlas. */
  styleChanged(): void {
    this.shaded.clear();
    this.sync();
  }

  // --- Teselas ------------------------------------------------------------------------------

  private async tile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const m = /^[^:]+:\/\/(3d|shade)\/(?:([^/]+)\/)?(\d+)\/(\d+)\/(\d+)/.exec(url);
    if (!m) throw new Error(`DEM: ${url}`);
    const [z, x, y] = [Number(m[3]), Number(m[4]), Number(m[5])];
    if (m[1] === 'shade') {
      const dem = this.get(m[2] ?? '');
      if (!dem || !tileTouchesDems([dem], z, x, y)) return this.empty();
      const heights = demTileHeights([dem], z, x, y, 256, 1);
      const b = tileBounds(z, x, y);
      return rgbaToPng(hillshade(heights, 256, pixelMeters(z, (b[1] + b[3]) / 2)), 256);
    }
    return this.reliefTile(z, x, y, signal);
  }

  private empty(): Promise<ArrayBuffer> {
    this.emptyPng ??= rgbaToPng(new Uint8ClampedArray(256 * 256 * 4), 256);
    return this.emptyPng;
  }

  /** Tesela del relieve base (la propia o una antecesora); `null` si no se puede descargar. */
  private baseTile(z: number, x: number, y: number) {
    const base = this.opts.base();
    const key = `${z}/${x}/${y}`;
    let pr = this.baseCache.get(key);
    if (!pr) {
      const url = base.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
      pr = this.opts
        // Sin la señal de cancelación: la tesela se comparte entre varias peticiones
        .fetchBlob(url)
        .then(async (blob) => ({ bytes: await blob.arrayBuffer(), img: await decodeImage(blob) }))
        // Sin relieve base (sin red, servicio caído): llano a 0 m fuera de los MDT; no se reintenta
        // hasta que cambie el relieve base, para no repetir la descarga en cada tesela
        .catch(() => null);
      this.baseCache.set(key, pr);
      if (this.baseCache.size > BASE_CACHE) this.baseCache.delete(this.baseCache.keys().next().value!);
    }
    return pr;
  }

  private async reliefTile(z: number, x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer> {
    const base = this.opts.base();
    const zb = Math.min(z, base.maxzoom);
    const s = 2 ** (z - zb);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const parent = await this.baseTile(zb, Math.floor(x / s), Math.floor(y / s));
    const vis = this.visible();
    const touches = tileTouchesDems(vis, z, x, y);
    // Sin MDT y la tesela base tal cual: se devuelve sin tocar
    if (!touches && parent && zb === z && base.encoding === 'terrarium') return parent.bytes;
    const heights = parent ? baseTileHeights(parent.img, base.encoding, z, x, y, zb) : new Float32Array(256 * 256);
    if (touches) {
      const dem = demTileHeights(vis, z, x, y);
      for (let i = 0; i < heights.length; i++) if (!Number.isNaN(dem[i]!)) heights[i] = dem[i]!;
    }
    return rgbaToPng(encodeTerrarium(heights), 256);
  }
}
