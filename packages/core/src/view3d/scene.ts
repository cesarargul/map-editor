import type { Geometry, Position } from 'geojson';
import type { EditorFeature, LayerInfo } from '../types.js';

/**
 * Escena de la vista 3D, sin dependencias de WebGL: las capas con Z pasan a trazos, polígonos y
 * puntos con su altura de dibujo y, si se pide, líneas verticales hasta el suelo. La dibuja deck.gl
 * (ver `view3d.ts`).
 *
 * Alturas: con terreno, la cota es absoluta (la Z por la exageración, igual que el relieve); sin
 * terreno, el mapa es plano y la Z se mide desde la mínima de las capas mostradas (por la exageración).
 */

export type Rgba = [number, number, number, number];

export interface ScenePath {
  layerId: string;
  featureId: string;
  path: Position[];
  color: Rgba;
  width: number;
}

export interface ScenePolygon {
  layerId: string;
  featureId: string;
  /** Anillos (el primero, exterior) con su altura. */
  polygon: Position[][];
  color: Rgba;
}

export interface ScenePoint {
  layerId: string;
  featureId: string;
  position: Position;
  color: Rgba;
  stroke: Rgba;
  radius: number;
}

export interface SceneDrop {
  from: Position;
  to: Position;
}

export interface Scene {
  paths: ScenePath[];
  polygons: ScenePolygon[];
  points: ScenePoint[];
  drops: SceneDrop[];
  /** Cota de referencia (la Z que queda a ras de suelo sin terreno), o `null` con terreno. */
  base: number | null;
  /** Hay entidades con Z que mostrar. */
  empty: boolean;
  /** Faltan líneas verticales porque el terreno aún no está cargado en algún punto. */
  pendingGround: boolean;
}

export interface SceneOptions {
  /** Relieve activado: cotas absolutas. */
  terrain: boolean;
  exaggeration: number;
  /** Líneas verticales hasta el suelo desde los puntos y los vértices de las líneas. */
  dropLines: boolean;
  /** Altura del suelo (ya exagerada) en un punto, con terreno; `null` si aún no se conoce. */
  ground?: (lng: number, lat: number) => number | null;
  /** Entidades seleccionadas (`capa/entidad`). */
  selected?: ReadonlySet<string>;
  selectedColor?: string;
  /** Máximo de líneas verticales (en capas muy grandes solo se ponen en los extremos de las líneas). */
  maxDrops?: number;
}

/** Color CSS `#rgb`/`#rrggbb` (o `rgb()`), con la opacidad indicada, como RGBA de 0 a 255. */
export function toRgba(color: string, opacity = 1): Rgba {
  const a = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), a];
  return [31, 111, 235, a];
}

const z = (c: Position, fallback: number) => (typeof c[2] === 'number' && Number.isFinite(c[2]) ? c[2] : fallback);

function eachPosition(g: Geometry, fn: (c: Position) => void): void {
  switch (g.type) {
    case 'Point':
      return fn(g.coordinates);
    case 'MultiPoint':
    case 'LineString':
      return g.coordinates.forEach(fn);
    case 'MultiLineString':
    case 'Polygon':
      return g.coordinates.forEach((l) => l.forEach(fn));
    case 'MultiPolygon':
      return g.coordinates.forEach((p) => p.forEach((l) => l.forEach(fn)));
    case 'GeometryCollection':
      return g.geometries.forEach((x) => eachPosition(x, fn));
  }
}

/** Capas que se muestran en 3D: las visibles con Z. */
export function layersWith3D(layers: readonly LayerInfo[]): LayerInfo[] {
  return layers.filter((l) => l.visible && l.source.hasZ);
}

/** Cota mínima de las entidades (la referencia sin terreno), o `null` si no hay ninguna. */
export function minZ(items: ReadonlyArray<{ layer: LayerInfo; features: readonly EditorFeature[] }>): number | null {
  let min = Infinity;
  for (const { layer, features } of items) {
    for (const f of features) if (f.geometry && f.status !== 'deleted') eachPosition(f.geometry, (c) => (min = Math.min(min, z(c, layer.defaultZ))));
  }
  return Number.isFinite(min) ? min : null;
}

