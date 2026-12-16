import type { Geometry, Position } from 'geojson';
import { acceptsGeometry } from '../edit/clipboard.js';
import { CadError, parametricShape, type ShapeKind, type ShapeOptions } from '../edit/cad.js';
import { tr } from '../messages/index.js';
import { centroidXY } from '../processing/geometry.js';
import { frameFor } from '../processing/core.js';
import { coerceValue } from '../table.js';
import type { FeatureRef, LayerInfo } from '../types.js';
import { bool, confirmCount, hasCriteria, layerParam, matchFeatures, needEditor, num, requireEditable, resolveLayer, str, target, ToolError, unknownField, withWarnings, type AssistantHost, type AssistantTool, type ToolContext } from './tool-kit.js';
import type { JsonSchema } from './types.js';

/** Herramientas para que el asistente dibuje: entidades con sus coordenadas, formas paramétricas y pedir un punto al usuario. */

/** Entidades que se pueden crear en una sola llamada. */
export const MAX_CREATE = 500;

const SHAPES: readonly ShapeKind[] = ['rectangle', 'square', 'circle', 'regular_polygon', 'line'];

const GEOMETRY_TYPES = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'] as const;

const geometrySchema: JsonSchema = {
  type: 'object',
  description: 'GeoJSON geometry (Point, LineString, Polygon or their Multi variants) with [lng, lat] or [lng, lat, z] positions in degrees (WGS84). Polygon rings are closed automatically.',
  properties: { type: { type: 'string', enum: [...GEOMETRY_TYPES] }, coordinates: { type: 'array' } },
  required: ['type', 'coordinates'],
};

/** Posición válida en grados (con Z opcional). */
function position(raw: unknown, where: string): Position {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new ToolError(`${where}: each position must be [lng, lat] or [lng, lat, z] with numbers.`);
  const [lng, lat] = raw as number[];
  if (Math.abs(lat!) > 90 || Math.abs(lng!) > 180) throw new ToolError(`${where}: [${lng}, ${lat}] is not a longitude/latitude in degrees.`);
  return [...(raw as number[])];
}

function line(raw: unknown, where: string): Position[] {
  if (!Array.isArray(raw)) throw new ToolError(`${where}: a line is an array of positions.`);
  const pts = raw.map((p) => position(p, where));
  if (pts.length < 2) throw new ToolError(`${where}: a line needs at least 2 positions.`);
  return pts;
}

function ring(raw: unknown, where: string): Position[] {
  const pts = line(raw, where);
  const [a, b] = [pts[0]!, pts[pts.length - 1]!];
  if (a[0] !== b[0] || a[1] !== b[1]) pts.push([...a]);
  if (pts.length < 4) throw new ToolError(`${where}: a polygon ring needs at least 3 different positions.`);
  return pts;
}

const polygon = (raw: unknown, where: string): Position[][] => {
  if (!Array.isArray(raw) || !raw.length) throw new ToolError(`${where}: a polygon is an array of rings.`);
  return raw.map((r) => ring(r, where));
};

const list = (raw: unknown, where: string): unknown[] => {
  if (!Array.isArray(raw) || !raw.length) throw new ToolError(`${where}: coordinates must be a non-empty array.`);
  return raw;
};

/** Geometría GeoJSON comprobada (tipos, número de posiciones, grados), con los anillos cerrados. */
export function parseGeometry(raw: unknown, where = 'geometry'): Geometry {
  const o = (raw ?? {}) as Record<string, unknown>;
  const c = o['coordinates'];
  switch (o['type']) {
    case 'Point':
      return { type: 'Point', coordinates: position(c, where) };
    case 'MultiPoint':
      return { type: 'MultiPoint', coordinates: list(c, where).map((p) => position(p, where)) };
    case 'LineString':
      return { type: 'LineString', coordinates: line(c, where) };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: list(c, where).map((l) => line(l, where)) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: polygon(c, where) };
    case 'MultiPolygon':
      return { type: 'MultiPolygon', coordinates: list(c, where).map((p) => polygon(p, where)) };
    default:
      throw new ToolError(`${where}: unknown geometry type. Types: ${GEOMETRY_TYPES.join(', ')}.`);
  }
}

