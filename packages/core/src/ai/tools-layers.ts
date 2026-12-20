import { tr } from '../messages/index.js';
import { RAMPS } from '../map/thematic.js';
import type { LabelStyle } from '../map/labels.js';
import type { LayerStyle, LineDash } from '../types.js';
import type { JsonSchema } from './types.js';
import { asNumber, bool, findByName, layerParam, needEditor, num, resolveLayer, str, strList, ToolError, type AssistantHost, type AssistantTool } from './tool-kit.js';

/** Herramientas de capas: estilo, temático, etiquetas, escalas, orden, capa activa, bloqueo y grupos. */

const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const color = (v: unknown, name: string): string | undefined => {
  const s = str(v)?.trim();
  if (s === undefined || s === '') return undefined;
  if (!COLOR.test(s)) throw new ToolError(`"${name}" must be a hex colour like #1f77b4.`);
  return s;
};
const unit = (v: unknown, name: string): number | undefined => {
  const n = num(v);
  if (n === undefined) return undefined;
  if (n < 0 || n > 1) throw new ToolError(`"${name}" goes from 0 to 1.`);
  return n;
};
const positive = (v: unknown, name: string, max = 1000): number | undefined => {
  const n = num(v);
  if (n === undefined) return undefined;
  if (n < 0 || n > max) throw new ToolError(`"${name}" goes from 0 to ${max}.`);
  return n;
};
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
/** Escala (denominador) o `undefined` = sin límite. */
const scaleOf = (v: unknown): number | undefined => {
  const n = num(v);
  return n && n > 0 ? Math.round(n) : undefined;
};

/** Lo que interesa del estilo de una capa (para el modelo). */
export function styleSummary(style: LayerStyle): Record<string, unknown> {
  const o: Record<string, unknown> = { color: style.color, fill_opacity: style.fillOpacity, line_width: style.lineWidth, line_dash: style.lineDash, opacity: style.opacity, point_radius: style.pointRadius };
  if (style.strokeColor) o['stroke_color'] = style.strokeColor;
  if (style.thematic) o['thematic'] = { kind: style.thematic.kind, field: style.thematic.field, classes: style.thematic.classes.length };
  if (style.label) o['labels'] = defined({ text: style.label.text, size: style.label.size, color: style.label.color, min_scale: style.label.minScale, max_scale: style.label.maxScale });
  if (style.minScale) o['min_scale'] = style.minScale;
  if (style.maxScale) o['max_scale'] = style.maxScale;
  return o;
}

const scalesParam: JsonSchema = {
  type: 'object',
  description: 'Visibility by map scale, as scale denominators (5000 = 1:5,000). min_scale: the most zoomed-out scale at which it is shown; max_scale: the most zoomed-in. 0 removes the limit.',
  properties: { min_scale: { type: 'number', minimum: 0 }, max_scale: { type: 'number', minimum: 0 } },
};

/** Grupo de capas por id o nombre. */
function resolveGroup(host: AssistantHost, ref: unknown) {
  const g = findByName(host.getLayerGroups(), ref, (x) => x.id, (x) => x.name);
  if (!g) throw new ToolError(`Group not found: "${str(ref) ?? ''}". Groups: ${host.getLayerGroups().map((x) => `"${x.name}"`).join(', ') || 'none'}.`);
  return g;
}