export function buildScene(items: ReadonlyArray<{ layer: LayerInfo; features: readonly EditorFeature[] }>, opts: SceneOptions): Scene {
  const ex = opts.exaggeration > 0 ? opts.exaggeration : 1;
  const base = opts.terrain ? null : (minZ(items) ?? 0);
  const height = (c: Position, dz: number) => (opts.terrain ? z(c, dz) * ex : (z(c, dz) - base!) * ex);
  const ground = (c: Position) => (opts.terrain ? (opts.ground?.(c[0]!, c[1]!) ?? null) : 0);
  const sel = opts.selected ?? new Set<string>();
  const selColor = opts.selectedColor ?? '#ffb400';
  const scene: Scene = { paths: [], polygons: [], points: [], drops: [], base, empty: true, pendingGround: false };
  const maxDrops = opts.maxDrops ?? 20000;
  // Vértices candidatos a línea vertical: primero puntos y extremos, luego el resto de vértices
  const dropMain: Position[] = [];
  const dropMore: Position[] = [];

  for (const { layer, features } of items) {
    const st = layer.style;
    for (const f of features) {
      const g = f.geometry;
      if (!g || f.status === 'deleted') continue;
      const isSel = sel.has(`${layer.id}/${f.id}`);
      const lift = (c: Position): Position => [c[0]!, c[1]!, height(c, layer.defaultZ)];
      const line = (coords: Position[], width: number, color: string, opacity: number) => {
        if (coords.length < 2) return;
        const path = coords.map(lift);
        scene.paths.push({ layerId: layer.id, featureId: f.id, path, color: toRgba(isSel ? selColor : color, isSel ? 1 : opacity), width: isSel ? width + 2 : width });
        dropMain.push(path[0]!, path[path.length - 1]!);
        for (let i = 1; i < path.length - 1; i++) dropMore.push(path[i]!);
      };
      const point = (c: Position) => {
        const p = lift(c);
        scene.points.push({
          layerId: layer.id,
          featureId: f.id,
          position: p,
          color: toRgba(isSel ? selColor : st.color, isSel ? 1 : st.opacity),
          stroke: toRgba(st.pointStrokeColor, st.opacity),
          radius: isSel ? st.pointRadius + 2 : st.pointRadius,
        });
        dropMain.push(p);
      };
      const polygon = (rings: Position[][]) => {
        if (!rings[0] || rings[0].length < 4) return;
        const lifted = rings.map((r) => r.map(lift));
        scene.polygons.push({ layerId: layer.id, featureId: f.id, polygon: lifted, color: toRgba(isSel ? selColor : st.color, isSel ? 0.35 : st.fillOpacity) });
        for (const r of rings) line(r, Math.max(st.lineWidth, 1), st.strokeColor ?? st.color, st.opacity);
      };
      const visit = (geom: Geometry): void => {
        switch (geom.type) {
          case 'Point':
            return point(geom.coordinates);
          case 'MultiPoint':
            return geom.coordinates.forEach(point);
          case 'LineString':
            return line(geom.coordinates, st.lineWidth, st.color, st.opacity);
          case 'MultiLineString':
            return geom.coordinates.forEach((l) => line(l, st.lineWidth, st.color, st.opacity));
          case 'Polygon':
            return polygon(geom.coordinates);
          case 'MultiPolygon':
            return geom.coordinates.forEach(polygon);
          case 'GeometryCollection':
            return geom.geometries.forEach(visit);
        }
      };
      visit(g);
      scene.empty = false;
    }
  }

  if (opts.dropLines) {
    const seen = new Set<string>();
    for (const p of [...dropMain, ...dropMore]) {
      if (scene.drops.length >= maxDrops) break;
      const key = `${p[0]},${p[1]},${p[2]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const g = ground(p);
      if (g === null) {
        scene.pendingGround = true;
        continue;
      }
      if (Math.abs(p[2]! - g) < 0.01) continue;
      scene.drops.push({ from: [p[0]!, p[1]!, g], to: p });
    }
  }
  return scene;
}
