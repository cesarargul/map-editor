import type { Geometry, Position } from 'geojson';
import { CadError, orthogonalize } from '../edit/cad.js';
import { mapCoords } from '../geom/coords.js';
import { pixelToLngLat, type CaptureGrid, type MapCapture } from '../map/capture.js';
import { tr } from '../messages/index.js';
import { formatNumber } from '../i18n.js';
import { confirmCount, layerParam, needEditor, num, resolveLayer, ToolError, type AssistantHost, type AssistantTool } from './tool-kit.js';
import { checkKind, create, createTarget, MAX_CREATE, parseGeometry, properties } from './tools-drawing.js';

/**
 * Visión: el asistente captura la vista del mapa (con una cuadrícula en píxeles) y dibuja lo que ve,
 * dando las posiciones en píxeles de esa imagen; se convierten a coordenadas con la vista del momento
 * de la captura, se pegan a los vértices cercanos y, si son edificios, se escuadran.
 */

/** Por encima de esto (m/píxel) no se distinguen bien los edificios: se pide acercar el mapa. */
export const COARSE_CAPTURE = 0.5;

/** Objetos por llamada a `segment_from_image` (cada uno tarda un momento). */
export const MAX_SEGMENT = 30;

/** Capturas recientes de cada sesión (la más nueva al final). */
const captures = new WeakMap<AssistantHost, Array<StoredCapture>>();

/** Captura recordada con su número y la forma en que el modelo debe dar las posiciones en ella. */
type StoredCapture = MapCapture & { id: number; coords: ImageCoords };
let seq = 0;

/** Guarda una captura y devuelve su número (se conservan las 5 últimas). */
export function rememberCapture(host: AssistantHost, cap: MapCapture, coords: ImageCoords = { units: cap.grid, order: 'xy' }): number {
  const list = captures.get(host) ?? [];
  const id = ++seq;
  list.push({ ...cap, id, coords });
  if (list.length > 5) list.shift();
  captures.set(host, list);
  return id;
}

function captureFor(host: AssistantHost, ref: unknown): StoredCapture {
  const list = captures.get(host) ?? [];
  if (!list.length) throw new ToolError('There is no capture yet: call look_at_map first.');
  if (ref === undefined || ref === null) return list[list.length - 1]!;
  const id = num(ref);
  const cap = list.find((c) => c.id === id);
  if (!cap) throw new ToolError(`Capture ${String(ref)} is not available (the last ones are ${list.map((c) => c.id).join(', ')}); call look_at_map again.`);
  return cap;
}

/** Cómo da el modelo las posiciones en la imagen: unidades y orden de cada par. */
export interface ImageCoords {
  units: CaptureGrid;
  order: 'xy' | 'yx';
}

/**
 * Escala con la que cada modelo señala mejor en una imagen: Gemini da [y, x] en 0–1000 y Qwen [x, y]
 * en 0–1000 (así se entrenan y así contestan aunque se les pidan píxeles); los demás, píxeles [x, y].
 */
export function imageCoordsFor(model: string | undefined): ImageCoords {
  const m = (model ?? '').toLowerCase();
  if (/gemini|gemma/.test(m)) return { units: 'normalized', order: 'yx' };
  if (/qwen/.test(m)) return { units: 'normalized', order: 'xy' };
  return { units: 'pixels', order: 'xy' };
}

/** Explicación para el modelo de cómo dar las posiciones en `draw_from_image`. */
function coordsHint(c: ImageCoords, cap: { width: number; height: number }): string {
  const pair = c.order === 'yx' ? '[y, x]' : '[x, y]';
  return c.units === 'normalized'
    ? `Give draw_from_image positions as ${pair} on a 0–1000 scale of each side of the image (0,0 top-left, 1000,1000 bottom-right, whatever the size in pixels); the grid lines are every 100.`
    : `Give draw_from_image positions as ${pair} pixels of the ${cap.width}×${cap.height} image (from the top-left corner, y down); the grid labels are pixels.`;
}