/** Datos del mapa que añade `get_map_state` cuando hay editor completo. */
export function mapStateExtras(host: AssistantHost): Record<string, unknown> {
  const ed = host.editor;
  if (!ed) return {};
  const v = ed.getValidationSummary();
  const topo = ed.getTopologyConfig();
  const snap = ed.getSnapConfig();
  const lock = ed.getScaleLock();
  // MDT cargados de fichero (superficie `dem` de setzfromsurface); los dobles de prueba pueden no tenerlos
  const dems = typeof ed.getDems === 'function' ? ed.getDems() : [];
  return {
    basemap: ed.getBasemap(),
    ...(dems.length ? { dems: dems.map((d) => ({ name: d.name, cell_m: Math.round(d.cellSize * 10) / 10, min: Math.round(d.min), max: Math.round(d.max), visible: d.visible })) } : {}),
    ...(lock ? { scale_locked: lock } : {}),
    validation: v.ran ? { errors: v.errors, warnings: v.warnings, fixable: v.fixable, ignored: v.ignored } : 'not run',
    topology: topo.enabled ? 'on' : 'off',
    snapping: snap.enabled ? 'on' : 'off',
  };
}

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'style_layer',
      description:
        'Changes how a vector layer is drawn. Any combination of: "style" (colours as hex #rrggbb, opacities 0-1, widths in px), "thematic" (colour by the values of a field: categories = one colour per value; ranges = classes of a numeric field with a colour ramp; kind "none" goes back to a single colour), "labels" (text from fields: template like "{name}" or "{code} - {name}"; enabled=false removes them), "scales" (when the layer is shown) and "label_scales". Only what you pass changes. The result includes the previous style.',
      parameters: {
        type: 'object',
        properties: {
          layer: layerParam,
          style: {
            type: 'object',
            properties: {
              color: { type: 'string', description: 'Main colour (lines, polygon fill, points).' },
              fill_opacity: { type: 'number', minimum: 0, maximum: 1 },
              line_width: { type: 'number', minimum: 0, description: 'Lines and polygon outlines (px; 0 = no outline).' },
              line_dash: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'dashdot'] },
              opacity: { type: 'number', minimum: 0, maximum: 1, description: 'Opacity of lines, outlines and points.' },
              stroke_color: { type: 'string', description: 'Polygon outline colour ("" = same as color).' },
              point_radius: { type: 'number', minimum: 0 },
              point_stroke_color: { type: 'string' },
              point_stroke_width: { type: 'number', minimum: 0 },
            },
          },
          thematic: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['categories', 'ranges', 'none'] },
              field: { type: 'string' },
              classes: { type: 'integer', minimum: 2, maximum: 12, description: 'Ranges: number of classes (default 5).' },
              method: { type: 'string', enum: ['equal', 'quantile'], description: 'Ranges: equal intervals or quantiles.' },
              ramp: { type: 'string', enum: RAMPS },
            },
            required: ['kind'],
          },
          labels: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean', description: 'false removes the labels.' },
              text: { type: 'string', description: 'Template with fields in braces, e.g. "{name}" or "{code}\\n{name}".' },
              size: { type: 'number', minimum: 4, maximum: 64 },
              color: { type: 'string' },
              halo_color: { type: 'string' },
              halo_width: { type: 'number', minimum: 0, maximum: 10 },
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              position: { type: 'string', enum: ['auto', 'free', 'center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] },
              line_placement: { type: 'string', enum: ['line', 'line-center'], description: 'Lines: along the line (repeated) or once at its centre.' },
              allow_overlap: { type: 'boolean' },
            },
          },
          scales: scalesParam,
          label_scales: scalesParam,
        },
        required: ['layer'],
      },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const layer = resolveLayer(host, a['layer']);
      const before = styleSummary(layer.style);
      const changed: string[] = [];
      const s = (a['style'] ?? null) as Record<string, unknown> | null;
      if (s && typeof s === 'object') {
        const dash = str(s['line_dash']);
        if (dash && !['solid', 'dashed', 'dotted', 'dashdot'].includes(dash)) throw new ToolError('Unknown line_dash.');
        const stroke = str(s['stroke_color']);
        const patch = defined<Partial<LayerStyle>>({
          color: color(s['color'], 'color'),
          fillOpacity: unit(s['fill_opacity'], 'fill_opacity'),
          lineWidth: positive(s['line_width'], 'line_width', 50),
          lineDash: dash as LineDash | undefined,
          opacity: unit(s['opacity'], 'opacity'),
          pointRadius: positive(s['point_radius'], 'point_radius', 50),
          pointStrokeColor: color(s['point_stroke_color'], 'point_stroke_color'),
          pointStrokeWidth: positive(s['point_stroke_width'], 'point_stroke_width', 20),
        });
        if (stroke !== undefined) (patch as Record<string, unknown>)['strokeColor'] = stroke.trim() === '' ? undefined : color(stroke, 'stroke_color');
        if (Object.keys(patch).length || stroke !== undefined) {
          ed.updateLayer(layer.id, { style: patch });
          changed.push('style');
        }
      }
      const th = (a['thematic'] ?? null) as Record<string, unknown> | null;
      if (th && typeof th === 'object') {
        const kind = str(th['kind']);
        if (kind === 'none') ed.setLayerThematic(layer.id, null);
        else if (kind === 'categories' || kind === 'ranges') {
          const field = layer.fields.find((f) => f.name === str(th['field']));
          if (!field) throw new ToolError(`Give an existing "field" of "${layer.name}": ${layer.fields.map((f) => `${f.name} (${f.type})`).join(', ') || 'none'}.`);
          if (kind === 'ranges') {
            if (field.type !== 'number' && field.type !== 'integer') throw new ToolError(`Ranges need a numeric field; "${field.name}" is ${field.type}. Use categories.`);
            const ramp = str(th['ramp']);
            if (ramp && !(RAMPS as string[]).includes(ramp)) throw new ToolError(`Unknown ramp. Use one of: ${RAMPS.join(', ')}.`);
            const method = str(th['method']) === 'quantile' ? 'quantile' : 'equal';
            ed.setLayerThematic(layer.id, { kind: 'ranges', field: field.name, method, ...(num(th['classes']) ? { classes: Math.min(12, Math.max(2, Math.round(num(th['classes'])!))) } : {}), ...(ramp ? { ramp: ramp as (typeof RAMPS)[number] } : {}) });
          } else ed.setLayerThematic(layer.id, { kind: 'categories', field: field.name });
        } else throw new ToolError('thematic.kind must be categories, ranges or none.');
        changed.push('thematic');
      }
      const lb = (a['labels'] ?? null) as Record<string, unknown> | null;
      if (lb && typeof lb === 'object') {
        if (lb['enabled'] === false || lb['enabled'] === 'false') ed.setLayerLabel(layer.id, null);
        else {
          const text = str(lb['text']);
          if (!layer.style.label && !text) throw new ToolError('Give the label "text", e.g. "{name}".');
          if (text) {
            const missing = [...text.matchAll(/\{([^{}()]+)\}/g)].map((m) => m[1]!.trim()).filter((f) => !layer.fields.some((x) => x.name === f));
            if (missing.length) throw new ToolError(`Unknown field(s) in the label: ${missing.join(', ')}. Fields: ${layer.fields.map((f) => f.name).join(', ')}.`);
          }
          const pos = str(lb['position']);
          const lp = str(lb['line_placement']);
          ed.setLayerLabel(
            layer.id,
            defined<Partial<LabelStyle>>({
              text: text?.replace(/\\n/g, '\n'),
              size: positive(lb['size'], 'size', 64),
              color: color(lb['color'], 'labels.color'),
              haloColor: color(lb['halo_color'], 'halo_color'),
              haloWidth: positive(lb['halo_width'], 'halo_width', 10),
              bold: lb['bold'] === undefined ? undefined : bool(lb['bold']),
              italic: lb['italic'] === undefined ? undefined : bool(lb['italic']),
              position: pos as LabelStyle['position'] | undefined,
              linePlacement: lp as LabelStyle['linePlacement'] | undefined,
              allowOverlap: lb['allow_overlap'] === undefined ? undefined : bool(lb['allow_overlap']),
            }),
          );
        }
        changed.push('labels');
      }
      for (const [key, targetKind] of [
        ['scales', 'layer'],
        ['label_scales', 'labels'],
      ] as const) {
        const sc = (a[key] ?? null) as Record<string, unknown> | null;
        if (!sc || typeof sc !== 'object') continue;
        const cur = targetKind === 'layer' ? resolveLayer(host, layer.id).style : resolveLayer(host, layer.id).style.label;
        if (targetKind === 'labels' && !cur) throw new ToolError('The layer has no labels.');
        const range = {
          ...(sc['min_scale'] !== undefined ? { minScale: scaleOf(sc['min_scale']) } : { minScale: cur?.minScale }),
          ...(sc['max_scale'] !== undefined ? { maxScale: scaleOf(sc['max_scale']) } : { maxScale: cur?.maxScale }),
        };
        if (range.minScale && range.maxScale && range.maxScale > range.minScale) throw new ToolError('max_scale (zoomed in) must be smaller than min_scale (zoomed out), e.g. min_scale 50000, max_scale 500.');
        ed.setLayerScaleRange(layer.id, range, targetKind);
        changed.push(key);
      }
      if (!changed.length) throw new ToolError('Nothing to change: pass style, thematic, labels, scales or label_scales.');
      return { data: { layer: layer.name, changed, before, now: styleSummary(resolveLayer(host, layer.id).style) }, summary: tr('core.ai.sum.styled', { layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'manage_layer',
      description: 'Other layer settings: rename, move up/down in the drawing order (up = drawn on top; inside its group if it has one), make it the active layer (the one drawing tools use), lock it against edits or unlock it, and set the elevation given to new vertices of a 3D layer (default_z).',
      parameters: {
        type: 'object',
        properties: {
          layer: layerParam,
          action: { type: 'string', enum: ['rename', 'move_up', 'move_down', 'move_top', 'move_bottom', 'set_active', 'lock', 'unlock', 'default_z'] },
          name: { type: 'string', description: 'New name (rename).' },
          z: { type: 'number', description: 'Elevation for default_z.' },
        },
        required: ['layer', 'action'],
      },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const layer = resolveLayer(host, a['layer']);
      const action = str(a['action']);
      switch (action) {
        case 'rename': {
          const name = str(a['name'])?.trim();
          if (!name) throw new ToolError('Missing "name".');
          ed.updateLayer(layer.id, { name });
          return { data: { renamed: layer.name, to: name }, summary: tr('core.ai.sum.renamed', { layer: layer.name, name }) };
        }
        case 'move_up':
        case 'move_down':
        case 'move_top':
        case 'move_bottom': {
          const dir = action === 'move_up' || action === 'move_top' ? 1 : -1;
          let moves = 0;
          while (ed.moveLayer(layer.id, dir) && (action === 'move_top' || action === 'move_bottom') && moves < 1000) moves++;
          return { data: { layer: layer.name, order: host.getLayers().map((l) => l.name) }, summary: tr('core.ai.sum.moved', { layer: layer.name }) };
        }
        case 'set_active':
          host.setActiveLayer(layer.id);
          return { data: { active_layer: layer.id }, summary: tr('core.ai.sum.active', { layer: layer.name }) };
        case 'lock':
        case 'unlock':
          ed.updateLayer(layer.id, { editable: action === 'unlock' });
          return { data: { layer: layer.name, editable: action === 'unlock' }, summary: tr(action === 'lock' ? 'core.ai.sum.locked' : 'core.ai.sum.unlocked', { layer: layer.name }) };
        case 'default_z': {
          const z = asNumber(a['z']);
          if (z === null) throw new ToolError('Missing "z".');
          if (!layer.source.hasZ) throw new ToolError(`"${layer.name}" is not a 3D layer.`);
          ed.updateLayer(layer.id, { defaultZ: z });
          return { data: { layer: layer.name, default_z: z }, summary: tr('core.ai.sum.defaultZ', { layer: layer.name, z: String(z) }) };
        }
        default:
          throw new ToolError('Unknown action.');
      }
    },
  },
  {
    spec: {
      name: 'manage_groups',
      description:
        'Layer groups (folders of the layer panel): create a group with some layers, rename it, add layers to it, take layers out of their group, ungroup (the layers stay, loose), delete the group WITH its layers (asks the user), move the whole group up or down, or zoom to it.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'rename', 'add_layers', 'remove_layers', 'ungroup', 'delete', 'move_up', 'move_down', 'zoom'] },
          group: { type: 'string', description: 'Group id or name (all but create and remove_layers).' },
          name: { type: 'string', description: 'Name for create and rename.' },
          layers: { type: 'array', items: { type: 'string' }, description: 'Layer ids or names (create, add_layers, remove_layers).' },
        },
        required: ['action'],
      },
    },
    confirm: (a, ctx) => {
      if (str(a['action']) !== 'delete') return null;
      const g = resolveGroup(ctx.host, a['group']);
      return tr('core.ai.confirm.deleteGroup', { group: g.name, count: g.layers.length });
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const action = str(a['action']);
      const layers = () => {
        const list = strList(a['layers']).map((r) => resolveLayer(host, r));
        if (!list.length) throw new ToolError('Missing "layers".');
        return list;
      };
      switch (action) {
        case 'create': {
          const ls = layers();
          const g = ed.createLayerGroup(str(a['name']) ?? '', ls.map((l) => l.id));
          if (!g) throw new ToolError('The group could not be created.');
          return { data: { id: g.id, name: g.name, layers: ls.map((l) => l.name) }, summary: tr('core.ai.sum.groupCreated', { group: g.name, count: ls.length }) };
        }
        case 'remove_layers': {
          const ls = layers();
          for (const l of ls) ed.setLayerGroup(l.id, null);
          return { data: { ungrouped: ls.map((l) => l.name) }, summary: tr('core.ai.sum.ungroupedLayers', { count: ls.length }) };
        }
      }
      const g = resolveGroup(host, a['group']);
      switch (action) {
        case 'rename': {
          const name = str(a['name'])?.trim();
          if (!name) throw new ToolError('Missing "name".');
          ed.renameLayerGroup(g.id, name);
          return { data: { renamed: g.name, to: name }, summary: tr('core.ai.sum.renamed', { layer: g.name, name }) };
        }
        case 'add_layers': {
          const ls = layers();
          for (const l of ls) ed.setLayerGroup(l.id, g.id);
          return { data: { group: g.name, added: ls.map((l) => l.name) }, summary: tr('core.ai.sum.groupAdded', { group: g.name, count: ls.length }) };
        }
        case 'ungroup':
          ed.ungroupLayers(g.id);
          return { data: { ungrouped: g.name }, summary: tr('core.ai.sum.ungrouped', { group: g.name }) };
        case 'delete':
          ed.removeLayerGroup(g.id);
          return { data: { deleted: g.name, layers: g.layers.length }, summary: tr('core.ai.sum.groupDeleted', { group: g.name }) };
        case 'move_up':
        case 'move_down':
          ed.moveLayerGroup(g.id, action === 'move_up' ? 1 : -1);
          return { data: { group: g.name }, summary: tr('core.ai.sum.moved', { layer: g.name }) };
        case 'zoom':
          ed.zoomToLayerGroup(g.id);
          return { data: { group: g.name }, summary: tr('core.ai.sum.zoom') };
        default:
          throw new ToolError('Unknown action.');
      }
    },
  },
];

