import type { ProcessParamValue, ProcessRunResult } from '../editor.js';
import { tr } from '../messages/index.js';
import { ALGORITHMS, algorithmDescription, algorithmTitle, getAlgorithm, paramLabel, PROCESS_GROUPS, type ParamDef } from '../processing/algorithms.js';
import { computeFieldValue, type FieldCalcSource } from '../table.js';
import type { EditorFeature, GeometryKind } from '../types.js';
import {
  asNumber,
  bool,
  confirmCount,
  extentOf,
  hasCriteria,
  idsParam,
  layerDetail,
  layerParam,
  layerSummary,
  liveFeatures,
  MAP_STATE_BUDGET,
  MAX_FEATURES,
  MAX_LAYERS,
  MAX_REPORT_ROWS,
  matchFeatures,
  matchParam,
  parseFields,
  requireEditable,
  resolveAnyLayer,
  resolveLayer,
  round,
  str,
  target,
  unknownField,
  whereParam,
  geometrySummary,
  ToolError,
  type AssistantHost,
  type AssistantTool,
} from './tool-kit.js';
import { LAYER_TOOLS, mapStateExtras, styleSummary } from './tools-layers.js';
import { QUALITY_TOOLS } from './tools-quality.js';
import { SERVICE_TOOLS } from './tools-services.js';
import { EDITING_TOOLS } from './tools-editing.js';
import { DRAWING_TOOLS } from './tools-drawing.js';
import { VISION_TOOLS } from './tools-vision.js';
import { TERRAIN_TOOLS, terrainRowsArg } from './tools-terrain.js';

/**
 * Herramientas del asistente: lo que la IA puede consultar y hacer en el editor. Cada una tiene su
 * descripción para el modelo (en inglés: la entienden mejor todos los modelos, también los
 * pequeños), su esquema JSON, si pide confirmación y la función que la ejecuta. Las ediciones pasan
 * por el historial (se deshacen con Ctrl+Z) y respetan las capas bloqueadas u ocultas. Las básicas
 * están aquí; las de estilo y capas, validación, servicios y edición, en `tools-*.ts`.
 */

export { ToolError, resolveLayer, type AssistantEditor, type AssistantHost, type AssistantTool, type ToolContext, type ToolDownload, type ToolOutcome } from './tool-kit.js';

// --- Procesos -------------------------------------------------------------------------------------

function describeParam(algId: string, d: ParamDef): Record<string, unknown> {
  const o: Record<string, unknown> = { name: d.name, label: paramLabel(algId, d.name), type: d.type };
  if (!d.optional && d.default === undefined && d.type !== 'boolean') o['required'] = true;
  if (d.default !== undefined) o['default'] = d.default;
  if (d.options) o['options'] = d.options;
  if (d.geometry) o['geometry'] = d.geometry;
  if (d.parent) o['field_of'] = d.parent;
  if (d.numeric) o['numeric_only'] = true;
  if (d.min !== undefined) o['min'] = d.min;
  if (d.max !== undefined) o['max'] = d.max;
  if (d.unit) o['unit'] = d.unit;
  if (d.editable) o['must_be_editable'] = true;
  if (d.showIf) o['only_if'] = d.showIf;
  return o;
}

const PARAM_FORMATS =
  'Value formats: layer → layer id or name, or {"layer": "<id or name>", "selected_only": true} to use only its selected features; layers → array of those; field → field name; fields → array of names; enum → one of "options"; enums → array; extent → "view", a layer id/name, or [west, south, east, north] in degrees; crs → "EPSG:xxxx" or "auto"; terrainconfig → the name of a saved terrain configuration (list_terrain_configs); terrainrows → array of {"layer": "<name>", "where": "<SQL condition, optional>", "breaklines": true|false}.';