/** Convierte las posiciones de la imagen (en las unidades y el orden dados) de un objeto GeoJSON en grados. */
function fromImage(raw: unknown, cap: MapCapture, c: ImageCoords, where: string): unknown {
  const margin = 0.05;
  const sx = c.units === 'normalized' ? cap.width / 1000 : 1;
  const sy = c.units === 'normalized' ? cap.height / 1000 : 1;
  const conv = (v: unknown): unknown => {
    if (Array.isArray(v) && v.length >= 2 && v.length <= 3 && v.every((n) => typeof n === 'number')) {
      const [a, b, z] = v as number[];
      const x = (c.order === 'yx' ? b! : a!) * sx;
      const y = (c.order === 'yx' ? a! : b!) * sy;
      if (x < -cap.width * margin || x > cap.width * (1 + margin) || y < -cap.height * margin || y > cap.height * (1 + margin)) {
        const size = c.units === 'normalized' ? '0–1000 range' : `${cap.width}×${cap.height} image`;
        throw new ToolError(`${where}: position [${a}, ${b}] is outside the ${size} (order ${c.order === 'yx' ? '[y, x]' : '[x, y]'}).`);
      }
      const p = pixelToLngLat(cap, x, y);
      return z !== undefined ? [p[0]!, p[1]!, z] : p;
    }
    return Array.isArray(v) ? v.map(conv) : v;
  };
  const o = (raw ?? {}) as Record<string, unknown>;
  return { ...o, coordinates: conv(o['coordinates']) };
}