/**
 * Si el mapa no admite el estilo resultante (MapLibre lo rechaza: la capa seguiría con el anterior y
 * desaparecería al recrearla, p. ej. al cambiar el mapa base), se vuelve al estilo de antes y el
 * modelo recibe el motivo.
 */
const styleTool = tools.find((t) => t.spec.name === 'style_layer')!;
const applyStyle = styleTool.run;
styleTool.run = async (a, ctx) => {
  const layer = resolveLayer(ctx.host, a['layer']);
  const original = structuredClone(layer.style);
  const rejected: string[] = [];
  const prefix = tr('core.style.invalid', { layer: layer.name, error: '' });
  const off = ctx.host.onMessage((m) => void (m.text.startsWith(prefix) && rejected.push(m.text.slice(prefix.length))));
  try {
    const out = await applyStyle(a, ctx);
    if (!rejected.length) return out;
  } finally {
    off();
  }
  const now = resolveLayer(ctx.host, layer.id).style as unknown as Record<string, unknown>;
  const restore = Object.fromEntries([...new Set([...Object.keys(now), ...Object.keys(original)])].map((k) => [k, (original as unknown as Record<string, unknown>)[k]]));
  needEditor(ctx.host).updateLayer(layer.id, { style: restore as Partial<LayerStyle> });
  throw new ToolError(`The map rejected that style, so the previous one was kept: ${rejected[0]}`);
};

export const LAYER_TOOLS: readonly AssistantTool[] = tools;