function processValues(host: AssistantHost, algId: string, raw: unknown): Record<string, ProcessParamValue> {
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new ToolError('"params" is not valid JSON.');
    }
  }
  if (obj === undefined || obj === null) obj = {};
  if (typeof obj !== 'object' || Array.isArray(obj)) throw new ToolError('"params" must be a JSON object.');
  const alg = getAlgorithm(algId)!;
  const out: Record<string, ProcessParamValue> = {};
  const layerRef = (v: unknown): string | { layer: string; selectedOnly?: boolean } => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      const id = resolveLayer(host, o['layer'] ?? o['id'] ?? o['name']).id;
      return bool(o['selected_only'] ?? o['selectedOnly']) ? { layer: id, selectedOnly: true } : id;
    }
    return resolveLayer(host, v).id;
  };
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const d = alg.params.find((p) => p.name === k || p.name === k.toUpperCase());
    if (!d) throw new ToolError(`Unknown parameter "${k}" for process "${algId}". Parameters: ${alg.params.map((p) => p.name).join(', ')}.`);
    if (v === null || v === undefined) continue;
    if (d.type === 'layer') out[d.name] = layerRef(v);
    else if (d.type === 'layers') out[d.name] = (Array.isArray(v) ? v : [v]).map(layerRef);
    else if (d.type === 'extent' && typeof v === 'string' && v !== 'view') out[d.name] = resolveLayer(host, v).id;
    else if (d.type === 'terrainrows') out[d.name] = terrainRowsArg(host, v);
    else out[d.name] = v as ProcessParamValue;
  }
  return out;
}

