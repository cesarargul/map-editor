import { hasMessage, t } from '../i18n.js';
import { isCrsKnown, registerCrs, transformGeometry } from '../crs/crs.js';
import type { ProcessContext, ProcessLayer, ProcessOutput } from './core.js';
import type { Family, Predicate } from './geom.js';
import { PREDICATES } from './geom.js';
import * as A from './analysis.js';
import * as G from './geometry.js';
import * as P from './geoprocessing.js';
import { ALL_STATS, type StatId } from './stats.js';

/**
 * Registro de los algoritmos de la caja de procesos, con sus parámetros al estilo de QGIS (mismos
 * nombres de parámetro). Cada interfaz (el diálogo del componente web, o código propio) dibuja el
 * formulario a partir de `params` y llama a `editor.runProcess(id, valores)`.
 *
 * Los textos están en los mensajes del núcleo: `core.alg.<id>` (nombre), `core.alg.<id>.desc`
 * (descripción), `core.param.<NOMBRE>` (etiqueta, que un algoritmo puede cambiar con
 * `core.alg.<id>.<NOMBRE>`), `core.enum.<lista>.<valor>` y `core.group.<grupo>`.
 */

export type ProcessGroup = 'geoprocessing' | 'geometry' | 'analysis' | 'selection' | 'creation' | 'general';
export const PROCESS_GROUPS: readonly ProcessGroup[] = ['geoprocessing', 'geometry', 'analysis', 'selection', 'creation', 'general'];

export type ParamType = 'layer' | 'layers' | 'field' | 'fields' | 'number' | 'integer' | 'boolean' | 'enum' | 'enums' | 'string' | 'extent' | 'crs' | 'terrainconfig' | 'terrainrows';

export interface ParamDef {
  name: string;
  type: ParamType;
  /** Capas: tipos de geometría admitidos (todos si no se indica). */
  geometry?: readonly Family[];
  /** Capas: se puede usar solo lo seleccionado (por defecto, sí). */
  selectable?: boolean;
  /** Capas: tiene que ser editable (procesos que cambian la capa). */
  editable?: boolean;
  optional?: boolean;
  default?: unknown;
  /** Campos: capa de la que salen. */
  parent?: string;
  /** Campos: solo numéricos. */
  numeric?: boolean;
  /** Listas: valores posibles y nombre de la lista para los textos (`core.enum.<enumKey>.<valor>`). */
  options?: readonly string[];
  enumKey?: string;
  min?: number;
  max?: number;
  /** Unidad que se muestra junto al número. */
  unit?: 'm' | 'm2' | 'deg' | '%' | 'km';
  /** Se muestra solo cuando otro parámetro tiene uno de estos valores. */
  showIf?: { param: string; values: readonly unknown[] };
  /** Opción secundaria (se puede mostrar plegada). */
  advanced?: boolean;
}

/** Resultado de un algoritmo, que el editor convierte en capas, selección o informe. */
export type AlgorithmResult =
  | { kind: 'layer'; output: ProcessOutput; crs?: string; hasZ?: boolean }
  | { kind: 'layers'; layers: Array<{ name: string; output: ProcessOutput }> }
  | { kind: 'selection'; layer: string; indices: number[]; method: SelectionMethod }
  | { kind: 'report'; report: A.ProcessReport };

export type SelectionMethod = 'new' | 'add' | 'remove' | 'intersect';

/** Valores ya resueltos: capas como `ProcessLayer`, extensiones como [oeste, sur, este, norte]. */
export type ResolvedParams = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface AlgorithmDef {
  id: string;
  group: ProcessGroup;
  params: readonly ParamDef[];
  /** Qué produce: una capa, varias, una selección, un informe o un cambio en la propia capa. */
  output: 'layer' | 'layers' | 'selection' | 'report' | 'edit';
  /** Palabras para la búsqueda además del nombre (por ejemplo, el nombre en QGIS). */
  keywords?: string;
  run?: (p: ResolvedParams, ctx: ProcessContext) => Promise<AlgorithmResult>;
}

// --- Parámetros comunes ----------------------------------------------------------------------------

const POLY: readonly Family[] = ['polygon'];
const LINE: readonly Family[] = ['line'];
const POINT: readonly Family[] = ['point'];
const LINE_POLY: readonly Family[] = ['line', 'polygon'];

const layer = (name = 'INPUT', geometry?: readonly Family[], extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'layer', ...(geometry ? { geometry } : {}), ...extra });
const num = (name: string, def: number, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'number', default: def, ...extra });
const int = (name: string, def: number, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'integer', default: def, ...extra });
const bool = (name: string, def = false, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'boolean', default: def, ...extra });
const str = (name: string, def = '', extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'string', default: def, ...extra });
const field = (name: string, parent = 'INPUT', extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'field', parent, ...extra });
const fields = (name: string, parent = 'INPUT', extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'fields', parent, optional: true, default: [], ...extra });
const choice = (name: string, options: readonly string[], extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: 'enum', options, default: options[0], ...extra });
const predicates = (): ParamDef => ({ name: 'PREDICATE', type: 'enums', options: PREDICATES, enumKey: 'predicate', default: ['intersects'] });
const selectionMethod = (): ParamDef => choice('METHOD', ['new', 'add', 'remove', 'intersect'], { enumKey: 'selection' });
const prefix = () => str('PREFIX', '', { optional: true, advanced: true });
const seed = (extra: Partial<ParamDef> = {}) => ({ name: 'SEED', type: 'integer', optional: true, advanced: true, ...extra }) as ParamDef;
const extent = (): ParamDef => ({ name: 'EXTENT', type: 'extent', default: 'view' });

