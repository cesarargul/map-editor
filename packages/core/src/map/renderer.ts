import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import type { FeatureStore } from '../store/store.js';
import type { EditorFeature, LayerInfo, LayerStyle, LineDash } from '../types.js';
import { LABEL_FONTS, labelLayers, type LabelFont } from './labels.js';
import type { RasterLayerInfo } from '../wms/source.js';
import { thematicExpression } from './thematic.js';
import { zoomRangeFor, type ScaleRange } from './scale.js';

export const OVERLAY_SOURCE = 'me-overlay';
export const FLASH_SOURCE = 'me-flash';
export const ISSUES_SOURCE = 'me-issues';
export const SEARCH_SOURCE = 'me-search';
export const GPS_SOURCE = 'me-gps';
export const FID = '__fid';
export const STATUS = '__status';

const OVERLAY_LAYERS = ['me-search-fill', 'me-search-line', 'me-search-point', 'me-gps-accuracy', 'me-gps-accuracy-line', 'me-gps-track', 'me-gps-point', 'me-issues-area', 'me-issues-area-line', 'me-issues', 'me-overlay-fill', 'me-overlay-part', 'me-overlay-removed', 'me-overlay-guide', 'me-overlay-line', 'me-overlay-midpoint', 'me-overlay-vertex', 'me-flash', 'me-overlay-snap'] as const;

export const SELECTED_COLOR = '#ffb400';
/** Color de la parte resaltada desde la tabla de vértices. */
export const PART_COLOR = '#00b8d4';
/** Color del lugar encontrado con el buscador. */
export const SEARCH_COLOR = '#d81b60';
/** Color de la posición del GPS. */
export const GPS_COLOR = '#1a73e8';
/** Zona de un solape o un hueco entre polígonos (incidencias que se arreglan eligiendo a mano). */
const ISSUE_AREA_COLOR = '#fdd835';
const STATUS_COLOR: ExpressionSpecification = ['match', ['get', STATUS], 'new', '#2ecc71', 'modified', '#ff7f0e', 'transparent'];

export const sourceId = (layerId: string) => `me-src-${layerId}`;
export const rasterSourceId = (id: string) => `wms-src-${id}`;
export const rasterLayerId = (id: string) => `wms-${id}`;
export const renderLayerIds = (layerId: string) => ({
  fill: `me-${layerId}-fill`,
  changes: `me-${layerId}-changes`,
  line: `me-${layerId}-line`,
  point: `me-${layerId}-point`,
});

/** Capas de etiquetas de una capa del editor: puntos y polígonos (un texto por entidad) y líneas (a lo largo). */
export const labelLayerIds = (layerId: string) => ({ point: `me-${layerId}-label`, line: `me-${layerId}-label-line` });

const LINES_ONLY: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]];
const NOT_LINES: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint', 'Polygon', 'MultiPolygon']]];

const POLY: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]];
const LINEISH: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']]];
const POINT: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]];

/** Patrón de trazo en múltiplos del grosor (con extremos redondeados, que alargan cada trazo medio grosor por lado). */
const DASH: Record<LineDash, number[] | undefined> = { solid: undefined, dashed: [2, 3], dotted: [0, 2], dashdot: [3, 3, 0, 3] };

/**
 * Propiedades de pintado de las capas de MapLibre de una capa del editor según su estilo. `dim`
 * multiplica las opacidades (en la vista 3D, la «sombra» en el suelo de las capas con Z).
 */