/** Atributos de una entidad nueva, convertidos al tipo de cada campo. */
export function properties(layer: LayerInfo, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ToolError('"properties" must be an object {field: value}.');
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const field = layer.fields.find((f) => f.name === name) ?? layer.fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (!field) throw new ToolError(unknownField(layer, name));
    out[field.name] = coerceValue(value, field.type);
  }
  return out;
}

const KIND_TEXT: Record<string, string> = { Point: 'points', LineString: 'lines', Polygon: 'polygons', Mixed: 'any geometry' };

export function checkKind(layer: LayerInfo, g: Geometry): void {
  if (!acceptsGeometry(layer.geometryKind, g)) throw new ToolError(`Layer "${layer.name}" holds ${KIND_TEXT[layer.geometryKind] ?? layer.geometryKind}; a ${g.type} does not fit. Use another layer or create one.`);
}

/** Punto de referencia de una entidad: el punto (con su Z) o el centroide de la línea o del polígono. */
function anchorOf(g: Geometry | null): Position | null {
  if (!g) return null;
  if (g.type === 'Point') return g.coordinates;
  if (g.type === 'MultiPoint' && g.coordinates.length === 1) return g.coordinates[0]!;
  const frame = frameFor([g]);
  const c = centroidXY(g, frame);
  return c ? frame.inv(c[0], c[1]) : null;
}

/** Crea las entidades en un solo paso de deshacer (con nodos en los cruces, como al dibujar). */
export async function create(host: AssistantHost, layer: LayerInfo, items: Array<{ geometry: Geometry; properties: Record<string, unknown> }>) {
  const { value: refs, warning } = await withWarnings(host, () =>
    host.applyEdit({ label: tr('core.undo.aiCreate', { count: items.length }), add: items.map((i) => ({ layerId: layer.id, geometry: i.geometry, properties: i.properties })), node: true }),
  );
  if (!refs.length) throw new ToolError(warning || 'Nothing was created.');
  return { data: { layer: layer.name, created: refs.length, ids: refs.slice(0, 50).map((r) => r.featureId) }, summary: tr('core.ai.sum.created', { count: refs.length, layer: layer.name }) };
}

