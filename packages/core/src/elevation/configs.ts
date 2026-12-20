/**
 * Configuraciones de terreno guardadas para «Subir a cota»: qué capas (y qué subconjunto, con una
 * condición WHERE) forman la triangulación, cuáles son líneas de rotura, la longitud máxima de lado
 * y el MDT de respaldo donde la triangulación no llega.
 */
import type { MdtSource } from './sources.js';

export interface TerrainRow {
  /** Nombre de la capa (se busca por nombre al usar la configuración, sin distinguir mayúsculas). */
  layer: string;
  /** Condición WHERE (vacía = todos los elementos). */
  where?: string;
  /** Sus tramos son líneas de rotura (por defecto sí). */
  breaklines?: boolean;
}

export type TerrainFallback = 'none' | MdtSource;

export interface TerrainConfig {
  name: string;
  rows: TerrainRow[];
  /** Metros; 0 = sin límite. */
  maxEdge: number;
  fallback: TerrainFallback;
}

export const TERRAIN_FALLBACKS: readonly TerrainFallback[] = ['none', 'dem', 'ign5', 'ign25', 'global'];

/** Dónde se guardan las configuraciones (por defecto, `localStorage`). */
export interface TerrainConfigStorage {
  load(): TerrainConfig[];
  save(configs: TerrainConfig[]): void;
}

export const TERRAIN_CONFIGS_KEY = 'map-editor:terrain-configs';

export function localTerrainStorage(key = TERRAIN_CONFIGS_KEY): TerrainConfigStorage {
  return {
    load() {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        return raw ? normalizeTerrainConfigs(JSON.parse(raw)) : [];
      } catch {
        return [];
      }
    },
    save(configs) {
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(configs));
      } catch {
        /* almacenamiento no disponible */
      }
    },
  };
}

export function memoryTerrainStorage(initial: TerrainConfig[] = []): TerrainConfigStorage {
  let list = normalizeTerrainConfigs(initial);
  return {
    load: () => list.map((c) => structuredClone(c)),
    save: (c) => {
      list = c.map((x) => structuredClone(x));
    },
  };
}

/** Limpia una fila (devuelve `null` si no tiene capa). */
export function normalizeTerrainRow(r: unknown): TerrainRow | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const layer = typeof o['layer'] === 'string' ? o['layer'].trim() : '';
  if (!layer) return null;
  const where = typeof o['where'] === 'string' ? o['where'].trim() : '';
  return { layer, ...(where ? { where } : {}), breaklines: o['breaklines'] !== false };
}

/** Limpia una configuración (devuelve `null` si no tiene nombre). */
export function normalizeTerrainConfig(c: unknown): TerrainConfig | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const name = typeof o['name'] === 'string' ? o['name'].trim() : '';
  if (!name) return null;
  const rows = (Array.isArray(o['rows']) ? o['rows'] : []).map(normalizeTerrainRow).filter((x): x is TerrainRow => !!x);
  const me = Number(o['maxEdge']);
  const fb = o['fallback'] as TerrainFallback;
  return { name, rows, maxEdge: Number.isFinite(me) && me > 0 ? me : 0, fallback: TERRAIN_FALLBACKS.includes(fb) ? fb : 'none' };
}

/** Lista válida y sin nombres repetidos (gana la última). Acepta `{ configs: [...] }` (fichero exportado). */
export function normalizeTerrainConfigs(v: unknown): TerrainConfig[] {
  const arr = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as { configs?: unknown }).configs) ? (v as { configs: unknown[] }).configs : [];
  const byName = new Map<string, TerrainConfig>();
  for (const c of arr) {
    const n = normalizeTerrainConfig(c);
    if (n) byName.set(n.name.toLowerCase(), n);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Texto JSON para exportar a fichero. */
export function terrainConfigsToJson(configs: TerrainConfig[]): string {
  return JSON.stringify({ type: 'map-editor-terrain-configs', version: 1, configs }, null, 2);
}