export function layerPaint(base: LayerStyle, dim = 1) {
  const style = dim === 1 ? base : { ...base, opacity: base.opacity * dim, fillOpacity: base.fillOpacity * dim };
  const selected: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
  const hover: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];
  const w = style.lineWidth;
  const r = style.pointRadius;
  // Color de cada entidad: el de la capa o según el valor de un campo
  const color: ExpressionSpecification | string = style.thematic ? thematicExpression(style.thematic) : style.color;
  return {
    fill: { 'fill-color': ['case', selected, SELECTED_COLOR, color], 'fill-opacity': style.fillOpacity },
    changes: { 'line-width': Math.max(w, 1) + 6 },
    line: {
      'line-color': ['case', selected, SELECTED_COLOR, POLY, style.strokeColor ?? color, color],
      'line-width': ['case', selected, w + 2, hover, w + 1.5, w],
      'line-opacity': ['case', selected, 1, style.opacity],
      'line-dasharray': DASH[style.lineDash],
    },
    point: {
      'circle-radius': ['case', selected, r + 2, hover, r + 1, r],
      'circle-color': ['case', selected, SELECTED_COLOR, color],
      'circle-opacity': ['case', selected, 1, style.opacity],
      // Las entidades nuevas o modificadas llevan el borde del color de su estado
      'circle-stroke-color': ['match', ['get', STATUS], 'new', '#2ecc71', 'modified', '#ff7f0e', style.pointStrokeColor],
      'circle-stroke-width': ['match', ['get', STATUS], 'original', style.pointStrokeWidth, Math.max(3, style.pointStrokeWidth)],
      'circle-stroke-opacity': ['case', selected, 1, style.opacity],
    },
  } satisfies Record<keyof ReturnType<typeof renderLayerIds>, Record<string, unknown>>;
}