const layerOut = (output: ProcessOutput, extra: { crs?: string; hasZ?: boolean } = {}): AlgorithmResult => ({ kind: 'layer', output, ...extra });
const opt = <T>(v: T | null | undefined | ''): T | null => (v === undefined || v === '' ? null : v);
const nums = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Zona UTM (ETRS89 en 28–31; WGS 84 en el resto) para el centro de una extensión. */
export function utmFor(ext: [number, number, number, number]): string {
  const lon = (ext[0] + ext[2]) / 2;
  const lat = (ext[1] + ext[3]) / 2;
  const zone = Math.max(1, Math.min(60, Math.floor((lon + 180) / 6) + 1));
  const north = lat >= 0;
  const code = north && zone >= 28 && zone <= 31 ? `EPSG:258${zone}` : `EPSG:${north ? 326 : 327}${String(zone).padStart(2, '0')}`;
  if (!isCrsKnown(code)) registerCrs(code, `+proj=utm +zone=${zone}${north ? '' : ' +south'} +datum=WGS84 +units=m +no_defs`);
  return code;
}

const selectionOrLayer = (select: boolean, p: ResolvedParams, indices: number[]): AlgorithmResult =>
  select ? { kind: 'selection', layer: 'INPUT', indices, method: (p['METHOD'] as SelectionMethod) ?? 'new' } : layerOut(A.subset(p['INPUT'] as ProcessLayer, indices));

// --- Registro --------------------------------------------------------------------------------------------