export const createTarget = (host: AssistantHost, ref: unknown) => {
  const layer = resolveLayer(host, ref ?? host.getActiveLayerId());
  requireEditable(layer);
  return layer;
};

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'create_features',
      description:
        'Draws new features in a layer from their coordinates, in one undoable step; they become the selection. Use it when you know the positions (from existing features, get_features, a place search, pick_point or the GPS). The geometry must fit the layer (points, lines or polygons; "Mixed" layers take any). Z is kept in 3D layers; missing Z takes the layer\'s default Z. Crossings with connected layers get their nodes if «Nodos en cruces» is on. For rectangles, circles and other regular shapes use create_shape.',
      parameters: {
        type: 'object',
        properties: {
          layer: { ...layerParam, description: 'Layer id or name; the active layer by default.' },
          features: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_CREATE,
            items: { type: 'object', properties: { geometry: geometrySchema, properties: { type: 'object', description: 'Attribute values by field name (converted to the field type).' } }, required: ['geometry'] },
          },
        },
        required: ['features'],
      },
    },
    confirm: (a, ctx) => {
      const n = Array.isArray(a['features']) ? a['features'].length : 0;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.create', { count: n, layer: resolveLayer(ctx.host, a['layer'] ?? ctx.host.getActiveLayerId()).name }) : null;
    },
    run: (a, { host }) => {
      const layer = createTarget(host, a['layer']);
      const raw = Array.isArray(a['features']) ? (a['features'] as Array<Record<string, unknown>>) : [];
      if (!raw.length) throw new ToolError('"features" is empty.');
      if (raw.length > MAX_CREATE) throw new ToolError(`At most ${MAX_CREATE} features per call.`);
      const items = raw.map((f, i) => {
        const geometry = parseGeometry(f?.['geometry'], `features[${i}].geometry`);
        checkKind(layer, geometry);
        return { geometry, properties: properties(layer, f?.['properties']) };
      });
      return create(host, layer, items);
    },
  },
  {
    spec: {
      name: 'create_shape',
      description:
        'Draws parametric shapes, in metres: rectangle (width × height, centred), square (size), circle (radius), regular_polygon (radius to the vertices, sides) or line (from the point, length and azimuth). "rotation" turns rectangles, squares and regular polygons clockwise (degrees). Place one shape at lng/lat, or one on each feature given with source_layer + ids/where/all/selected_only (or on each selected feature with on_selection=true): on the point itself or the centroid of lines and polygons. In a polygon layer shapes are polygons; in a line layer their outline; line shapes need a line layer. Vertices take the Z of the point they are placed on, if any. One undoable step; the result becomes the selection.',
      parameters: {
        type: 'object',
        properties: {
          layer: { ...layerParam, description: 'Layer for the shapes; the active layer by default.' },
          shape: { type: 'string', enum: [...SHAPES] },
          lng: { type: 'number', description: 'Longitude of the centre (or start of the line), degrees.' },
          lat: { type: 'number', description: 'Latitude of the centre (or start of the line), degrees.' },
          z: { type: 'number', description: 'Elevation of the vertices (3D layers).' },
          on_selection: { type: 'boolean', description: 'One shape on each selected feature.' },
          ...Object.fromEntries(Object.entries(target()).map(([k, v]) => [k === 'layer' ? 'source_layer' : k, k === 'layer' ? { ...v, description: 'Layer of the features to place one shape on each (with ids, where, all or selected_only).' } : v])),
          width: { type: 'number' },
          height: { type: 'number' },
          size: { type: 'number' },
          radius: { type: 'number' },
          sides: { type: 'integer', minimum: 3, maximum: 256 },
          segments: { type: 'integer', minimum: 8, maximum: 256, description: 'Sides used to draw a circle (64 by default).' },
          rotation: { type: 'number' },
          length: { type: 'number' },
          azimuth: { type: 'number', description: 'Degrees clockwise from north (line).' },
          properties: { type: 'object', description: 'Attribute values for every new shape.' },
          copy_fields: { type: 'array', items: { type: 'string' }, description: 'Fields copied from each source feature to its shape (same name in both layers).' },
        },
        required: ['shape'],
      },
    },
    confirm: (a, ctx: ToolContext) => {
      const n = anchors(ctx.host, a, false).length;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.create', { count: n, layer: resolveLayer(ctx.host, a['layer'] ?? ctx.host.getActiveLayerId()).name }) : null;
    },
    run: (a, { host }) => {
      const layer = createTarget(host, a['layer']);
      const shape = str(a['shape']) as ShapeKind;
      if (!SHAPES.includes(shape)) throw new ToolError(`Unknown shape. Shapes: ${SHAPES.join(', ')}.`);
      if (shape === 'line' ? layer.geometryKind !== 'LineString' && layer.geometryKind !== 'Mixed' : layer.geometryKind === 'Point') {
        throw new ToolError(`Layer "${layer.name}" holds ${KIND_TEXT[layer.geometryKind]}: ${shape === 'line' ? 'a line needs a line layer' : 'shapes need a polygon or line layer'}.`);
      }
      const opts: ShapeOptions = {};
      for (const k of ['width', 'height', 'size', 'radius', 'sides', 'segments', 'rotation', 'length', 'azimuth'] as const) {
        const v = num(a[k]);
        if (v !== undefined) opts[k] = v;
      }
      const base = properties(layer, a['properties']);
      const copy = Array.isArray(a['copy_fields']) ? (a['copy_fields'] as unknown[]).map(String) : [];
      for (const f of copy) if (!layer.fields.some((x) => x.name === f)) throw new ToolError(unknownField(layer, f));
      const places = anchors(host, a, true);
      if (places.length > MAX_CREATE) throw new ToolError(`That would be ${places.length} shapes; at most ${MAX_CREATE} per call.`);
      const items = places.map((p) => {
        let coords: Position[];
        try {
          coords = parametricShape(shape, p.at, opts);
        } catch (err) {
          if (err instanceof CadError) throw new ToolError(tr(err.key));
          throw err;
        }
        const geometry: Geometry = shape === 'line' || layer.geometryKind === 'LineString' ? { type: 'LineString', coordinates: coords } : { type: 'Polygon', coordinates: [coords] };
        const copied = Object.fromEntries(copy.filter((f) => p.props && f in p.props).map((f) => [f, coerceValue(p.props![f], layer.fields.find((x) => x.name === f)!.type)]));
        return { geometry, properties: { ...base, ...copied } };
      });
      return create(host, layer, items);
    },
  },
  {
    spec: {
      name: 'pick_point',
      description:
        'Asks the user to tap a point on the map and waits for it (the chat shows your "prompt" and a Cancel button; on a phone the chat panel steps aside meanwhile). Returns lng/lat (and z), snapped to a vertex or edge when the tap was near one, with the feature it snapped to. Use it whenever the user says "here", "this point", "from here to there"… instead of guessing. If they cancel, ask or use the map centre / GPS.',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'Short instruction shown to the user, in their language (e.g. "Toca el pozo de inicio").' } } },
    },
    run: async (a, { host, signal }) => {
      const ed = needEditor(host);
      const prompt = str(a['prompt']);
      const p = await ed.pickPoint({ ...(prompt ? { prompt } : {}), ...(signal ? { signal } : {}) });
      if (!p) return { data: { cancelled: true }, summary: tr('core.ai.sum.pickCancelled') };
      const [lng, lat, z] = p.coord;
      const snapped = p.snap ? { layer: host.getLayer(p.snap.layerId)?.name ?? p.snap.layerId, feature_id: p.snap.featureId, to: p.snap.type } : null;
      return { data: { lng: round7(lng!), lat: round7(lat!), ...(z !== undefined ? { z } : {}), snapped }, summary: tr('core.ai.sum.picked') };
    },
  },
];