/** Estilo básico con el que se dibuja una capa cuyo estilo MapLibre no admite (conserva el color si es válido). */
function safeStyle(style: LayerStyle): LayerStyle {
  return { color: /^#[0-9a-f]{3,8}$/i.test(style.color) ? style.color : '#3388ff', fillOpacity: 0.25, lineWidth: 2.5, lineDash: 'solid', opacity: 1, pointRadius: 5, pointStrokeColor: '#ffffff', pointStrokeWidth: 1.5 };
}

/** Quita las propiedades sin valor (MapLibre no las admite al crear la capa). */
const hasRange = (r: ScaleRange | undefined) => !!r && (!!r.minScale || !!r.maxScale);

const defined = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function toRenderFeature(f: Readonly<EditorFeature>): Feature {
  return {
    type: 'Feature',
    geometry: f.geometry as Geometry,
    properties: { ...f.properties, [FID]: f.id, [STATUS]: f.status },
  };
}

/** Sincroniza el almacén con fuentes y capas de MapLibre. */
export class Renderer {
  constructor(
    private readonly map: MlMap,
    private readonly store: FeatureStore,
    /** Pantalla táctil: asas más grandes. */
    private readonly coarse = false,
    /** Tipografías de las etiquetas. */
    private readonly labelFonts: LabelFont[] = LABEL_FONTS,
  ) {}

  /** Crea las capas de etiquetas de la capa y aplica su estilo. */
  private ensureLabels(layer: LayerInfo): void {
    const map = this.map;
    const src = sourceId(layer.id);
    if (!map.getSource(src)) return;
    const ids = labelLayerIds(layer.id);
    const label = layer.style.label;
    const vis = layer.visible && label ? 'visible' : 'none';
    const before = this.firstOverlayLayer();
    if (!map.getLayer(ids.point)) map.addLayer({ id: ids.point, type: 'symbol', source: src, filter: NOT_LINES, layout: { visibility: vis } }, before);
    if (!map.getLayer(ids.line)) map.addLayer({ id: ids.line, type: 'symbol', source: src, filter: LINES_ONLY, layout: { visibility: vis } }, before);
    const st = label ? labelLayers(label, this.labelFonts, this.dimFor(layer.id)) : null;
    for (const key of ['point', 'line'] as const) {
      const id = ids[key];
      map.setLayoutProperty(id, 'visibility', vis);
      if (!st) continue;
      for (const [prop, value] of Object.entries(st[key].layout)) map.setLayoutProperty(id, prop as Parameters<MlMap['setLayoutProperty']>[1], value as never);
      for (const [prop, value] of Object.entries(st[key].paint)) map.setPaintProperty(id, prop as Parameters<MlMap['setPaintProperty']>[1], value as never);
    }
    this.applyScaleRange(layer);
    this.raiseLabels();
  }

  /** Las etiquetas, encima de todas las capas vectoriales (y debajo de marcadores y asas). */
  private raiseLabels(): void {
    const before = this.firstOverlayLayer();
    for (const layer of this.store.getLayers()) {
      for (const id of Object.values(labelLayerIds(layer.id))) if (this.map.getLayer(id)) this.map.moveLayer(id, before);
    }
  }

  /** Crea fuentes/capas que falten (tras cargar un estilo nuevo). */
  ensureAll(): void {
    this.ensureOverlay();
    // Cada capa por separado: un fallo en una no deja sin dibujar las siguientes
    for (const layer of this.store.getLayers()) {
      try {
        this.ensureLayer(layer);
      } catch (err) {
        this.onStyleError?.(layer.id, err instanceof Error ? err.message : String(err));
      }
    }
  }

  ensureOverlay(): void {
    const map = this.map;
    if (!map.getSource(OVERLAY_SOURCE)) {
      map.addSource(OVERLAY_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    }
    const add = (spec: Parameters<MlMap['addLayer']>[0]) => {
      if (!map.getLayer(spec.id)) map.addLayer(spec);
    };
    // Lugar encontrado con el buscador: debajo de las incidencias y de las asas de edición
    if (!map.getSource(SEARCH_SOURCE)) {
      map.addSource(SEARCH_SOURCE, { type: 'geojson', data: this.search });
    }
    add({ id: 'me-search-fill', type: 'fill', source: SEARCH_SOURCE, filter: POLY, paint: { 'fill-color': SEARCH_COLOR, 'fill-opacity': 0.12 } });
    add({
      id: 'me-search-line',
      type: 'line',
      source: SEARCH_SOURCE,
      filter: LINEISH,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': SEARCH_COLOR, 'line-width': 3, 'line-dasharray': [2, 1.5] },
    });
    add({
      id: 'me-search-point',
      type: 'circle',
      source: SEARCH_SOURCE,
      filter: ['==', ['get', 'kind'], 'search-point'],
      paint: { 'circle-radius': this.coarse ? 10 : 8, 'circle-color': SEARCH_COLOR, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 },
    });
    // Posición del GPS: círculo de precisión, tramo pendiente de grabar y punto
    if (!map.getSource(GPS_SOURCE)) {
      map.addSource(GPS_SOURCE, { type: 'geojson', data: this.gps });
    }
    add({ id: 'me-gps-accuracy', type: 'fill', source: GPS_SOURCE, filter: ['==', ['get', 'kind'], 'gps-accuracy'], paint: { 'fill-color': GPS_COLOR, 'fill-opacity': 0.12 } });
    add({ id: 'me-gps-accuracy-line', type: 'line', source: GPS_SOURCE, filter: ['==', ['get', 'kind'], 'gps-accuracy'], paint: { 'line-color': GPS_COLOR, 'line-width': 1, 'line-opacity': 0.5 } });
    add({ id: 'me-gps-track', type: 'line', source: GPS_SOURCE, filter: ['==', ['get', 'kind'], 'gps-track'], paint: { 'line-color': GPS_COLOR, 'line-width': 2, 'line-dasharray': [1, 1.5] } });
    add({
      id: 'me-gps-point',
      type: 'circle',
      source: GPS_SOURCE,
      filter: ['==', ['get', 'kind'], 'gps-point'],
      paint: { 'circle-radius': this.coarse ? 9 : 7, 'circle-color': ['case', ['boolean', ['get', 'stale'], false], '#9e9e9e', GPS_COLOR], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 },
    });
    // Marcadores de incidencias de calidad: por debajo de las asas de edición
    if (!map.getSource(ISSUES_SOURCE)) {
      map.addSource(ISSUES_SOURCE, { type: 'geojson', data: this.issues });
    }
    // Zona de un solape o un hueco entre polígonos, en amarillo (más intensa la de la incidencia elegida)
    const isArea: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]];
    add({
      id: 'me-issues-area',
      type: 'fill',
      source: ISSUES_SOURCE,
      filter: isArea,
      paint: { 'fill-color': ISSUE_AREA_COLOR, 'fill-opacity': ['case', ['boolean', ['get', 'active'], false], 0.65, 0.35] },
    });
    add({
      id: 'me-issues-area-line',
      type: 'line',
      source: ISSUES_SOURCE,
      filter: isArea,
      paint: { 'line-color': '#f9a825', 'line-width': ['case', ['boolean', ['get', 'active'], false], 2.5, 1.5] },
    });
    add({
      id: 'me-issues',
      type: 'circle',
      source: ISSUES_SOURCE,
      filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'active'], false], this.coarse ? 13 : 10, this.coarse ? 8 : 6],
        'circle-color': ['match', ['get', 'severity'], 'error', '#e53935', '#fb8c00'],
        'circle-opacity': ['case', ['boolean', ['get', 'active'], false], 0.35, 0.9],
        'circle-stroke-color': ['case', ['boolean', ['get', 'active'], false], ['match', ['get', 'severity'], 'error', '#e53935', '#fb8c00'], '#ffffff'],
        'circle-stroke-width': ['case', ['boolean', ['get', 'active'], false], 3, 1.5],
      },
    });
    const kind = (k: string | string[]): ExpressionSpecification =>
      Array.isArray(k) ? ['in', ['get', 'kind'], ['literal', k]] : ['==', ['get', 'kind'], k];
    add({ id: 'me-overlay-fill', type: 'fill', source: OVERLAY_SOURCE, filter: kind('sketch-fill'), paint: { 'fill-color': SELECTED_COLOR, 'fill-opacity': 0.15 } });
    // Parte (anillo o línea) elegida en la tabla de vértices
    add({
      id: 'me-overlay-part',
      type: 'line',
      source: OVERLAY_SOURCE,
      filter: kind('part'),
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PART_COLOR, 'line-width': this.coarse ? 10 : 8, 'line-opacity': 1 },
    });
    // Tramo que va a quitar «Recortar línea»
    add({
      id: 'me-overlay-removed',
      type: 'line',
      source: OVERLAY_SOURCE,
      filter: kind('removed'),
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': '#e53935', 'line-width': this.coarse ? 7 : 5, 'line-opacity': 0.8, 'line-dasharray': [1.5, 1] },
    });
    // Guías de construcción (ortogonal, paralela, extensión, eje de simetría…)
    add({
      id: 'me-overlay-guide',
      type: 'line',
      source: OVERLAY_SOURCE,
      filter: kind('guide'),
      paint: { 'line-color': '#8e24aa', 'line-width': 1.5, 'line-dasharray': [4, 3] },
    });
    add({
      id: 'me-overlay-line',
      type: 'line',
      source: OVERLAY_SOURCE,
      filter: kind(['sketch-line', 'box']),
      paint: { 'line-color': SELECTED_COLOR, 'line-width': 2, 'line-dasharray': [2, 1.5] },
    });
    add({
      id: 'me-overlay-midpoint',
      type: 'circle',
      source: OVERLAY_SOURCE,
      filter: kind('midpoint'),
      paint: { 'circle-radius': this.coarse ? 6 : 3.5, 'circle-color': '#ffffff', 'circle-opacity': 0.85, 'circle-stroke-color': SELECTED_COLOR, 'circle-stroke-width': 1.5 },
    });
    add({
      id: 'me-overlay-vertex',
      type: 'circle',
      source: OVERLAY_SOURCE,
      filter: kind(['vertex', 'sketch-vertex']),
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'active'], false], this.coarse ? 11 : 7, this.coarse ? 8 : 5],
        'circle-color': ['case', ['boolean', ['get', 'active'], false], SELECTED_COLOR, '#ffffff'],
        // Nodo compartido con otras entidades (topología): morado y más grueso
        'circle-stroke-color': ['case', ['boolean', ['get', 'shared'], false], '#8e24aa', ['boolean', ['get', 'endpoint'], false], '#c0392b', '#333333'],
        'circle-stroke-width': ['case', ['boolean', ['get', 'shared'], false], 3, 2],
      },
    });
    // Nodos recién creados en los cruces (resalte de medio segundo)
    if (!map.getSource(FLASH_SOURCE)) map.addSource(FLASH_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    add({
      id: 'me-flash',
      type: 'circle',
      source: FLASH_SOURCE,
      paint: { 'circle-radius': this.coarse ? 16 : 12, 'circle-color': '#8e24aa', 'circle-opacity': 0.35, 'circle-stroke-color': '#8e24aa', 'circle-stroke-width': 3 },
    });
    add({
      id: 'me-overlay-snap',
      type: 'circle',
      source: OVERLAY_SOURCE,
      filter: kind('snap'),
      paint: {
        'circle-radius': 8,
        'circle-color': 'transparent',
        'circle-stroke-width': 3,
        'circle-stroke-color': [
          'case',
          ['boolean', ['get', 'zConflict'], false],
          '#e74c3c',
          ['match', ['get', 'snapType'], 'vertex', '#e91e63', 'endpoint', '#e91e63', 'intersection', '#9b59b6', 'midpoint', '#00bcd4', '#2196f3'],
        ],
      },
    });
  }

  ensureLayer(layer: LayerInfo): void {
    const map = this.map;
    const src = sourceId(layer.id);
    if (!map.getSource(src)) {
      map.addSource(src, { type: 'geojson', data: this.collection(layer.id), promoteId: FID });
    }
    const ids = renderLayerIds(layer.id);
    const vis = layer.visible ? 'visible' : 'none';
    const specs = (paint: ReturnType<typeof layerPaint>) => ({
      fill: { id: ids.fill, type: 'fill', source: src, filter: POLY, layout: { visibility: vis }, paint: defined(paint.fill) },
      changes: {
        id: ids.changes,
        type: 'line',
        source: src,
        filter: ['all', LINEISH, ['!=', ['get', STATUS], 'original']],
        layout: { visibility: vis, 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': STATUS_COLOR, 'line-opacity': 0.45, ...paint.changes },
      },
      line: { id: ids.line, type: 'line', source: src, filter: LINEISH, layout: { visibility: vis, 'line-cap': 'round', 'line-join': 'round' }, paint: defined(paint.line) },
      point: { id: ids.point, type: 'circle', source: src, filter: POINT, layout: { visibility: vis }, paint: defined(paint.point) },
    });
    const add = (paint: ReturnType<typeof layerPaint>) => {
      const before = this.firstOverlayLayer();
      const all = specs(paint);
      for (const key of ['fill', 'changes', 'line', 'point'] as const) if (!map.getLayer(ids[key])) map.addLayer(all[key] as Parameters<MlMap['addLayer']>[0], before);
    };
    const errors = this.catchErrors(() => add(layerPaint(layer.style, this.dimFor(layer.id))));
    // Un estilo que MapLibre no admite no crea la capa: se dibuja con el estilo básico (y se avisa)
    if (Object.values(ids).some((id) => !map.getLayer(id))) this.catchErrors(() => add(layerPaint(safeStyle(layer.style), this.dimFor(layer.id))));
    if (errors.length) this.onStyleError?.(layer.id, errors[0]!);
    this.ensureLabels(layer);
  }

  /** Recibe los errores de estilo de una capa (valores que MapLibre no admite). */
  onStyleError: ((layerId: string, message: string) => void) | null = null;

  /** Errores que MapLibre emite (o lanza) mientras se ejecuta `fn`, p. ej. al validar un estilo. */
  private catchErrors(fn: () => void): string[] {
    const errors: string[] = [];
    const onError = (e: { error?: unknown }) => void errors.push(e.error instanceof Error ? e.error.message : String(e.error));
    this.map.on('error', onError);
    try {
      fn();
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      this.map.off('error', onError);
    }
    return errors;
  }

  removeLayer(layerId: string): void {
    for (const id of [...Object.values(renderLayerIds(layerId)), ...Object.values(labelLayerIds(layerId))]) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(sourceId(layerId))) this.map.removeSource(sourceId(layerId));
  }

  /** Capas atenuadas (vista 3D: su versión en el suelo). */
  private dimmed = new Set<string>();

  private dimFor(layerId: string): number {
    return this.dimmed.has(layerId) ? 0.3 : 1;
  }

  /** Atenúa estas capas (y quita la atenuación de las demás). */
  setDimmed(ids: ReadonlySet<string>): void {
    const changed = new Set([...ids, ...this.dimmed].filter((id) => ids.has(id) !== this.dimmed.has(id)));
    if (!changed.size) return;
    this.dimmed = new Set(ids);
    for (const layer of this.store.getLayers()) if (changed.has(layer.id)) this.applyStyle(layer);
  }

  applyStyle(layer: LayerInfo): void {
    const map = this.map;
    const ids = renderLayerIds(layer.id);
    if (!map.getLayer(ids.line)) return this.ensureLayer(layer);
    const vis = layer.visible ? 'visible' : 'none';
    for (const id of Object.values(ids)) map.setLayoutProperty(id, 'visibility', vis);
    const paint = layerPaint(layer.style, this.dimFor(layer.id));
    const errors = this.catchErrors(() => {
      for (const key of Object.keys(paint) as Array<keyof typeof paint>) {
        for (const [prop, value] of Object.entries(paint[key])) map.setPaintProperty(ids[key], prop as Parameters<MlMap['setPaintProperty']>[1], value as never);
      }
    });
    if (errors.length) this.onStyleError?.(layer.id, errors[0]!);
    this.ensureLabels(layer);
  }

  /**
   * Visibilidad por escala: rango de zoom de las capas de MapLibre de la capa (el de la capa) y de sus
   * etiquetas (el más restrictivo de la capa y las etiquetas), para la latitud del centro del mapa.
   */
  private applyScaleRange(layer: LayerInfo): void {
    const lat = this.map.getCenter().lat;
    const st = layer.style;
    const layerRange = zoomRangeFor(st, lat);
    const labelRange = zoomRangeFor(st.label, lat);
    const labels: [number, number] = [Math.max(layerRange[0], labelRange[0]), Math.min(layerRange[1], labelRange[1])];
    if (labels[1] < labels[0]) labels[1] = labels[0];
    const set = (id: string, [min, max]: [number, number]) => {
      const l = this.map.getLayer(id);
      if (!l || ((l.minzoom ?? 0) === min && (l.maxzoom ?? 24) === max)) return;
      this.map.setLayerZoomRange(id, min, max);
    };
    for (const id of Object.values(renderLayerIds(layer.id))) set(id, layerRange);
    for (const id of Object.values(labelLayerIds(layer.id))) set(id, labels);
  }

  /** Recalcula la visibilidad por escala (al mover el mapa cambia la latitud y con ella el zoom de cada escala). */
  applyScaleRanges(): void {
    for (const layer of this.store.getLayers()) if (hasRange(layer.style) || hasRange(layer.style.label)) this.applyScaleRange(layer);
  }

  /** Reordena las capas de MapLibre según el orden del almacén (la primera, abajo). */
  applyOrder(): void {
    const before = this.firstOverlayLayer();
    for (const layer of this.store.getLayers()) {
      for (const id of Object.values(renderLayerIds(layer.id))) {
        if (this.map.getLayer(id)) this.map.moveLayer(id, before);
      }
    }
    this.raiseLabels();
  }

  /** Actualiza solo las entidades cambiadas (diff); si falla, recarga la fuente completa. */
  updateFeatures(layerId: string, featureIds: string[]): void {
    const src = this.map.getSource(sourceId(layerId)) as GeoJSONSource | undefined;
    if (!src) return;
    if (featureIds.length === 0 || featureIds.length > 500) {
      void src.setData(this.collection(layerId));
      return;
    }
    const remove: string[] = [];
    const add: Feature[] = [];
    for (const id of featureIds) {
      const f = this.store.getFeature(layerId, id);
      if (!f || f.status === 'deleted' || !f.geometry) remove.push(id);
      else add.push(toRenderFeature(f));
    }
    src.updateData({ remove, add }).catch(() => void src.setData(this.collection(layerId)));
  }

  reload(layerId: string): void {
    const src = this.map.getSource(sourceId(layerId)) as GeoJSONSource | undefined;
    void src?.setData(this.collection(layerId));
  }

  private issues: FeatureCollection = { type: 'FeatureCollection', features: [] };

  setIssues(features: Feature[]): void {
    this.issues = { type: 'FeatureCollection', features };
    const src = this.map.getSource(ISSUES_SOURCE) as GeoJSONSource | undefined;
    void src?.setData(this.issues);
  }

  private search: FeatureCollection = { type: 'FeatureCollection', features: [] };

  /** Lugar encontrado con el buscador: su geometría y un punto con `kind: 'search-point'`. */
  setSearch(features: Feature[]): void {
    this.search = { type: 'FeatureCollection', features };
    const src = this.map.getSource(SEARCH_SOURCE) as GeoJSONSource | undefined;
    void src?.setData(this.search);
  }

  private gps: FeatureCollection = { type: 'FeatureCollection', features: [] };

  /** Posición del GPS: `kind` `gps-accuracy` (círculo), `gps-track` (tramo hasta el boceto) y `gps-point`. */
  setGps(features: Feature[]): void {
    this.gps = { type: 'FeatureCollection', features };
    const src = this.map.getSource(GPS_SOURCE) as GeoJSONSource | undefined;
    void src?.setData(this.gps);
  }

  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  /** Resalta unos puntos durante medio segundo (p. ej. los nodos creados en los cruces). */
  flashNodes(points: Position[]): void {
    const src = this.map.getSource(FLASH_SOURCE) as GeoJSONSource | undefined;
    if (!src) return;
    void src.setData({ type: 'FeatureCollection', features: points.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: {} })) });
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashTimer = null;
      void (this.map.getSource(FLASH_SOURCE) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [] });
    }, 500);
  }

  setOverlay(features: Feature[]): void {
    const src = this.map.getSource(OVERLAY_SOURCE) as GeoJSONSource | undefined;
    void src?.setData({ type: 'FeatureCollection', features });
  }

  queryLayerIds(layerIds: string[]): string[] {
    return layerIds.flatMap((id) => {
      const r = renderLayerIds(id);
      return [r.point, r.line, r.fill].filter((l) => this.map.getLayer(l));
    });
  }

  private collection(layerId: string): FeatureCollection {
    return {
      type: 'FeatureCollection',
      features: this.store.getFeatures(layerId).filter((f) => f.geometry).map(toRenderFeature),
    };
  }

  private rasterUrls = new Map<string, string>();

  /**
   * Sincroniza las capas WMS: entre el mapa base y las capas vectoriales, en el orden de la lista
   * (la última, encima). Recrea la fuente si cambia su URL (p. ej. al pasar a usar el proxy).
   */
  syncRasters(rasters: RasterLayerInfo[], tileUrl: (r: RasterLayerInfo) => string): void {
    const map = this.map;
    const ids = new Set(rasters.map((r) => r.id));
    for (const [id] of this.rasterUrls) {
      if (ids.has(id)) continue;
      if (map.getLayer(rasterLayerId(id))) map.removeLayer(rasterLayerId(id));
      if (map.getSource(rasterSourceId(id))) map.removeSource(rasterSourceId(id));
      this.rasterUrls.delete(id);
    }
    for (const r of rasters) {
      const url = tileUrl(r);
      const exists = !!map.getSource(rasterSourceId(r.id));
      if (exists && this.rasterUrls.get(r.id) !== url) {
        if (map.getLayer(rasterLayerId(r.id))) map.removeLayer(rasterLayerId(r.id));
        map.removeSource(rasterSourceId(r.id));
      }
      if (!map.getSource(rasterSourceId(r.id))) {
        map.addSource(rasterSourceId(r.id), {
          type: 'raster',
          tiles: [url],
          tileSize: r.kind === 'wmts' ? r.tileSize : 256,
          ...(r.kind === 'wmts' ? { minzoom: r.minzoom, maxzoom: r.maxzoom } : {}),
          ...(r.bbox ? { bounds: r.bbox } : {}),
          ...(r.serviceTitle ? { attribution: r.serviceTitle } : {}),
        });
      }
      this.rasterUrls.set(r.id, url);
      if (!map.getLayer(rasterLayerId(r.id))) map.addLayer({ id: rasterLayerId(r.id), type: 'raster', source: rasterSourceId(r.id) });
      map.setPaintProperty(rasterLayerId(r.id), 'raster-opacity', r.opacity);
      map.setLayoutProperty(rasterLayerId(r.id), 'visibility', r.visible ? 'visible' : 'none');
    }
    // Orden: todas por debajo de la primera capa del editor (vectoriales, marcadores y asas)
    const firstEditor = map.getStyle().layers.find((l) => l.id.startsWith('me-'))?.id;
    for (const r of rasters) map.moveLayer(rasterLayerId(r.id), firstEditor);
  }

  /** Tras cambiar el estilo (mapa base) las fuentes WMS hay que volver a crearlas. */
  forgetRasters(): void {
    this.rasterUrls.clear();
  }

  private firstOverlayLayer(): string | undefined {
    return OVERLAY_LAYERS.find((id) => this.map.getLayer(id));
  }
}