const defs: AlgorithmDef[] = [
  // Geoproceso
  {
    id: 'buffer',
    group: 'geoprocessing',
    output: 'layer',
    keywords: 'buffer zona influencia',
    params: [
      layer(),
      num('DISTANCE', 10, { unit: 'm' }),
      field('FIELD', 'INPUT', { numeric: true, optional: true, advanced: true }),
      int('SEGMENTS', 8, { min: 1, max: 64, advanced: true }),
      choice('END_CAP_STYLE', ['round', 'flat', 'square'], { enumKey: 'endcap' }),
      choice('JOIN_STYLE', ['round', 'miter', 'bevel'], { enumKey: 'join' }),
      num('MITER_LIMIT', 2, { min: 1, advanced: true, showIf: { param: 'JOIN_STYLE', values: ['miter'] } }),
      bool('DISSOLVE'),
      bool('SEPARATE_DISJOINT', false, { showIf: { param: 'DISSOLVE', values: [true] } }),
    ],
    run: async (p, ctx) =>
      layerOut(
        await P.bufferLayer(
          p['INPUT'],
          { distance: p['DISTANCE'] ?? 0, distanceField: opt(p['FIELD']), segments: p['SEGMENTS'], endCap: p['END_CAP_STYLE'], join: p['JOIN_STYLE'], miterLimit: p['MITER_LIMIT'], dissolve: !!p['DISSOLVE'], separate: !!p['SEPARATE_DISJOINT'] },
          ctx,
        ),
      ),
  },
  { id: 'clip', group: 'geoprocessing', output: 'layer', keywords: 'clip cortar', params: [layer(), layer('OVERLAY', POLY)], run: async (p, ctx) => layerOut(await P.maskLayer(p['INPUT'], p['OVERLAY'], true, ctx)) },
  { id: 'difference', group: 'geoprocessing', output: 'layer', keywords: 'difference', params: [layer(), layer('OVERLAY')], run: async (p, ctx) => layerOut(await P.differenceLayer(p['INPUT'], p['OVERLAY'], ctx)) },
  {
    id: 'intersection',
    group: 'geoprocessing',
    output: 'layer',
    keywords: 'intersection',
    params: [layer(), layer('OVERLAY'), fields('INPUT_FIELDS', 'INPUT', { advanced: true }), fields('OVERLAY_FIELDS', 'OVERLAY', { advanced: true }), prefix()],
    run: async (p, ctx) => layerOut(await P.intersectLayers(p['INPUT'], p['OVERLAY'], { inputFields: p['INPUT_FIELDS'], overlayFields: p['OVERLAY_FIELDS'], prefix: p['PREFIX'] }, ctx)),
  },
  { id: 'union', group: 'geoprocessing', output: 'layer', keywords: 'union', params: [layer('INPUT', POLY), layer('OVERLAY', POLY, { optional: true }), prefix()], run: async (p, ctx) => layerOut(await P.unionLayers(p['INPUT'], opt(p['OVERLAY']), { prefix: p['PREFIX'] }, ctx)) },
  { id: 'symdifference', group: 'geoprocessing', output: 'layer', keywords: 'symmetrical difference', params: [layer(), layer('OVERLAY'), prefix()], run: async (p, ctx) => layerOut(await P.symDifferenceLayers(p['INPUT'], p['OVERLAY'], { prefix: p['PREFIX'] }, ctx)) },
  {
    id: 'dissolve',
    group: 'geoprocessing',
    output: 'layer',
    keywords: 'dissolve fundir',
    params: [layer(), fields('FIELD'), bool('SEPARATE_DISJOINT'), bool('COUNT', false, { advanced: true })],
    run: async (p, ctx) => layerOut(await P.dissolveLayer(p['INPUT'], { fields: p['FIELD'], separate: !!p['SEPARATE_DISJOINT'], countField: p['COUNT'] ? 'count' : null }, ctx)),
  },
  { id: 'convexhull', group: 'geoprocessing', output: 'layer', keywords: 'convex hull', params: [layer(), bool('ALL')], run: async (p, ctx) => layerOut(await P.convexHullLayer(p['INPUT'], { all: !!p['ALL'] }, ctx)) },
  { id: 'eliminate', group: 'geoprocessing', output: 'edit', keywords: 'eliminate selected polygons', params: [layer('INPUT', POLY, { selectable: false, editable: true }), choice('MODE', ['boundary', 'largest', 'smallest'], { enumKey: 'eliminate' })] },

  // Geometría
  {
    // «Subir a cota»: lo ejecuta el editor (`elevation/run.ts`)
    id: 'setzfromsurface',
    group: 'geometry',
    output: 'edit',
    keywords: 'drape set z from surface raster dem mdt tin triangulación terreno cota elevación altura 3d',
    params: [
      choice('TARGET', ['selection', 'layers'], { enumKey: 'drapetarget' }),
      { name: 'INPUT', type: 'layers', showIf: { param: 'TARGET', values: ['layers'] } },
      choice('SURFACE', ['config', 'rows', 'dem', 'ign5', 'ign25', 'global'], { enumKey: 'surface' }),
      { name: 'CONFIG', type: 'terrainconfig', showIf: { param: 'SURFACE', values: ['config'] } },
      { name: 'ROWS', type: 'terrainrows', showIf: { param: 'SURFACE', values: ['rows'] } },
      num('MAX_EDGE', 0, { min: 0, unit: 'm', showIf: { param: 'SURFACE', values: ['rows'] } }),
      choice('FALLBACK', ['none', 'dem', 'ign5', 'ign25', 'global'], { enumKey: 'surface', showIf: { param: 'SURFACE', values: ['rows'] } }),
      num('OFFSET', 0, { unit: 'm' }),
      bool('ONLY_MISSING'),
      choice('OUTPUT', ['edit', 'copy'], { enumKey: 'drapeoutput' }),
      bool('FOLLOW_TERRAIN', false, { advanced: true }),
      bool('TRIANGLES', false, { showIf: { param: 'SURFACE', values: ['config', 'rows'] }, advanced: true }),
    ],
  },
  { id: 'centroids', group: 'geometry', output: 'layer', params: [layer(), bool('ALL_PARTS')], run: async (p, ctx) => layerOut(await G.centroids(p['INPUT'], { allParts: !!p['ALL_PARTS'] }, ctx)) },
  { id: 'pointonsurface', group: 'geometry', output: 'layer', params: [layer(), bool('ALL_PARTS')], run: async (p, ctx) => layerOut(await G.pointOnSurface(p['INPUT'], { allParts: !!p['ALL_PARTS'] }, ctx)) },
  { id: 'extractvertices', group: 'geometry', output: 'layer', params: [layer()], run: async (p, ctx) => layerOut(await G.extractVertices(p['INPUT'], {}, ctx)) },
  { id: 'extractspecificvertices', group: 'geometry', output: 'layer', params: [layer(), str('VERTICES', '0')], run: async (p, ctx) => layerOut(await G.extractSpecificVertices(p['INPUT'], { vertices: p['VERTICES'] ?? '0' }, ctx)) },
  { id: 'explodelines', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY)], run: async (p, ctx) => layerOut(await G.explodeLines(p['INPUT'], {}, ctx)) },
  { id: 'multiparttosingleparts', group: 'geometry', output: 'layer', params: [layer()], run: async (p, ctx) => layerOut(await G.multipartToSingleparts(p['INPUT'], {}, ctx)) },
  { id: 'collect', group: 'geometry', output: 'layer', params: [layer(), fields('FIELD')], run: async (p, ctx) => layerOut(await G.collectGeometries(p['INPUT'], { fields: p['FIELD'] }, ctx)) },
  { id: 'polygonstolines', group: 'geometry', output: 'layer', params: [layer('INPUT', POLY)], run: async (p, ctx) => layerOut(await G.polygonsToLines(p['INPUT'], {}, ctx)) },
  { id: 'linestopolygons', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE)], run: async (p, ctx) => layerOut(await G.linesToPolygons(p['INPUT'], {}, ctx)) },
  { id: 'reverselinedirection', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE)], run: async (p, ctx) => layerOut(await G.reverseLines(p['INPUT'], {}, ctx)) },
  { id: 'mergelines', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE)], run: async (p, ctx) => layerOut(await G.mergeLinesLayer(p['INPUT'], {}, ctx)) },
  {
    id: 'simplifygeometries',
    group: 'geometry',
    output: 'layer',
    keywords: 'simplify douglas peucker',
    params: [layer('INPUT', LINE_POLY), choice('METHOD', ['distance', 'grid', 'area'], { enumKey: 'simplify' }), num('TOLERANCE', 1, { min: 0, unit: 'm' })],
    run: async (p, ctx) => layerOut(await G.simplify(p['INPUT'], { method: p['METHOD'], tolerance: p['TOLERANCE'] ?? 1 }, ctx)),
  },
  {
    id: 'smoothgeometry',
    group: 'geometry',
    output: 'layer',
    keywords: 'smooth chaikin',
    params: [layer('INPUT', LINE_POLY), int('ITERATIONS', 1, { min: 1, max: 10 }), num('OFFSET', 0.25, { min: 0, max: 0.5 }), num('MAX_ANGLE', 180, { min: 0, max: 180, unit: 'deg' })],
    run: async (p, ctx) => layerOut(await G.smooth(p['INPUT'], { iterations: p['ITERATIONS'], offset: p['OFFSET'], maxAngle: p['MAX_ANGLE'] }, ctx)),
  },
  { id: 'densifygeometries', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY), int('VERTICES', 1, { min: 1, max: 1000 })], run: async (p, ctx) => layerOut(await G.densify(p['INPUT'], { count: p['VERTICES'] ?? 1 }, ctx)) },
  { id: 'densifygeometriesgivenaninterval', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY), num('INTERVAL', 10, { min: 0, unit: 'm' })], run: async (p, ctx) => layerOut(await G.densify(p['INPUT'], { interval: p['INTERVAL'] ?? 10 }, ctx)) },
  { id: 'removeduplicatevertices', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY), num('TOLERANCE', 0.001, { min: 0, unit: 'm' }), bool('USE_Z_VALUE')], run: async (p, ctx) => layerOut(await G.removeDuplicateVertices(p['INPUT'], { tolerance: p['TOLERANCE'], useZ: !!p['USE_Z_VALUE'] }, ctx)) },
  { id: 'deleteholes', group: 'geometry', output: 'layer', params: [layer('INPUT', POLY), num('MIN_AREA', 0, { min: 0, unit: 'm2' })], run: async (p, ctx) => layerOut(await G.deleteHoles(p['INPUT'], { minArea: p['MIN_AREA'] ?? 0 }, ctx)) },
  { id: 'boundingboxes', group: 'geometry', output: 'layer', keywords: 'envelope', params: [layer()], run: async (p, ctx) => layerOut(await G.boundingPerFeature(p['INPUT'], { type: 'envelope' }, ctx)) },
  { id: 'orientedminimumboundingbox', group: 'geometry', output: 'layer', params: [layer()], run: async (p, ctx) => layerOut(await G.boundingPerFeature(p['INPUT'], { type: 'orientedrect' }, ctx)) },
  { id: 'minimumenclosingcircle', group: 'geometry', output: 'layer', params: [layer(), int('SEGMENTS', 72, { min: 8, max: 360 })], run: async (p, ctx) => layerOut(await G.boundingPerFeature(p['INPUT'], { type: 'circle', segments: p['SEGMENTS'] }, ctx)) },
  {
    id: 'minimumboundinggeometry',
    group: 'geometry',
    output: 'layer',
    params: [layer(), field('FIELD', 'INPUT', { optional: true }), choice('TYPE', ['envelope', 'orientedrect', 'circle', 'convexhull'], { enumKey: 'bounding' })],
    run: async (p, ctx) => layerOut(await G.minimumBoundingGeometry(p['INPUT'], { field: opt(p['FIELD']), type: p['TYPE'] }, ctx)),
  },
  { id: 'fixgeometries', group: 'geometry', output: 'layer', keywords: 'make valid', params: [layer()], run: async (p, ctx) => layerOut(await G.fixGeometries(p['INPUT'], {}, ctx)) },
  { id: 'exportaddgeometrycolumns', group: 'geometry', output: 'layer', keywords: 'area length perimeter', params: [layer(), choice('CALC_METHOD', ['layer', 'ellipsoid'], { enumKey: 'calc' })], run: async (p, ctx) => layerOut(await G.addGeometryAttributes(p['INPUT'], { method: p['CALC_METHOD'] }, ctx)) },
  { id: 'voronoipolygons', group: 'geometry', output: 'layer', keywords: 'thiessen', params: [layer('INPUT', POINT), num('BUFFER', 0, { min: 0, max: 100, unit: '%' })], run: async (p, ctx) => layerOut(await G.voronoi(p['INPUT'], { buffer: p['BUFFER'] ?? 0 }, ctx)) },
  { id: 'delaunaytriangulation', group: 'geometry', output: 'layer', keywords: 'tin triangles', params: [layer('INPUT', POINT)], run: async (p, ctx) => layerOut(await G.delaunay(p['INPUT'], {}, ctx)) },
  {
    id: 'concavehull',
    group: 'geometry',
    output: 'layer',
    params: [layer('INPUT', POINT), num('ALPHA', 0.3, { min: 0, max: 1 }), bool('HOLES', true), bool('NO_MULTIGEOMETRY')],
    run: async (p, ctx) => layerOut(await G.concaveHull(p['INPUT'], { alpha: p['ALPHA'], holes: !!p['HOLES'], noMulti: !!p['NO_MULTIGEOMETRY'] }, ctx)),
  },
  {
    id: 'pointsalonglines',
    group: 'geometry',
    output: 'layer',
    params: [layer('INPUT', LINE_POLY), num('DISTANCE', 10, { min: 0, unit: 'm' }), num('START_OFFSET', 0, { min: 0, unit: 'm', advanced: true }), num('END_OFFSET', 0, { min: 0, unit: 'm', advanced: true })],
    run: async (p, ctx) => layerOut(await G.pointsAlongLines(p['INPUT'], { distance: p['DISTANCE'], startOffset: p['START_OFFSET'], endOffset: p['END_OFFSET'] }, ctx)),
  },
  { id: 'splitlinesbylength', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE), num('LENGTH', 10, { min: 0, unit: 'm' })], run: async (p, ctx) => layerOut(await G.splitLinesByLength(p['INPUT'], { length: p['LENGTH'] }, ctx)) },
  {
    id: 'linesubstring',
    group: 'geometry',
    output: 'layer',
    params: [layer('INPUT', LINE), num('START_DISTANCE', 0, { min: 0, unit: 'm' }), num('END_DISTANCE', 10, { min: 0, unit: 'm' })],
    run: async (p, ctx) => layerOut(await G.lineSubstring(p['INPUT'], { start: p['START_DISTANCE'] ?? 0, end: p['END_DISTANCE'] ?? 0 }, ctx)),
  },
  { id: 'offsetline', group: 'geometry', output: 'layer', keywords: 'parallel', params: [layer('INPUT', LINE), num('DISTANCE', 10, { unit: 'm' })], run: async (p, ctx) => layerOut(await G.offsetLines(p['INPUT'], { distance: p['DISTANCE'] ?? 0 }, ctx)) },
  {
    id: 'translategeometry',
    group: 'geometry',
    output: 'layer',
    keywords: 'move',
    params: [layer(), num('DELTA_X', 0, { unit: 'm' }), num('DELTA_Y', 0, { unit: 'm' }), num('DELTA_Z', 0, { unit: 'm', advanced: true })],
    run: async (p, ctx) => layerOut(await G.translate(p['INPUT'], { dx: p['DELTA_X'], dy: p['DELTA_Y'], dz: p['DELTA_Z'] }, ctx)),
  },
  { id: 'rotatefeatures', group: 'geometry', output: 'layer', params: [layer(), num('ANGLE', 0, { unit: 'deg' }), choice('ANCHOR', ['feature', 'layer'], { enumKey: 'anchor' })], run: async (p, ctx) => layerOut(await G.rotate(p['INPUT'], { angle: p['ANGLE'] ?? 0, anchor: p['ANCHOR'] }, ctx)) },
  { id: 'setzvalue', group: 'geometry', output: 'layer', keywords: 'altitude height', params: [layer(), num('Z_VALUE', 0, { unit: 'm' }), field('FIELD', 'INPUT', { numeric: true, optional: true })], run: async (p, ctx) => layerOut(await G.setZ(p['INPUT'], { z: p['Z_VALUE'] ?? 0, field: opt(p['FIELD']) }, ctx), { hasZ: true }) },
  { id: 'dropmzvalues', group: 'geometry', output: 'layer', params: [layer()], run: async (p, ctx) => layerOut(await G.dropZ(p['INPUT'], {}, ctx), { hasZ: false }) },
  { id: 'polygonfromlayerextent', group: 'geometry', output: 'layer', params: [layer()], run: async (p, ctx) => layerOut(await G.extentPolygon(p['INPUT'], {}, ctx)) },
  { id: 'polygonize', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY), bool('KEEP_FIELDS')], run: async (p, ctx) => layerOut(await G.polygonize(p['INPUT'], { keepFields: !!p['KEEP_FIELDS'] }, ctx)) },
  { id: 'splitwithlines', group: 'geometry', output: 'layer', params: [layer('INPUT', LINE_POLY), layer('LINES', LINE_POLY)], run: async (p, ctx) => layerOut(await G.splitWithLines(p['INPUT'], p['LINES'], {}, ctx)) },

  // Análisis
  {
    id: 'joinattributesbylocation',
    group: 'analysis',
    output: 'layer',
    keywords: 'spatial join',
    params: [layer(), layer('JOIN'), predicates(), fields('JOIN_FIELDS', 'JOIN'), choice('METHOD', ['many', 'first', 'largest'], { enumKey: 'joinmethod' }), bool('DISCARD_NONMATCHING'), prefix()],
    run: async (p, ctx) => layerOut(await A.joinByLocation(p['INPUT'], p['JOIN'], { predicates: p['PREDICATE'], fields: p['JOIN_FIELDS'], method: p['METHOD'], discard: !!p['DISCARD_NONMATCHING'], prefix: p['PREFIX'] }, ctx)),
  },
  {
    id: 'joinbylocationsummary',
    group: 'analysis',
    output: 'layer',
    keywords: 'spatial join statistics',
    params: [layer(), layer('JOIN'), predicates(), fields('JOIN_FIELDS', 'JOIN'), { name: 'SUMMARIES', type: 'enums', options: ALL_STATS, enumKey: 'stat', optional: true, default: ['count', 'sum', 'mean'] }, bool('DISCARD_NONMATCHING')],
    run: async (p, ctx) => layerOut(await A.joinByLocationSummary(p['INPUT'], p['JOIN'], { predicates: p['PREDICATE'], fields: p['JOIN_FIELDS'], summaries: p['SUMMARIES'] as StatId[], discard: !!p['DISCARD_NONMATCHING'] }, ctx)),
  },
  {
    id: 'joinbynearest',
    group: 'analysis',
    output: 'layer',
    keywords: 'nearest neighbour',
    params: [layer(), layer('INPUT_2'), fields('FIELDS_TO_COPY', 'INPUT_2'), bool('DISCARD_NONMATCHING'), prefix(), int('NEIGHBORS', 1, { min: 1, max: 100 }), { name: 'MAX_DISTANCE', type: 'number', optional: true, min: 0, unit: 'm' }],
    run: async (p, ctx) =>
      layerOut(await A.joinByNearest(p['INPUT'], p['INPUT_2'], { fields: p['FIELDS_TO_COPY'], discard: !!p['DISCARD_NONMATCHING'], prefix: p['PREFIX'], neighbors: p['NEIGHBORS'], maxDistance: nums(p['MAX_DISTANCE']), sameLayer: !!p['INPUT_2']?.id && p['INPUT_2'].id === p['INPUT']?.id }, ctx)),
  },
  {
    id: 'joinattributestable',
    group: 'analysis',
    output: 'layer',
    keywords: 'join field table',
    params: [layer(), field('FIELD'), layer('INPUT_2'), field('FIELD_2', 'INPUT_2'), fields('FIELDS_TO_COPY', 'INPUT_2'), choice('METHOD', ['many', 'first'], { enumKey: 'joinmethod' }), bool('DISCARD_NONMATCHING'), prefix()],
    run: async (p, ctx) => layerOut(await A.joinByField(p['INPUT'], p['INPUT_2'], { field: p['FIELD'], field2: p['FIELD_2'], fields: p['FIELDS_TO_COPY'], method: p['METHOD'], discard: !!p['DISCARD_NONMATCHING'], prefix: p['PREFIX'] }, ctx)),
  },
  {
    id: 'countpointsinpolygon',
    group: 'analysis',
    output: 'layer',
    params: [layer('POLYGONS', POLY), layer('POINTS', POINT), field('WEIGHT', 'POINTS', { numeric: true, optional: true }), field('CLASSFIELD', 'POINTS', { optional: true }), str('FIELD', 'NUMPOINTS')],
    run: async (p, ctx) => layerOut(await A.countPointsInPolygon(p['POLYGONS'], p['POINTS'], { weight: opt(p['WEIGHT']), classField: opt(p['CLASSFIELD']), fieldName: p['FIELD'] }, ctx)),
  },
  {
    id: 'sumlinelengths',
    group: 'analysis',
    output: 'layer',
    params: [layer('POLYGONS', POLY), layer('LINES', LINE), str('LEN_FIELD', 'LENGTH'), str('COUNT_FIELD', 'COUNT')],
    run: async (p, ctx) => layerOut(await A.sumLineLengths(p['POLYGONS'], p['LINES'], { lengthField: p['LEN_FIELD'], countField: p['COUNT_FIELD'] }, ctx)),
  },
  {
    id: 'distancetonearesthub',
    group: 'analysis',
    output: 'layer',
    params: [layer(), layer('HUBS'), field('FIELD', 'HUBS', { optional: true }), choice('OUTPUT_TYPE', ['points', 'lines'], { enumKey: 'hubtype' }), choice('UNIT', ['m', 'km'], { enumKey: 'unit' })],
    run: async (p, ctx) => layerOut(await A.distanceToNearestHub(p['INPUT'], p['HUBS'], { hubField: opt(p['FIELD']), output: p['OUTPUT_TYPE'], unit: p['UNIT'] }, ctx)),
  },
  {
    id: 'shortestline',
    group: 'analysis',
    output: 'layer',
    params: [layer('SOURCE'), layer('DESTINATION'), choice('METHOD', ['distance', 'centroid'], { enumKey: 'shortest' }), int('NEIGHBORS', 1, { min: 1, max: 100 }), { name: 'DISTANCE', type: 'number', optional: true, min: 0, unit: 'm' }],
    run: async (p, ctx) => layerOut(await A.shortestLine(p['SOURCE'], p['DESTINATION'], { method: p['METHOD'], neighbors: p['NEIGHBORS'], maxDistance: nums(p['DISTANCE']) }, ctx)),
  },
  {
    id: 'lineintersections',
    group: 'analysis',
    output: 'layer',
    params: [layer('INPUT', LINE_POLY), layer('INTERSECT', LINE_POLY), fields('INPUT_FIELDS', 'INPUT', { advanced: true }), fields('INTERSECT_FIELDS', 'INTERSECT', { advanced: true }), prefix()],
    run: async (p, ctx) => layerOut(await A.lineIntersections(p['INPUT'], p['INTERSECT'], { inputFields: p['INPUT_FIELDS'], otherFields: p['INTERSECT_FIELDS'], prefix: p['PREFIX'] }, ctx)),
  },
  { id: 'meancoordinates', group: 'analysis', output: 'layer', params: [layer(), field('WEIGHT', 'INPUT', { numeric: true, optional: true }), field('UID', 'INPUT', { optional: true })], run: async (p, ctx) => layerOut(await A.meanCoordinates(p['INPUT'], { weight: opt(p['WEIGHT']), uid: opt(p['UID']) }, ctx)) },
  { id: 'hublines', group: 'analysis', output: 'layer', keywords: 'spider', params: [layer('HUBS'), field('HUB_FIELD', 'HUBS'), layer('SPOKES'), field('SPOKE_FIELD', 'SPOKES')], run: async (p, ctx) => layerOut(await A.hubLines(p['HUBS'], p['SPOKES'], { hubField: p['HUB_FIELD'], spokeField: p['SPOKE_FIELD'] }, ctx)) },
  { id: 'nearestneighbouranalysis', group: 'analysis', output: 'report', params: [layer('INPUT', POINT)], run: async (p, ctx) => ({ kind: 'report', report: await A.nearestNeighbourAnalysis(p['INPUT'], {}, ctx) }) },
  { id: 'basicstatisticsforfields', group: 'analysis', output: 'report', keywords: 'statistics', params: [layer(), field('FIELD')], run: async (p, ctx) => ({ kind: 'report', report: await A.basicStatistics(p['INPUT'], { field: p['FIELD'] }, ctx) }) },
  {
    id: 'statisticsbycategories',
    group: 'analysis',
    output: 'report',
    params: [layer(), field('VALUES_FIELD_NAME', 'INPUT', { optional: true }), fields('CATEGORIES_FIELD_NAME', 'INPUT', { optional: false })],
    run: async (p, ctx) => ({ kind: 'report', report: await A.statisticsByCategories(p['INPUT'], { valuesField: opt(p['VALUES_FIELD_NAME']), categories: p['CATEGORIES_FIELD_NAME'] }, ctx) }),
  },
  { id: 'listuniquevalues', group: 'analysis', output: 'report', params: [layer(), fields('FIELDS', 'INPUT', { optional: false })], run: async (p, ctx) => ({ kind: 'report', report: await A.listUniqueValues(p['INPUT'], { fields: p['FIELDS'] }, ctx) }) },
  {
    id: 'kmeansclustering',
    group: 'analysis',
    output: 'layer',
    params: [layer(), int('CLUSTERS', 5, { min: 1, max: 1000 }), str('FIELD', 'CLUSTER_ID', { advanced: true }), str('SIZE_FIELD', 'CLUSTER_SIZE', { advanced: true })],
    run: async (p, ctx) => layerOut(await A.kmeans(p['INPUT'], { clusters: p['CLUSTERS'] ?? 5, fieldName: p['FIELD'], sizeFieldName: p['SIZE_FIELD'] }, ctx)),
  },
  {
    id: 'dbscanclustering',
    group: 'analysis',
    output: 'layer',
    params: [layer('INPUT', POINT), int('MIN_SIZE', 5, { min: 1 }), num('EPS', 100, { min: 0, unit: 'm' }), bool('DBSCAN*', false, { advanced: true }), str('FIELD', 'CLUSTER_ID', { advanced: true }), str('SIZE_FIELD', 'CLUSTER_SIZE', { advanced: true })],
    run: async (p, ctx) => layerOut(await A.dbscan(p['INPUT'], { minSize: p['MIN_SIZE'] ?? 5, eps: p['EPS'] ?? 100, borderAsNoise: !!p['DBSCAN*'], fieldName: p['FIELD'], sizeFieldName: p['SIZE_FIELD'] }, ctx)),
  },

  // Selección y extracción
  { id: 'selectbylocation', group: 'selection', output: 'selection', params: [layer('INPUT', undefined, { selectable: false }), predicates(), layer('INTERSECT'), selectionMethod()], run: async (p, ctx) => selectionOrLayer(true, p, await A.byLocation(p['INPUT'], p['INTERSECT'], { predicates: p['PREDICATE'] as Predicate[] }, ctx)) },
  { id: 'extractbylocation', group: 'selection', output: 'layer', params: [layer(), predicates(), layer('INTERSECT')], run: async (p, ctx) => selectionOrLayer(false, p, await A.byLocation(p['INPUT'], p['INTERSECT'], { predicates: p['PREDICATE'] as Predicate[] }, ctx)) },
  { id: 'selectwithindistance', group: 'selection', output: 'selection', params: [layer('INPUT', undefined, { selectable: false }), layer('REFERENCE'), num('DISTANCE', 100, { min: 0, unit: 'm' }), selectionMethod()], run: async (p, ctx) => selectionOrLayer(true, p, await A.withinDistance(p['INPUT'], p['REFERENCE'], { distance: p['DISTANCE'] ?? 0 }, ctx)) },
  { id: 'extractwithindistance', group: 'selection', output: 'layer', params: [layer(), layer('REFERENCE'), num('DISTANCE', 100, { min: 0, unit: 'm' })], run: async (p, ctx) => selectionOrLayer(false, p, await A.withinDistance(p['INPUT'], p['REFERENCE'], { distance: p['DISTANCE'] ?? 0 }, ctx)) },
  ...(['select', 'extract'] as const).map(
    (kind): AlgorithmDef => ({
      id: kind === 'select' ? 'selectbyattribute' : 'extractbyattribute',
      group: 'selection',
      output: kind === 'select' ? 'selection' : 'layer',
      params: [
        layer('INPUT', undefined, kind === 'select' ? { selectable: false } : {}),
        field('FIELD'),
        choice('OPERATOR', ['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'begins', 'contains', 'notcontains', 'null', 'notnull'], { enumKey: 'operator' }),
        str('VALUE', '', { optional: true, showIf: { param: 'OPERATOR', values: ['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'begins', 'contains', 'notcontains'] } }),
        ...(kind === 'select' ? [selectionMethod()] : []),
      ],
      run: async (p) => selectionOrLayer(kind === 'select', p, A.byAttribute(p['INPUT'], { field: p['FIELD'], operator: p['OPERATOR'], value: String(p['VALUE'] ?? '') })),
    }),
  ),
  ...(['select', 'extract'] as const).map(
    (kind): AlgorithmDef => ({
      id: kind === 'select' ? 'randomselection' : 'randomextract',
      group: 'selection',
      output: kind === 'select' ? 'selection' : 'layer',
      params: [layer('INPUT', undefined, kind === 'select' ? { selectable: false } : {}), choice('METHOD', ['count', 'percent'], { enumKey: 'random' }), num('NUMBER', 10, { min: 0 }), seed()],
      run: async (p) => ({ ...selectionOrLayer(kind === 'select', p, A.randomPick(p['INPUT'], { method: p['METHOD'], number: p['NUMBER'] ?? 0, ...(nums(p['SEED']) !== null ? { seed: p['SEED'] } : {}) })), ...(kind === 'select' ? { method: 'new' as const } : {}) }) as AlgorithmResult,
    }),
  ),

  // Creación
  {
    id: 'creategrid',
    group: 'creation',
    output: 'layer',
    keywords: 'grid hexagon fishnet',
    params: [choice('TYPE', ['rectangle', 'point', 'line', 'diamond', 'hexagon'], { enumKey: 'grid' }), extent(), num('HSPACING', 100, { min: 0 }), num('VSPACING', 100, { min: 0 }), num('HOVERLAY', 0, { min: 0, advanced: true }), num('VOVERLAY', 0, { min: 0, advanced: true }), { name: 'CRS', type: 'crs', default: 'auto' }],
    run: async (p, ctx) => {
      const crs = !p['CRS'] || p['CRS'] === 'auto' ? utmFor(p['EXTENT']) : p['CRS'];
      return layerOut(await A.createGrid({ type: p['TYPE'], extent: p['EXTENT'], crs, hSpacing: p['HSPACING'], vSpacing: p['VSPACING'], hOverlay: p['HOVERLAY'] ?? 0, vOverlay: p['VOVERLAY'] ?? 0 }, ctx), { crs });
    },
  },
  { id: 'randompointsinextent', group: 'creation', output: 'layer', params: [extent(), int('POINTS_NUMBER', 100, { min: 1, max: 100000 }), num('MIN_DISTANCE', 0, { min: 0, unit: 'm' }), seed()], run: async (p, ctx) => layerOut(await A.randomPointsInExtent({ extent: p['EXTENT'], count: p['POINTS_NUMBER'] ?? 100, minDistance: p['MIN_DISTANCE'] ?? 0, ...(nums(p['SEED']) !== null ? { seed: p['SEED'] } : {}) }, ctx)) },
  {
    id: 'randompointsinpolygons',
    group: 'creation',
    output: 'layer',
    params: [layer('INPUT', POLY), int('POINTS_NUMBER', 10, { min: 1, max: 100000 }), field('COUNT_FIELD', 'INPUT', { numeric: true, optional: true, advanced: true }), num('MIN_DISTANCE', 0, { min: 0, unit: 'm' }), seed()],
    run: async (p, ctx) => layerOut(await A.randomPointsInPolygons(p['INPUT'], { count: p['POINTS_NUMBER'] ?? 10, countField: opt(p['COUNT_FIELD']), minDistance: p['MIN_DISTANCE'] ?? 0, ...(nums(p['SEED']) !== null ? { seed: p['SEED'] } : {}) }, ctx)),
  },
  { id: 'randompointsonlines', group: 'creation', output: 'layer', params: [layer('INPUT', LINE_POLY), int('POINTS_NUMBER', 10, { min: 1, max: 100000 }), num('MIN_DISTANCE', 0, { min: 0, unit: 'm' }), seed()], run: async (p, ctx) => layerOut(await A.randomPointsOnLines(p['INPUT'], { count: p['POINTS_NUMBER'] ?? 10, minDistance: p['MIN_DISTANCE'] ?? 0, ...(nums(p['SEED']) !== null ? { seed: p['SEED'] } : {}) }, ctx)) },
  {
    id: 'regularpoints',
    group: 'creation',
    output: 'layer',
    params: [extent(), num('SPACING', 100, { min: 0, unit: 'm' }), num('INSET', 0, { min: 0, unit: 'm' }), bool('RANDOMIZE'), seed({ showIf: { param: 'RANDOMIZE', values: [true] } })],
    run: async (p, ctx) => layerOut(await A.regularPoints({ extent: p['EXTENT'], spacing: p['SPACING'], inset: p['INSET'] ?? 0, randomize: !!p['RANDOMIZE'], ...(nums(p['SEED']) !== null ? { seed: p['SEED'] } : {}) }, ctx)),
  },
  { id: 'pointstopath', group: 'creation', output: 'layer', params: [layer('INPUT', POINT), field('ORDER_FIELD', 'INPUT', { optional: true }), field('GROUP_FIELD', 'INPUT', { optional: true }), bool('CLOSE_PATH')], run: async (p, ctx) => layerOut(await A.pointsToPath(p['INPUT'], { orderField: opt(p['ORDER_FIELD']), groupField: opt(p['GROUP_FIELD']), close: !!p['CLOSE_PATH'] }, ctx)) },

  // Gestión de capas
  { id: 'mergevectorlayers', group: 'general', output: 'layer', params: [{ name: 'LAYERS', type: 'layers' }], run: async (p) => layerOut(A.mergeLayers(p['LAYERS'])) },
  {
    id: 'splitvectorlayer',
    group: 'general',
    output: 'layers',
    params: [layer(), field('FIELD')],
    run: async (p) => ({ kind: 'layers', layers: A.splitLayer(p['INPUT'], { field: p['FIELD'] }).map((g) => ({ name: g.value === null ? 'NULL' : String(g.value), output: g.output })) }),
  },
  {
    id: 'reprojectlayer',
    group: 'general',
    output: 'layer',
    params: [layer(), { name: 'TARGET_CRS', type: 'crs', default: 'EPSG:25830' }],
    // Las geometrías se guardan siempre en lon/lat; cambia el CRS de la capa (el de exportación y las coordenadas que se muestran)
    run: async (p) => {
      const input = p['INPUT'] as ProcessLayer;
      transformGeometry({ type: 'Point', coordinates: [0, 0] }, 'EPSG:4326', p['TARGET_CRS']);
      return layerOut({ fields: input.fields.map((f) => ({ ...f })), features: input.features.map((f) => ({ geometry: f.geometry, properties: { ...f.properties } })) }, { crs: p['TARGET_CRS'] });
    },
  },
  { id: 'deleteduplicategeometries', group: 'general', output: 'layer', params: [layer()], run: async (p) => layerOut(A.deleteDuplicateGeometries(p['INPUT'])) },
  {
    id: 'addautoincrementalfield',
    group: 'general',
    output: 'layer',
    params: [layer(), str('FIELD_NAME', 'AUTO'), int('START', 0), fields('GROUP_FIELDS'), field('SORT_FIELD', 'INPUT', { optional: true }), bool('SORT_ASCENDING', true, { advanced: true }), bool('SORT_NULLS_FIRST', false, { advanced: true })],
    run: async (p) => layerOut(A.addAutoincrementField(p['INPUT'], { name: p['FIELD_NAME'], start: p['START'] ?? 0, groupFields: p['GROUP_FIELDS'], sortField: opt(p['SORT_FIELD']), ascending: p['SORT_ASCENDING'] !== false, nullsFirst: !!p['SORT_NULLS_FIRST'] })),
  },
  { id: 'deletecolumn', group: 'general', output: 'layer', keywords: 'drop fields', params: [layer(), fields('COLUMN', 'INPUT', { optional: false })], run: async (p) => layerOut(A.pickColumns(p['INPUT'], { fields: p['COLUMN'], keep: false })) },
  { id: 'retainfields', group: 'general', output: 'layer', params: [layer(), fields('FIELDS', 'INPUT', { optional: false })], run: async (p) => layerOut(A.pickColumns(p['INPUT'], { fields: p['FIELDS'], keep: true })) },
  { id: 'orderbyfield', group: 'general', output: 'layer', keywords: 'sort', params: [layer(), field('FIELD'), bool('ASCENDING', true), bool('NULLS_FIRST')], run: async (p) => layerOut(A.orderByField(p['INPUT'], { field: p['FIELD'], ascending: p['ASCENDING'] !== false, nullsFirst: !!p['NULLS_FIRST'] })) },
];

/** Algoritmos de la caja de procesos, en el orden en que se muestran. */
export const ALGORITHMS: readonly AlgorithmDef[] = defs;

export const getAlgorithm = (id: string): AlgorithmDef | undefined => defs.find((a) => a.id === id);

// --- Textos ------------------------------------------------------------------------------------------

/** Nombre de un algoritmo en el idioma actual. */
export const algorithmTitle = (id: string): string => (hasMessage(`core.alg.${id}`) ? t(`core.alg.${id}`) : id);

/** Descripción de un algoritmo (vacía si no tiene). */
export const algorithmDescription = (id: string): string => (hasMessage(`core.alg.${id}.desc`) ? t(`core.alg.${id}.desc`) : '');

/** Etiqueta de un parámetro: la propia del algoritmo o la común. */
export function paramLabel(algId: string, name: string): string {
  if (hasMessage(`core.alg.${algId}.${name}`)) return t(`core.alg.${algId}.${name}`);
  return hasMessage(`core.param.${name}`) ? t(`core.param.${name}`) : name;
}

/** Texto de un valor de una lista. */
export function optionLabel(def: ParamDef, value: string): string {
  const key = `core.enum.${def.enumKey ?? def.name.toLowerCase()}.${value}`;
  return hasMessage(key) ? t(key) : value;
}

/** Nombre de un grupo de la caja de procesos. */
export const groupTitle = (g: ProcessGroup): string => t(`core.group.${g}`);
