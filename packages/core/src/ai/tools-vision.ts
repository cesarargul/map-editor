import type { Geometry, Position } from 'geojson';
import { CadError, orthogonalize } from '../edit/cad.js';
import { mapCoords } from '../geom/coords.js';
import { pixelToLngLat, type MapCapture } from '../map/capture.js';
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

/** Capturas recientes de cada sesión (la más nueva al final). */
const captures = new WeakMap<AssistantHost, Array<MapCapture & { id: number }>>();
let seq = 0;

/** Guarda una captura y devuelve su número (se conservan las 5 últimas). */
export function rememberCapture(host: AssistantHost, cap: MapCapture): number {
  const list = captures.get(host) ?? [];
  const id = ++seq;
  list.push({ ...cap, id });
  if (list.length > 5) list.shift();
  captures.set(host, list);
  return id;
}

function captureFor(host: AssistantHost, ref: unknown): MapCapture & { id: number } {
  const list = captures.get(host) ?? [];
  if (!list.length) throw new ToolError('There is no capture yet: call look_at_map first.');
  if (ref === undefined || ref === null) return list[list.length - 1]!;
  const id = num(ref);
  const cap = list.find((c) => c.id === id);
  if (!cap) throw new ToolError(`Capture ${String(ref)} is not available (the last ones are ${list.map((c) => c.id).join(', ')}); call look_at_map again.`);
  return cap;
}

/** Convierte las posiciones en píxeles ([x, y] de la imagen) de un objeto GeoJSON en grados. */
function fromPixels(raw: unknown, cap: MapCapture, where: string): unknown {
  const margin = 0.05;
  const conv = (c: unknown): unknown => {
    if (Array.isArray(c) && c.length >= 2 && c.length <= 3 && c.every((v) => typeof v === 'number')) {
      const [x, y, z] = c as number[];
      if (x! < -cap.width * margin || x! > cap.width * (1 + margin) || y! < -cap.height * margin || y! > cap.height * (1 + margin)) {
        throw new ToolError(`${where}: pixel [${x}, ${y}] is outside the ${cap.width}×${cap.height} image.`);
      }
      const p = pixelToLngLat(cap, x!, y!);
      return z !== undefined ? [p[0]!, p[1]!, z] : p;
    }
    return Array.isArray(c) ? c.map(conv) : c;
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
        'Takes a picture of what the map shows now (basemap or orthophoto, image layers and the visible vector layers, from above) so you can see it. The image has a magenta grid with its pixel coordinates written on the top and left edges. Returns capture_id, the image size, metres per pixel and the extent. Use it to digitise from the orthophoto with draw_from_image, to check what you drew (capture again: your features appear on it) or to answer questions about what is visible. Above 0.5 m/pixel buildings are hard to make out: zoom in first (zoom_to) or ask the user to. Each capture costs tokens: capture only when needed.',
      parameters: { type: 'object', properties: {} },
    },
    run: async (_a, { host }) => {
      const ed = needEditor(host);
      let cap: MapCapture;
      try {
        cap = await ed.captureView();
      } catch (err) {
        throw new ToolError((err as Error)?.message ?? String(err));
      }
      const id = rememberCapture(host, cap);
      const mpp = Math.round(cap.metresPerPixel * 1000) / 1000;
      return {
        data: {
          capture_id: id,
          width: cap.width,
          height: cap.height,
          grid_step_px: cap.gridStep,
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
        'Draws features traced on a capture from look_at_map: give each geometry as GeoJSON whose positions are PIXELS [x, y] of that image (x to the right, y down, from the top-left corner; use the grid). They are converted to map coordinates with the view at capture time, even if the map has moved since. Vertices closer than the snapping tolerance to existing vertices are joined to them (snap, default true; they take their Z). square_corners squares the corners of polygons (buildings; default true in polygon layers, set false for natural shapes such as fields, ponds or woods). Trace the outline carefully, vertex by vertex at the corners; then capture again to check and fix with edit_geometry if needed. One undo step; the result is selected.',
      parameters: {
        type: 'object',
        properties: {
          layer: { ...layerParam, description: 'Layer for the features; the active layer by default.' },
          capture_id: { type: 'integer', description: 'The capture the pixels refer to; the last one by default.' },
          features: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_CREATE,
            items: {
              type: 'object',
              properties: {
                geometry: { type: 'object', description: 'GeoJSON geometry with [x, y] pixel positions of the capture.', properties: { type: { type: 'string' }, coordinates: { type: 'array' } }, required: ['type', 'coordinates'] },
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
        let geometry: Geometry = parseGeometry(fromPixels(f?.['geometry'], cap, where), where);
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
      return create(host, layer, items).then((out) => ({ ...out, data: { ...(out.data as object), capture_id: cap.id, vertices_snapped: joined, squared: square, ...(notSquared.length ? { not_squared: notSquared, not_squared_reason: 'Some angles are far from 90°: those features were kept as traced.' } : {}) } }));
    },
  },
];

export const VISION_TOOLS: readonly AssistantTool[] = tools;

/** Herramientas que necesitan un modelo que vea imágenes. */
export const isVisionTool = (name: string) => tools.some((t) => t.spec.name === name);