const tools: AssistantTool[] = [
  {
    vision: true,
    spec: {
      name: 'look_at_map',
      description:
        'Takes a picture of what the map shows now (basemap or orthophoto, image layers and the visible vector layers, from above) so you can see it. The image has a magenta grid labelled on the top and left edges, in the units you must use in draw_from_image (pixels, or a 0–1000 scale of each side for models trained that way): the result says which ("coordinates"). Returns capture_id, the image size, metres per pixel and the extent. Use it to digitise from the orthophoto with draw_from_image, to check what you drew (capture again: your features appear on it) or to answer questions about what is visible. Above 0.5 m/pixel buildings are hard to make out: zoom in first (zoom_to) or ask the user to. Each capture costs tokens: capture only when needed.',
      parameters: { type: 'object', properties: {} },
    },
    run: async (_a, { host, model }) => {
      const ed = needEditor(host);
      const coords = imageCoordsFor(model);
      let cap: MapCapture;
      try {
        cap = await ed.captureView({ grid: coords.units });
      } catch (err) {
        throw new ToolError((err as Error)?.message ?? String(err));
      }
      const id = rememberCapture(host, cap, coords);
      const mpp = Math.round(cap.metresPerPixel * 1000) / 1000;
      return {
        data: {
          capture_id: id,
          width: cap.width,
          height: cap.height,
          coordinates: { units: coords.units === 'normalized' ? '0-1000' : 'pixels', order: coords.order === 'yx' ? '[y, x]' : '[x, y]', how: coordsHint(coords, cap) },
          grid_step: cap.gridStep,
          metres_per_pixel: mpp,
          extent: cap.extent.map((v) => Math.round(v * 1e6) / 1e6),
          ...(cap.metresPerPixel > COARSE_CAPTURE ? { warning: `At ${mpp} m/pixel small features such as buildings cannot be drawn accurately: zoom in first.` } : {}),
        },
        summary: tr('core.ai.sum.captured', { size: formatNumber(mpp, { maximumFractionDigits: mpp < 1 ? 2 : 1 }) }),
        image: { data: cap.data, mediaType: cap.mediaType },
      };
    },
  },
  {
    vision: true,
    spec: {
      name: 'draw_from_image',
      description:
        'Draws features traced on a capture from look_at_map: give each geometry as GeoJSON whose positions are points of that image, in the units and order look_at_map gave ("coordinates": pixels [x, y] from the top-left corner with y down, or a 0–1000 scale of each side; use the grid). If you are used to another convention, say it with units and order. They are converted to map coordinates with the view at capture time, even if the map has moved since. Vertices closer than the snapping tolerance to existing vertices are joined to them (snap, default true; they take their Z). square_corners squares the corners of polygons (buildings; default true in polygon layers, set false for natural shapes such as fields, ponds or woods). Trace the outline carefully, vertex by vertex at the corners; then capture again to check and fix with edit_geometry if needed. One undo step; the result is selected.',
      parameters: {
        type: 'object',
        properties: {
          layer: { ...layerParam, description: 'Layer for the features; the active layer by default.' },
          capture_id: { type: 'integer', description: 'The capture the positions refer to; the last one by default.' },
          units: { type: 'string', enum: ['pixels', 'normalized'], description: 'pixels of the image, or normalized = 0–1000 of each side; the capture\'s by default.' },
          order: { type: 'string', enum: ['xy', 'yx'], description: 'Order of each position: [x, y] or [y, x]; the capture\'s by default.' },
          features: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_CREATE,
            items: {
              type: 'object',
              properties: {
                geometry: { type: 'object', description: 'GeoJSON geometry with positions in the image (see units and order).', properties: { type: { type: 'string' }, coordinates: { type: 'array' } }, required: ['type', 'coordinates'] },
                properties: { type: 'object', description: 'Attribute values by field name.' },
              },
              required: ['geometry'],
            },
          },
          square_corners: { type: 'boolean' },
          snap: { type: 'boolean' },
        },
        required: ['features'],
      },
    },
    confirm: (a, ctx) => {
      const n = Array.isArray(a['features']) ? a['features'].length : 0;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.create', { count: n, layer: resolveLayer(ctx.host, a['layer'] ?? ctx.host.getActiveLayerId()).name }) : null;
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const layer = createTarget(host, a['layer']);
      const cap = captureFor(host, a['capture_id']);
      const coords: ImageCoords = {
        units: a['units'] === 'normalized' || a['units'] === 'pixels' ? a['units'] : cap.coords.units,
        order: a['order'] === 'yx' || a['order'] === 'xy' ? a['order'] : cap.coords.order,
      };
      const raw = Array.isArray(a['features']) ? (a['features'] as Array<Record<string, unknown>>) : [];
      if (!raw.length) throw new ToolError('"features" is empty.');
      if (raw.length > MAX_CREATE) throw new ToolError(`At most ${MAX_CREATE} features per call.`);
      const square = a['square_corners'] === undefined ? layer.geometryKind === 'Polygon' : a['square_corners'] === true;
      const snap = a['snap'] === undefined ? true : a['snap'] === true;
      // La tolerancia del ajuste (píxeles de pantalla) en metros; al menos un píxel de la captura
      const tolerance = Math.max(cap.metresPerPixel * 1.5, ed.getSnapConfig().tolerancePx * cap.metresPerPixel * 0.5);
      let joined = 0;
      const notSquared: number[] = [];
      const items = raw.map((f, i) => {
        const where = `features[${i}].geometry`;
        let geometry: Geometry = parseGeometry(fromImage(f?.['geometry'], cap, coords, where), where);
        checkKind(layer, geometry);
        if (square && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon')) {
          // Si tiene ángulos lejos de 90° (una forma irregular) se deja tal cual se trazó
          try {
            geometry = orthogonalize(geometry);
          } catch (err) {
            if (!(err instanceof CadError)) throw err;
            notSquared.push(i);
          }
        }
        if (snap) {
          geometry = mapCoords(geometry, (p: Position) => {
            const r = ed.snapToVertices([p], tolerance);
            joined += r.snapped;
            return r.coords[0]!;
          });
        }
        return { geometry, properties: properties(layer, f?.['properties']) };
      });
      return create(host, layer, items).then((out) => ({ ...out, data: { ...(out.data as object), capture_id: cap.id, units: coords.units, order: coords.order, vertices_snapped: joined, squared: square, ...(notSquared.length ? { not_squared: notSquared, not_squared_reason: 'Some angles are far from 90°: those features were kept as traced.' } : {}) } }));
    },
  },
  {
    vision: true,
    spec: {
      name: 'segment_from_image',
      description:
        'Cuts objects out of the background image (orthophoto) with a segmentation model: give one point inside each object (building, pond, swimming pool, field, wood…) on a capture from look_at_map, in its units and order, and its outline is found automatically and created as a polygon. Far more accurate than tracing outlines with draw_from_image: prefer it for objects that stand out in the image. If an object comes out incomplete add more inside points; if it takes in something else (a neighbouring roof, a shadow, a road) add exclude points there. The model looks at the current view without the vector layers (its first use downloads it, about 15 MB); the objects must still be in view. Capture again to check the result. One undo step; the result is selected.',
      parameters: {
        type: 'object',
        properties: {
          layer: { ...layerParam, description: 'Polygon layer for the features; the active layer by default.' },
          capture_id: { type: 'integer', description: 'The capture the positions refer to; the last one by default.' },
          units: { type: 'string', enum: ['pixels', 'normalized'], description: 'pixels of the image, or normalized = 0–1000 of each side; the capture\'s by default.' },
          order: { type: 'string', enum: ['xy', 'yx'], description: 'Order of each position: [x, y] or [y, x]; the capture\'s by default.' },
          objects: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_SEGMENT,
            items: {
              type: 'object',
              properties: {
                points: { type: 'array', minItems: 1, items: { type: 'array', items: { type: 'number' } }, description: 'Positions inside the object (usually one, near its middle).' },
                exclude: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'Positions of areas that must not be part of it.' },
                properties: { type: 'object', description: 'Attribute values by field name.' },
              },
              required: ['points'],
            },
          },
          square_corners: { type: 'boolean', description: 'Square the corners (buildings; default true). Set false for natural shapes.' },
          simplify_m: { type: 'number', description: 'Simplification tolerance in metres; by default a little over one pixel.' },
        },
        required: ['objects'],
      },
    },
    confirm: (a, ctx) => {
      const n = Array.isArray(a['objects']) ? a['objects'].length : 0;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.create', { count: n, layer: resolveLayer(ctx.host, a['layer'] ?? ctx.host.getActiveLayerId()).name }) : null;
    },
    run: async (a, { host, onProgress, signal }) => {
      const ed = needEditor(host);
      const layer = createTarget(host, a['layer']);
      if (layer.geometryKind !== 'Polygon' && layer.geometryKind !== 'Mixed') throw new ToolError(`"${layer.name}" is not a polygon layer: segment_from_image creates polygons.`);
      const cap = captureFor(host, a['capture_id']);
      const coords: ImageCoords = {
        units: a['units'] === 'normalized' || a['units'] === 'pixels' ? a['units'] : cap.coords.units,
        order: a['order'] === 'yx' || a['order'] === 'xy' ? a['order'] : cap.coords.order,
      };
      const raw = Array.isArray(a['objects']) ? (a['objects'] as Array<Record<string, unknown>>) : [];
      if (!raw.length) throw new ToolError('"objects" is empty.');
      if (raw.length > MAX_SEGMENT) throw new ToolError(`At most ${MAX_SEGMENT} objects per call.`);
      const square = a['square_corners'] !== false;
      const simplify = num(a['simplify_m']);
      const tolerance = simplify && simplify > 0 ? simplify : null;
      const positions = (v: unknown, where: string): Position[] => {
        if (v === undefined || v === null) return [];
        if (!Array.isArray(v)) throw new ToolError(`${where} must be an array of positions.`);
        return (fromImage({ type: 'MultiPoint', coordinates: v }, cap, coords, where) as { coordinates: Position[] }).coordinates;
      };
      // Primero se comprueban todas las posiciones (un error del modelo no debe dejar la mitad hecha)
      const asked = raw.map((o, i) => ({ inside: positions(o?.['points'], `objects[${i}].points`), out: positions(o?.['exclude'], `objects[${i}].exclude`) }));
      asked.forEach((o, i) => {
        if (!o.inside.length) throw new ToolError(`objects[${i}].points is empty.`);
      });
      const items: Array<{ geometry: Geometry; properties: Record<string, unknown> }> = [];
      const done: Array<Record<string, unknown>> = [];
      const failed: Array<{ index: number; reason: string }> = [];
      for (let i = 0; i < asked.length; i++) {
        if (signal?.aborted) throw new ToolError('Stopped.');
        onProgress?.(i / asked.length);
        const o = asked[i]!;
        try {
          const r = await ed.segmentAt([...o.inside.map((p) => ({ lngLat: p, positive: true })), ...o.out.map((p) => ({ lngLat: p, positive: false }))], { square, tolerance });
          items.push({ geometry: r.polygon, properties: properties(layer, raw[i]?.['properties']) });
          done.push({ index: i, area_m2: Math.round(r.area * 10) / 10, vertices: r.polygon.coordinates[0]!.length - 1, squared: r.squared, ...(r.touchesEdge ? { note: 'reaches the edge of the view: it may continue outside' } : {}) });
        } catch (err) {
          failed.push({ index: i, reason: err instanceof Error ? err.message : String(err) });
        }
      }
      onProgress?.(1);
      if (!items.length) throw new ToolError(`Nothing was cut out: ${failed.map((f) => `objects[${f.index}]: ${f.reason}`).join('; ')}`);
      const out = await create(host, layer, items);
      return { ...out, data: { ...(out.data as object), capture_id: cap.id, objects: done, ...(failed.length ? { failed } : {}) } };
    },
  },
];

export const VISION_TOOLS: readonly AssistantTool[] = tools;

/** Herramientas que necesitan un modelo que vea imágenes. */
export const isVisionTool = (name: string) => tools.some((t) => t.spec.name === name);