// --- Herramientas -----------------------------------------------------------------------------------

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'get_map_state',
      description: `Lists every vector layer (id, name, geometry type, feature count, visibility, locked, 3D, group id and, when they fit, its fields as "name:type"), the layer groups, the image layers (WMS/WMTS), the active layer, the current selection per layer, the map view (extent in degrees and scale) and whether undo/redo are possible. Call it first to know what data there is. If "fields_omitted" is true, call get_layer for the fields of a layer. With more than ${MAX_LAYERS} layers, use layer_offset to list the rest.`,
      parameters: { type: 'object', properties: { layer_offset: { type: 'integer', minimum: 0, description: 'Skip this many vector layers (when "layers_total" is larger than the layers returned).' } } },
    },
    run: (a, { host }) => {
      const all = host.getLayers();
      const offset = Math.max(0, Math.floor(asNumber(a['layer_offset']) ?? 0));
      const layers = all.slice(offset, offset + MAX_LAYERS);
      const sel = new Map<string, number>();
      for (const r of host.getSelection()) sel.set(r.layerId, (sel.get(r.layerId) ?? 0) + 1);
      const view = host.getViewExtent();
      const scale = host.getScale();
      // Con muchas capas, los campos no caben: se piden con get_layer (si no, el resultado se cortaría y faltarían capas)
      let summaries = layers.map((l) => layerSummary(host, l, true));
      const fieldsOmitted = JSON.stringify(summaries).length > MAP_STATE_BUDGET;
      if (fieldsOmitted) summaries = layers.map((l) => layerSummary(host, l, false));
      return {
        data: {
          layers: summaries,
          layers_total: all.length,
          ...(offset || all.length > offset + layers.length ? { layer_offset: offset } : {}),
          ...(fieldsOmitted ? { fields_omitted: true } : {}),
          groups: host.getLayerGroups().map((g) => ({ id: g.id, name: g.name, layers: g.layers.length })),
          image_layers: host.getRasterLayers().map((r) => ({ id: r.id, title: r.title, kind: r.kind, visible: r.visible })),
          active_layer: host.getActiveLayerId(),
          selection: [...sel].map(([id, count]) => ({ layer: id, name: host.getLayer(id)?.name, count })),
          view: { extent: view?.map((n) => round(n, 6)) ?? null, scale: scale ? Math.round(scale) : null },
          can_undo: host.canUndo(),
          can_redo: host.canRedo(),
          ...mapStateExtras(host),
        },
        summary: tr('core.ai.sum.layers', { count: layers.length }),
      };
    },
  },
  {
    spec: {
      name: 'get_layer',
      description: 'Everything about one vector layer: its fields with their types, feature and selected counts, visibility, editability, 3D, CRS, source format, group, extent in degrees and its style (colours, thematic, labels, visible scales).',
      parameters: { type: 'object', properties: { layer: layerParam }, required: ['layer'] },
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      return { data: { ...layerDetail(host, layer), style: styleSummary(layer.style), active: host.getActiveLayerId() === layer.id }, summary: layer.name };
    },
  },
  {
    spec: {
      name: 'get_features',
      description: `Reads features of a layer: id, attributes and a geometry summary (type, vertices, area/length in metres, centre, Z range). Filter with ids, selected_only or where. Returns at most ${MAX_FEATURES} per call (use offset for more) plus the total that match. For statistics over many features, prefer the processes basicstatisticsforfields, statisticsbycategories or listuniquevalues.`,
      parameters: {
        type: 'object',
        properties: target({
          fields: { type: 'array', items: { type: 'string' }, description: 'Only these attributes (all by default).' },
          offset: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: MAX_FEATURES, description: 'Default 20.' },
        }),
        required: ['layer'],
      },
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      const all = matchFeatures(host, layer, a);
      const offset = Math.max(0, Math.floor(asNumber(a['offset']) ?? 0));
      const limit = Math.min(MAX_FEATURES, Math.max(1, Math.floor(asNumber(a['limit']) ?? 20)));
      const only = Array.isArray(a['fields']) ? (a['fields'] as unknown[]).map(String) : null;
      const page = all.slice(offset, offset + limit).map((f) => ({
        id: f.id,
        attributes: only ? Object.fromEntries(only.map((k) => [k, f.properties[k] ?? null])) : f.properties,
        geometry: geometrySummary(f.geometry),
      }));
      return { data: { layer: layer.name, total: all.length, offset, returned: page.length, features: page }, summary: tr('core.ai.sum.read', { count: page.length, total: all.length, layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'select_features',
      description:
        'Changes the selection in a layer. Without ids or where it takes every feature of the layer. method: "new" replaces the selection (default), "add", "remove", "intersect" (keep only selected ones that match), "invert" (select the features of the layer that are not selected now).',
      parameters: {
        type: 'object',
        properties: { layer: layerParam, ids: idsParam, where: whereParam, match: matchParam, method: { type: 'string', enum: ['new', 'add', 'remove', 'intersect', 'invert'] } },
        required: ['layer'],
      },
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      if (!layer.visible) throw new ToolError(`Layer "${layer.name}" is hidden: show it first.`);
      const method = str(a['method']) ?? 'new';
      const current = host.getSelection();
      const inLayer = new Set(current.filter((r) => r.layerId === layer.id).map((r) => r.featureId));
      const matched = method === 'invert' ? liveFeatures(host, layer.id).filter((f) => !inLayer.has(f.id)) : matchFeatures(host, layer, { ...a, selected_only: false });
      const ids = matched.map((f) => f.id);
      const others = current.filter((r) => r.layerId !== layer.id);
      let chosen: string[];
      if (method === 'add') chosen = [...new Set([...inLayer, ...ids])];
      else if (method === 'remove') chosen = [...inLayer].filter((id) => !ids.includes(id));
      else if (method === 'intersect') chosen = [...inLayer].filter((id) => ids.includes(id));
      else chosen = ids;
      const keepOthers = method === 'add' || method === 'remove' || method === 'intersect';
      host.setSelection([...(keepOthers ? others : []), ...chosen.map((featureId) => ({ layerId: layer.id, featureId }))]);
      if (chosen.length) host.setActiveLayer(layer.id);
      return { data: { layer: layer.name, selected_in_layer: chosen.length, selected_total: host.getSelection().length }, summary: tr('core.ai.sum.selected', { count: chosen.length, layer: layer.name }) };
    },
  },
  {
    spec: { name: 'clear_selection', description: 'Deselects everything.', parameters: { type: 'object', properties: {} } },
    run: (_a, { host }) => {
      host.setSelection([]);
      return { data: { ok: true }, summary: tr('core.ai.sum.cleared') };
    },
  },
  {
    spec: {
      name: 'select_connected',
      description: 'Adds to the selection the network connected to the selected features (features sharing vertices, following topology rules between layers). Needs a selection first.',
      parameters: { type: 'object', properties: {} },
    },
    run: async (_a, { host }) => {
      try {
        const added = await host.selectConnected();
        return { data: { added: added.length, selected_total: host.getSelection().length }, summary: tr('core.ai.sum.connected', { count: added.length }) };
      } catch (err) {
        throw new ToolError((err as Error).message);
      }
    },
  },
  {
    spec: {
      name: 'set_attributes',
      description:
        'Sets attribute values of features of one layer, in one undoable step. Choose the features with ids, selected_only, where, or all=true for every feature. Each entry of "values" sets a field to a fixed value ("" clears it), to a geometry measure (measure: area m², length m — perimeter for polygons —, zmin, zmax, vertices) or copies another field (copy_from). Values are converted to the field type.',
      parameters: {
        type: 'object',
        properties: target({
          all: { type: 'boolean', description: 'Apply to every feature of the layer.' },
          values: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                field: { type: 'string' },
                value: { type: 'string', description: 'Fixed value (numbers and true/false as text are fine).' },
                measure: { type: 'string', enum: ['area', 'length', 'zmin', 'zmax', 'vertices'] },
                copy_from: { type: 'string', description: 'Field to copy the value from.' },
                decimals: { type: 'integer', minimum: 0, maximum: 10 },
              },
              required: ['field'],
            },
          },
        }),
        required: ['layer', 'values'],
      },
    },
    confirm: (a, ctx) => {
      const layer = resolveLayer(ctx.host, a['layer']);
      const n = hasCriteria(a) ? matchFeatures(ctx.host, layer, a).length : 0;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.attributes', { count: n, layer: layer.name }) : null;
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      requireEditable(layer);
      if (!hasCriteria(a)) throw new ToolError('Say which features: ids, selected_only, where, or all=true.');
      const feats = matchFeatures(host, layer, a);
      if (!feats.length) throw new ToolError('No feature matches.');
      const entries = (Array.isArray(a['values']) ? a['values'] : []) as Array<Record<string, unknown>>;
      if (!entries.length) throw new ToolError('"values" is empty.');
      const plan = entries.map((e) => {
        const name = str(e['field']) ?? '';
        const field = layer.fields.find((f) => f.name === name);
        if (!field) throw new ToolError(unknownField(layer, name));
        const measure = str(e['measure']);
        const copy = str(e['copy_from']);
        let source: FieldCalcSource;
        if (measure) {
          if (!['area', 'length', 'zmin', 'zmax', 'vertices'].includes(measure)) throw new ToolError(`Unknown measure "${measure}".`);
          source = { kind: measure } as FieldCalcSource;
        } else if (copy) {
          if (!layer.fields.some((f) => f.name === copy)) throw new ToolError(unknownField(layer, copy));
          source = { kind: 'field', field: copy };
        } else source = { kind: 'value', value: e['value'] ?? null };
        const decimals = asNumber(e['decimals']);
        return { field, source, decimals: decimals === null ? undefined : decimals };
      });
      let changed = 0;
      host.store.transact(tr('core.ai.undo.attributes'), (tx) => {
        for (const f of feats) {
          const props: Record<string, unknown> = {};
          for (const p of plan) props[p.field.name] = computeFieldValue(f, p.field, p.source, p.decimals);
          if (Object.entries(props).some(([k, v]) => (f.properties[k] ?? null) !== v)) {
            tx.setProperties(layer.id, f.id, props, true);
            changed++;
          }
        }
      });
      return { data: { layer: layer.name, matched: feats.length, changed }, summary: tr('core.ai.sum.attributes', { count: changed, layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'add_fields',
      description: 'Adds attribute fields (columns) to a layer. Types: string, number (decimal), integer, boolean, date.',
      parameters: {
        type: 'object',
        properties: {
          layer: layerParam,
          fields: { type: 'array', minItems: 1, items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string', enum: ['string', 'number', 'integer', 'boolean', 'date'] } }, required: ['name', 'type'] } },
        },
        required: ['layer', 'fields'],
      },
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      requireEditable(layer);
      const add = parseFields(a['fields']);
      const dup = add.find((f) => layer.fields.some((x) => x.name === f.name));
      if (dup) throw new ToolError(`Field "${dup.name}" already exists.`);
      host.setLayerFields(layer.id, [...layer.fields, ...add]);
      return { data: { layer: layer.name, fields: [...layer.fields, ...add].map((f) => f.name) }, summary: tr('core.ai.sum.fields', { count: add.length, layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'delete_features',
      description: 'Deletes features of one layer (undoable). Choose them with ids, selected_only or where. The user is always asked to confirm.',
      parameters: { type: 'object', properties: target(), required: ['layer'] },
    },
    confirm: (a, ctx) => {
      const layer = resolveLayer(ctx.host, a['layer']);
      const n = hasCriteria(a) ? matchFeatures(ctx.host, layer, a).length : 0;
      return n ? tr('core.ai.confirm.delete', { count: n, layer: layer.name }) : null;
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      requireEditable(layer);
      if (!hasCriteria(a)) throw new ToolError('Say which features: ids, selected_only or where.');
      const feats = matchFeatures(host, layer, a);
      if (!feats.length) throw new ToolError('No feature matches.');
      host.applyEdit({ label: tr('core.undo.delete', { count: feats.length }), remove: feats.map((f) => ({ layerId: layer.id, featureId: f.id })), select: 'keep' });
      return { data: { layer: layer.name, deleted: feats.length }, summary: tr('core.ai.sum.deleted', { count: feats.length, layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'create_layer',
      description: 'Creates an empty layer in memory with the given fields. It becomes the active layer.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          geometry: { type: 'string', enum: ['Point', 'LineString', 'Polygon'] },
          has_z: { type: 'boolean', description: '3D layer (vertices with elevation).' },
          fields: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string', enum: ['string', 'number', 'integer', 'boolean', 'date'] } }, required: ['name', 'type'] } },
        },
        required: ['name', 'geometry'],
      },
    },
    run: (a, { host }) => {
      const name = str(a['name'])?.trim();
      if (!name) throw new ToolError('Missing "name".');
      const kind = str(a['geometry']) as GeometryKind;
      if (!['Point', 'LineString', 'Polygon'].includes(kind)) throw new ToolError('"geometry" must be Point, LineString or Polygon.');
      const layer = host.createLayer(name, kind, { hasZ: bool(a['has_z']), fields: a['fields'] === undefined ? [] : parseFields(a['fields']) });
      return { data: { id: layer.id, name: layer.name }, summary: tr('core.ai.sum.layerCreated', { layer: layer.name }) };
    },
  },
  {
    spec: { name: 'delete_layer', description: 'Removes a layer from the map (this cannot be undone). The user is always asked to confirm.', parameters: { type: 'object', properties: { layer: layerParam }, required: ['layer'] } },
    confirm: (a, ctx) => tr('core.ai.confirm.deleteLayer', { layer: resolveLayer(ctx.host, a['layer']).name }),
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      host.removeLayer(layer.id);
      return { data: { deleted: layer.name }, summary: tr('core.ai.sum.layerDeleted', { layer: layer.name }) };
    },
  },
  {
    spec: {
      name: 'set_layer_visibility',
      description: 'Shows or hides layers: vector layers, layer groups (all their layers) and image layers (WMS/WMTS), by id or name. Pass several in "layers" to change them in one call.',
      parameters: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'Id or name of a vector layer, a group or an image layer.' },
          layers: { type: 'array', items: { type: 'string' }, description: 'Several ids or names.' },
          visible: { type: 'boolean' },
        },
        required: ['visible'],
      },
    },
    run: (a, { host }) => {
      const visible = bool(a['visible']);
      const refs = [...(Array.isArray(a['layers']) ? (a['layers'] as unknown[]) : []), ...(a['layer'] !== undefined ? [a['layer']] : [])];
      if (!refs.length) throw new ToolError('Missing "layer" or "layers".');
      const targets = refs.map((ref) => resolveAnyLayer(host, ref));
      for (const t of targets) {
        if (t.kind === 'layer') host.setLayerVisible(t.id, visible);
        else if (t.kind === 'group') host.setLayerGroupVisible(t.id, visible);
        else host.setRasterVisible(t.id, visible);
      }
      const names = targets.map((t) => t.name);
      return {
        data: { changed: targets.map((t) => ({ kind: t.kind, id: t.id, name: t.name })), visible },
        summary: names.length === 1 ? tr(visible ? 'core.ai.sum.shown' : 'core.ai.sum.hidden', { layer: names[0]! }) : tr(visible ? 'core.ai.sum.shownMany' : 'core.ai.sum.hiddenMany', { count: names.length }),
      };
    },
  },
  {
    spec: {
      name: 'zoom_to',
      description: 'Moves the map to show a layer, the current selection, some features (layer + ids/where) or an extent [west, south, east, north] in degrees.',
      parameters: { type: 'object', properties: { ...target(), selection: { type: 'boolean', description: 'Zoom to the current selection.' }, extent: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 } } },
    },
    run: (a, { host }) => {
      let ext: [number, number, number, number] | null = null;
      if (Array.isArray(a['extent'])) {
        const e = (a['extent'] as unknown[]).map(Number);
        if (e.length === 4 && e.every(Number.isFinite)) ext = e as [number, number, number, number];
        else throw new ToolError('"extent" must be [west, south, east, north].');
      } else if (bool(a['selection'])) {
        ext = extentOf(host.getSelection().map((r) => host.store.getFeature(r.layerId, r.featureId)).filter((f): f is EditorFeature => !!f));
        if (!ext) throw new ToolError('Nothing is selected.');
      } else {
        const layer = resolveLayer(host, a['layer']);
        ext = extentOf(matchFeatures(host, layer, a));
        if (!ext) throw new ToolError('No feature matches.');
      }
      host.zoomTo(ext);
      return { data: { extent: ext.map((n) => round(n, 6)) }, summary: tr('core.ai.sum.zoom') };
    },
  },
  {
    spec: {
      name: 'list_processes',
      description: 'Lists the geoprocessing tools of the toolbox (like QGIS Processing: buffer, clip, dissolve, intersection, joins, statistics, select by location, grids, random points…): id, name and group. Then call describe_process and run_process.',
      parameters: { type: 'object', properties: { group: { type: 'string', enum: PROCESS_GROUPS } } },
    },
    run: (a) => {
      const group = str(a['group']);
      const list = ALGORITHMS.filter((x) => !group || x.group === group).map((x) => ({ id: x.id, name: algorithmTitle(x.id), group: x.group }));
      return { data: list, summary: tr('core.ai.sum.processes', { count: list.length }) };
    },
  },
  {
    spec: {
      name: 'describe_process',
      description: 'Describes a process: what it does, what it produces (new layer, selection, report, or an edit of the input layer) and its parameters (name, type, default, options, units).',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    run: (a) => {
      const id = str(a['id']) ?? '';
      const alg = getAlgorithm(id);
      if (!alg) throw new ToolError(`Unknown process "${id}". Call list_processes.`);
      return {
        data: { id, name: algorithmTitle(id), description: algorithmDescription(id), output: alg.output, params: alg.params.map((d) => describeParam(id, d)), formats: PARAM_FORMATS },
        summary: algorithmTitle(id),
      };
    },
  },
  {
    spec: {
      name: 'run_process',
      description: `Runs a process of the toolbox. "params" is a JSON object with the parameters by name (missing ones take their default). ${PARAM_FORMATS} Results: new layers are added to the map (with the CRS and Z of the input), selections change the selection, reports return a table.`,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          params: { type: 'string', description: 'JSON object, e.g. {"INPUT": "Parcelas", "DISTANCE": 10}.' },
          output_name: { type: 'string', description: 'Name for the new layer (optional).' },
        },
        required: ['id'],
      },
    },
    confirm: (a, ctx) => {
      if (str(a['id']) !== 'eliminate') return null;
      const n = ctx.host.getSelection().length;
      return confirmCount(n, ctx) ? tr('core.ai.confirm.eliminate', { count: n }) : null;
    },
    run: async (a, { host, signal, onProgress }) => {
      const id = str(a['id']) ?? '';
      if (!getAlgorithm(id)) throw new ToolError(`Unknown process "${id}". Call list_processes.`);
      const values = processValues(host, id, a['params']);
      let warning = '';
      const off = host.onMessage((m) => {
        if (m.level === 'warning' || m.level === 'error') warning = m.text;
      });
      let res: ProcessRunResult | null;
      try {
        const name = str(a['output_name'])?.trim();
        res = await host.runProcess(id, values, { ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}), ...(name ? { name } : {}) });
      } finally {
        off();
      }
      if (signal?.aborted) throw new ToolError('Cancelled by the user.');
      if (!res) throw new ToolError(warning || 'The process did not run.');
      const title = algorithmTitle(id);
      switch (res.kind) {
        case 'layers':
          return { data: { created_layers: res.layers.map((l) => ({ id: l.id, name: l.name, features: liveFeatures(host, l.id).length })), features: res.count }, summary: tr('core.ai.sum.process', { alg: title, count: res.count }) };
        case 'selection':
          return { data: { selected: res.count }, summary: tr('core.ai.sum.processSelection', { alg: title, count: res.count }) };
        case 'edit':
          return { data: { layer: res.layer.name, merged: res.count, not_merged: res.left }, summary: tr('core.ai.sum.process', { alg: title, count: res.count }) };
        case 'drape':
          return {
            data: { changed_features: res.features, changed_vertices: res.vertices, added_vertices: res.added, vertices_without_height: res.missing, created_layers: res.layers.map((l) => ({ id: l.id, name: l.name })) },
            summary: tr('core.ai.sum.process', { alg: title, count: res.features }),
          };
        case 'report':
          return {
            data: { report: res.title, columns: res.report.columns, rows: res.report.rows.slice(0, MAX_REPORT_ROWS), total_rows: res.report.rows.length },
            summary: tr('core.ai.sum.report', { alg: title }),
          };
      }
    },
  },
  {
    spec: { name: 'undo', description: 'Undoes the last edits (the same as Ctrl+Z).', parameters: { type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 20 } } } },
    run: (a, { host }) => {
      const steps = Math.min(20, Math.max(1, Math.floor(asNumber(a['steps']) ?? 1)));
      let n = 0;
      while (n < steps && host.canUndo()) {
        host.undo();
        n++;
      }
      return { data: { undone: n }, summary: tr('core.ai.sum.undo', { count: n }) };
    },
  },
  {
    spec: { name: 'redo', description: 'Redoes edits that were undone.', parameters: { type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 20 } } } },
    run: (a, { host }) => {
      const steps = Math.min(20, Math.max(1, Math.floor(asNumber(a['steps']) ?? 1)));
      let n = 0;
      while (n < steps && host.canRedo()) {
        host.redo();
        n++;
      }
      return { data: { redone: n }, summary: tr('core.ai.sum.redo', { count: n }) };
    },
  },
];

/** Herramientas del asistente, en el orden en que se describen al modelo. */
export const ASSISTANT_TOOLS: readonly AssistantTool[] = [...tools, ...LAYER_TOOLS, ...QUALITY_TOOLS, ...SERVICE_TOOLS, ...EDITING_TOOLS, ...DRAWING_TOOLS, ...VISION_TOOLS, ...TERRAIN_TOOLS];

export const getAssistantTool = (name: string): AssistantTool | undefined => ASSISTANT_TOOLS.find((t) => t.spec.name === name);