const round7 = (v: number) => Math.round(v * 1e7) / 1e7;

/** Dónde va cada forma: un punto dado o cada entidad indicada (con sus atributos, para copiar campos). */
function anchors(host: AssistantHost, a: Record<string, unknown>, strict: boolean): Array<{ at: Position; props: Record<string, unknown> | null }> {
  const crit = { ...a, layer: a['source_layer'] };
  let refs: FeatureRef[] | null = null;
  if (a['source_layer'] !== undefined && hasCriteria(crit)) {
    const layer = resolveLayer(host, a['source_layer']);
    refs = matchFeatures(host, layer, crit).map((f) => ({ layerId: layer.id, featureId: f.id }));
    if (!refs.length && strict) throw new ToolError('No feature matches.');
  } else if (bool(a['on_selection'])) {
    refs = host.getSelection();
    if (!refs.length && strict) throw new ToolError('Nothing is selected.');
  }
  if (refs) {
    return refs.flatMap((r) => {
      const f = host.store.getFeature(r.layerId, r.featureId);
      const at = anchorOf(f?.geometry ?? null);
      return f && at ? [{ at: withZ(at, num(a['z'])), props: f.properties }] : [];
    });
  }
  if (a['lng'] === undefined && a['lat'] === undefined) {
    if (strict) throw new ToolError('Say where: lng/lat (use pick_point if the user means a place on the map), on_selection=true or source_layer with ids/where/all.');
    return [];
  }
  const lng = num(a['lng']);
  const lat = num(a['lat']);
  if (lng === undefined || lat === undefined || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    if (strict) throw new ToolError('Give "lng" and "lat" in degrees.');
    return [];
  }
  return [{ at: withZ([lng, lat], num(a['z'])), props: null }];
}

const withZ = (p: Position, z: number | undefined): Position => (z !== undefined ? [p[0]!, p[1]!, z] : p);

export const DRAWING_TOOLS: readonly AssistantTool[] = tools;
