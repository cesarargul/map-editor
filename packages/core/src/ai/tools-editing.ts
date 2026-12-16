import type { Geometry, Position } from 'geojson';
import { EXPORT_FORMATS } from '../io/index.js';
import { acceptsGeometry } from '../edit/clipboard.js';
import { bbox, fromMercator, toMercator } from '../geom/coords.js';
import { transformGeometry2D } from '../tools/transform.js';
import { parseGeometry } from './tools-drawing.js';
import { tr, type CoreKey } from '../messages/index.js';
import type { ToolId } from '../tools/tool.js';
import type { FeatureRef } from '../types.js';
import { bool, confirmCount, hasCriteria, layerParam, matchFeatures, needEditor, num, pointArg, resolveLayer, str, strList, target, ToolError, withWarnings, type AssistantHost, type AssistantTool, type ToolContext } from './tool-kit.js';

/** Herramientas de exportar, guardar en origen, geometría sobre la selección, copiar/pegar y herramientas interactivas. */

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const FORMATS = EXPORT_FORMATS.map((f) => f.id);

const GEOMETRY_OPS = ['offset', 'buffer', 'orthogonalize', 'move', 'rotate', 'scale', 'replace', 'simplify', 'densify', 'points_along', 'centerline', 'reverse', 'merge'] as const;
type GeometryOp = (typeof GEOMETRY_OPS)[number];

/** Herramientas interactivas que el asistente puede dejar activas (el usuario dibuja). */
const INTERACTIVE: Record<string, ToolId> = {
  select: 'select',
  select_network: 'select-network',
  draw_point: 'draw-point',
  draw_line: 'draw-line',
  draw_polygon: 'draw-polygon',
  draw_rectangle: 'draw-rectangle',
  draw_circle: 'draw-circle',
  move: 'move',
  vertices: 'vertices',
  continue_line: 'continue-line',
  split_line: 'split-line',
  rotate: 'rotate',
  scale: 'scale',
  cut_polygon: 'cut-polygon',
  extend_line: 'extend-line',
  trim_line: 'trim-line',
  fillet: 'fillet',
  mirror: 'mirror',
  measure: 'measure',
  info: 'info',
};

/** Si la llamada indica entidades (ids, where, selected_only…), las selecciona antes de operar. */
function selectTarget(host: AssistantHost, a: Record<string, unknown>): FeatureRef[] {
  if (a['layer'] !== undefined && hasCriteria(a)) {
    const layer = resolveLayer(host, a['layer']);
    const feats = matchFeatures(host, layer, a);
    if (!feats.length) throw new ToolError('No feature matches.');
    host.setSelection(feats.map((f) => ({ layerId: layer.id, featureId: f.id })));
  }
  const sel = host.getSelection();
  if (!sel.length) throw new ToolError('Nothing is selected: pass "layer" with "ids", "where" or "all", or select features first.');
  return sel;
}

/** Entidades a las que afectaría la operación (para confirmar), sin cambiar la selección. */
function targetCount(host: AssistantHost, a: Record<string, unknown>): number {
  if (a['layer'] !== undefined && hasCriteria(a)) return matchFeatures(host, resolveLayer(host, a['layer']), a).length;
  return host.getSelection().length;
}

/** Gira (grados en sentido horario) o escala la selección alrededor de su centro, del de cada entidad o de lng/lat. */
function transformSelection(host: AssistantHost, a: Record<string, unknown>, op: 'rotate' | 'scale'): FeatureRef[] {
  const value = op === 'rotate' ? needNumber(a, 'angle', 'degrees clockwise') : needNumber(a, 'factor', 'scale factor');
  if (op === 'scale' && !(value > 0)) throw new ToolError('"factor" must be greater than zero.');
  const feats = host.getSelection().map((r) => ({ ref: r, f: host.store.getFeature(r.layerId, r.featureId) })).filter((x) => x.f?.geometry);
  const centre = (gs: Geometry[]): Position | null => {
    const b = gs.map((g) => bbox(g)).filter((x): x is NonNullable<typeof x> => !!x);
    if (!b.length) return null;
    const lo = toMercator([Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1]))]);
    const hi = toMercator([Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))]);
    return fromMercator([(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2]);
  };
  const fixed = a['lng'] !== undefined || a['lat'] !== undefined ? pointArg(a) : null;
  const together = fixed ?? (str(a['pivot']) === 'each' ? null : centre(feats.map((x) => x.f!.geometry!)));
  const update = feats.map(({ ref, f }) => {
    const c = together ?? centre([f!.geometry!])!;
    return { ...ref, geometry: transformGeometry2D(f!.geometry!, c, op, op === 'rotate' ? -value : value) };
  });
  return host.applyEdit({ label: tr(op === 'rotate' ? 'core.undo.rotate' : 'core.undo.scale', { count: update.length }), update, node: true });
}

const optLayer = (host: AssistantHost, ref: unknown) => (ref === undefined || ref === null || ref === '' ? null : resolveLayer(host, ref).id);

function needNumber(a: Record<string, unknown>, key: string, what: string): number {
  const n = num(a[key]);
  if (n === undefined) throw new ToolError(`"${key}" (${what}) is required for this operation.`);
  return n;
}

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'export',
      description:
        'Prepares a file for the user to download: a layer, a layer group (ZIP) or the validation issues report. The chat shows a «Download» button; the user taps it (nothing is saved without them). Format and CRS default to the layer\'s own; scope "changes" exports only new/modified/deleted features.',
      parameters: {
        type: 'object',
        properties: {
          layer: layerParam,
          group: { type: 'string', description: 'Layer group id or name (instead of "layer").' },
          issues: { type: 'boolean', description: 'Export the validation issues instead (format csv or geojson).' },
          format: { type: 'string', enum: FORMATS },
          crs: { type: 'string', description: 'Output CRS, e.g. "EPSG:25830" or "EPSG:4326".' },
          scope: { type: 'string', enum: ['all', 'changes'] },
          photos: { type: 'boolean', description: 'Include the feature photos (ZIP).' },
          file_name: { type: 'string', description: 'File name without extension.' },
        },
      },
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const format = str(a['format']);
      if (bool(a['issues'])) {
        if (!ed.getValidationSummary().ran) throw new ToolError('Run the validation first.');
        const r = ed.issueReport(format === 'geojson' ? 'geojson' : 'csv');
        return { data: { file: r.fileName, ready: true }, summary: tr('core.ai.sum.exported', { file: r.fileName }), download: r };
      }
      if (format && !FORMATS.includes(format as (typeof FORMATS)[number])) throw new ToolError(`Unknown format. Formats: ${FORMATS.join(', ')}.`);
      const opts = {
        ...(format ? { format: format as never } : {}),
        ...(str(a['crs']) ? { crs: str(a['crs'])! } : {}),
        ...(str(a['scope']) === 'changes' ? { scope: 'changes' as const } : {}),
        ...(bool(a['photos']) ? { photos: true } : {}),
        ...(str(a['file_name']) ? { fileName: str(a['file_name'])! } : {}),
      };
      let res;
      try {
        if (a['group'] !== undefined) {
          const groups = host.getLayerGroups();
          const g = groups.find((x) => x.id === str(a['group'])) ?? groups.find((x) => x.name.toLowerCase() === str(a['group'])?.toLowerCase());
          if (!g) throw new ToolError(`Group not found. Groups: ${groups.map((x) => `"${x.name}"`).join(', ') || 'none'}.`);
          res = await ed.exportLayerGroup(g.id, opts);
        } else {
          res = await ed.exportLayer(resolveLayer(host, a['layer'] ?? host.getActiveLayerId()).id, opts);
        }
      } catch (err) {
        if (err instanceof ToolError) throw err;
        throw new ToolError(`Export failed: ${errText(err)}`);
      }
      return { data: { file: res.fileName, bytes: res.data.length, ready: true, ...(res.warnings.length ? { warnings: res.warnings } : {}) }, summary: tr('core.ai.sum.exported', { file: res.fileName }), download: { data: res.data, fileName: res.fileName, mimeType: res.mimeType } };
    },
  },
  {
    spec: {
      name: 'save_to_source',
      description: 'Saves the pending changes of a layer loaded from an editable source (PostGIS through the connector, OGC API Features with transactions) back to that source. Always asks the user. After saving, those edits can no longer be undone.',
      parameters: { type: 'object', properties: { layer: layerParam }, required: ['layer'] },
    },
    confirm: (a, ctx) => {
      const l = resolveLayer(ctx.host, a['layer']);
      const ch = ctx.host.store.changeSummary(l.id);
      return tr('core.ai.confirm.save', { layer: l.name, count: ch.new + ch.modified + ch.deleted });
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const l = resolveLayer(host, a['layer']);
      if (!ed.canSaveToSource(l.id)) throw new ToolError(`Layer "${l.name}" was not loaded from an editable source; use export instead.`);
      try {
        const r = await ed.saveToSource(l.id);
        return { data: r, summary: tr('core.ai.sum.saved', { layer: l.name, count: r.inserted + r.updated + r.deleted }) };
      } catch (err) {
        throw new ToolError(`Not saved: ${errText(err)}`);
      }
    },
  },
  {
    spec: {
      name: 'edit_geometry',
      description:
        'Geometry operations on the selected features (or on the ones given with layer + ids/where/all, which become the selection). One undo step each. offset: parallel line at "distance" m (negative = left; keep_original). buffer: polygons at "distance" m (dissolve, target_layer). orthogonalize: square the corners of buildings (max_deviation degrees, default 20). move: shift by "distance" m towards "azimuth" degrees (copy=true keeps the original). rotate: turn by "angle" degrees clockwise. scale: resize by "factor" (2 = double). Both around the centre of all the features together (pivot "together", default), of each one (pivot "each") or around lng/lat. replace: give exactly one feature a new "geometry" (attributes and photos are kept). simplify: remove vertices closer than "tolerance" m to the line. densify: add vertices so no segment is longer than "max_length" m. points_along: points every "spacing" m or "count" points (endpoints, target_layer). centerline: axis of elongated polygons (min_branch m, main_only, target_layer). reverse: reverse line direction. merge: join the selected features of a layer into one.',
      parameters: {
        type: 'object',
        properties: {
          operation: { type: 'string', enum: [...GEOMETRY_OPS] },
          ...target(),
          distance: { type: 'number' },
          azimuth: { type: 'number', description: 'Degrees clockwise from north.' },
          angle: { type: 'number', description: 'Degrees clockwise (rotate).' },
          factor: { type: 'number', description: 'Scale factor (scale).' },
          pivot: { type: 'string', enum: ['together', 'each'] },
          lng: { type: 'number', description: 'Longitude of the rotation/scale centre.' },
          lat: { type: 'number', description: 'Latitude of the rotation/scale centre.' },
          geometry: { type: 'object', description: 'New GeoJSON geometry (replace), [lng, lat] or [lng, lat, z] positions.' },
          copy: { type: 'boolean' },
          keep_original: { type: 'boolean' },
          dissolve: { type: 'boolean' },
          segments: { type: 'integer', minimum: 1, maximum: 64 },
          max_deviation: { type: 'number' },
          tolerance: { type: 'number' },
          max_length: { type: 'number' },
          spacing: { type: 'number' },
          count: { type: 'integer', minimum: 1 },
          endpoints: { type: 'boolean' },
          min_branch: { type: 'number' },
          main_only: { type: 'boolean' },
          target_layer: { type: 'string', description: 'Layer for the result (buffer, points_along, centerline); a new layer by default.' },
        },
        required: ['operation'],
      },
    },
    confirm: (a, ctx: ToolContext) => {
      const n = targetCount(ctx.host, a);
      return confirmCount(n, ctx) ? tr('core.ai.confirm.geometry', { count: n }) : null;
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const op = str(a['operation']) as GeometryOp;
      if (!GEOMETRY_OPS.includes(op)) throw new ToolError(`Unknown operation. Operations: ${GEOMETRY_OPS.join(', ')}.`);
      const before = selectTarget(host, a).length;
      const targetLayerId = optLayer(host, a['target_layer']);
      const { value: refs, warning } = await withWarnings(host, (): FeatureRef[] => {
        switch (op) {
          case 'offset':
            return ed.offsetSelection({ distance: needNumber(a, 'distance', 'metres'), keepOriginal: a['keep_original'] === undefined ? true : bool(a['keep_original']) });
          case 'buffer': {
            const segments = num(a['segments']);
            return ed.bufferSelection({ distance: needNumber(a, 'distance', 'metres'), dissolve: bool(a['dissolve']), targetLayerId, ...(segments ? { segments } : {}) });
          }
          case 'orthogonalize':
            return ed.orthogonalizeSelection(num(a['max_deviation']) ?? 20);
          case 'move':
            return ed.moveSelectionBy({ distance: needNumber(a, 'distance', 'metres'), azimuth: needNumber(a, 'azimuth', 'degrees'), copy: bool(a['copy']) });
          case 'rotate':
          case 'scale':
            return transformSelection(host, a, op);
          case 'replace': {
            const sel = host.getSelection();
            if (sel.length !== 1) throw new ToolError(`replace changes exactly one feature; ${sel.length} are given.`);
            const layer = host.getLayer(sel[0]!.layerId)!;
            const geometry = parseGeometry(a['geometry'], 'geometry');
            if (!acceptsGeometry(layer.geometryKind, geometry)) throw new ToolError(`A ${geometry.type} does not fit layer "${layer.name}".`);
            return host.applyEdit({ label: tr('core.undo.aiReplace'), update: [{ ...sel[0]!, geometry }], node: true });
          }
          case 'simplify':
            return ed.simplifySelection({ tolerance: needNumber(a, 'tolerance', 'metres') });
          case 'densify':
            return ed.simplifySelection({ maxLength: needNumber(a, 'max_length', 'metres') });
          case 'points_along': {
            const spacing = num(a['spacing']);
            const count = num(a['count']);
            if (!spacing && !count) throw new ToolError('Give "spacing" (metres) or "count".');
            return ed.pointsAlongSelection({ ...(spacing ? { spacing } : { count: Math.round(count!) }), endpoints: a['endpoints'] === undefined ? true : bool(a['endpoints']), targetLayerId });
          }
          case 'centerline':
            return ed.centerlineSelection({ minBranch: num(a['min_branch']) ?? null, mainOnly: bool(a['main_only']), targetLayerId });
          case 'reverse':
          case 'merge':
            return ed.runCommand(op === 'reverse' ? 'reverse-line' : 'merge') ? host.getSelection() : [];
        }
      });
      if (!refs.length) throw new ToolError(warning || 'The operation produced nothing.');
      const layers = [...new Set(refs.map((r) => host.getLayer(r.layerId)?.name).filter(Boolean))];
      return { data: { operation: op, input: before, result: refs.length, result_layers: layers, result_ids: refs.slice(0, 50).map((r) => r.featureId) }, summary: tr('core.ai.sum.geometry', { count: refs.length }) };
    },
  },
  {
    spec: {
      name: 'copy_paste',
      description:
        'Copies the selected features (or those given with layer + ids/where/all) and pastes them, in the same place, as new features in "target_layer". Fields are matched by name; "mapping" maps target field → source field (null = empty) and "add_fields" adds source fields missing in the target. Without "target_layer" it only copies and returns the paste plan for the active layer.',
      parameters: {
        type: 'object',
        properties: {
          ...target(),
          target_layer: { type: 'string' },
          mapping: { type: 'object', additionalProperties: { type: ['string', 'null'] } },
          add_fields: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    confirm: (a, ctx) => {
      const n = targetCount(ctx.host, a);
      return a['target_layer'] !== undefined && confirmCount(n, ctx) ? tr('core.ai.confirm.paste', { count: n }) : null;
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      selectTarget(host, a);
      const copied = ed.copySelection();
      if (!copied) throw new ToolError('Nothing to copy.');
      const targetId = optLayer(host, a['target_layer']);
      const plan = ed.getPastePlan(targetId ?? host.getActiveLayerId());
      const planData = { target: plan.targetLayerName, will_paste: plan.count, rejected: plan.rejected, mapping: plan.mapping, unmatched_source_fields: plan.unmatchedSource, ...(plan.reason ? { problem: plan.reason } : {}) };
      if (!targetId) return { data: { copied, paste_plan: planData }, summary: tr('core.ai.sum.copied', { count: copied }) };
      if (plan.reason) throw new ToolError(plan.reason);
      const mapping = a['mapping'] && typeof a['mapping'] === 'object' ? { ...plan.mapping, ...(a['mapping'] as Record<string, string | null>) } : undefined;
      const refs = ed.paste({ targetLayerId: targetId, ...(mapping ? { mapping } : {}), addFields: strList(a['add_fields']) });
      return { data: { pasted: refs.length, rejected: plan.rejected, layer: plan.targetLayerName }, summary: tr('core.ai.sum.pasted', { count: refs.length, layer: plan.targetLayerName }) };
    },
  },
  {
    spec: {
      name: 'set_tool',
      description:
        'Activates an interactive tool so the USER draws or picks on the map (when they want to draw by hand; to draw yourself use create_features or create_shape). Drawing tools work on the active layer: pass "layer" to make it active first. "gps_start" turns on the device location and "gps_center" centres the map on it. Tell the user what to do next (e.g. "tap the map to add vertices, double-tap to finish").',
      parameters: { type: 'object', properties: { tool: { type: 'string', enum: [...Object.keys(INTERACTIVE), 'gps_start', 'gps_center'] }, layer: layerParam }, required: ['tool'] },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const name = str(a['tool']) ?? '';
      if (a['layer'] !== undefined) host.setActiveLayer(resolveLayer(host, a['layer']).id);
      if (name === 'gps_start' || name === 'gps_center') {
        if (name === 'gps_start') ed.startGps();
        else ed.centerOnGps();
        const g = ed.getGpsState();
        return { data: { status: g.status, ...(g.error ? { error: g.error } : {}), ...(g.fix ? { accuracy_m: Math.round(g.fix.accuracy) } : {}) }, summary: tr('core.ai.sum.gps') };
      }
      const id = INTERACTIVE[name];
      if (!id) throw new ToolError(`Unknown tool. Tools: ${Object.keys(INTERACTIVE).join(', ')}.`);
      const reason = ed.getToolUnavailableReason(id);
      if (reason) throw new ToolError(reason);
      ed.setTool(id);
      return { data: { tool: name, active_layer: host.getLayer(host.getActiveLayerId() ?? '')?.name ?? null }, summary: tr('core.ai.sum.tool', { tool: tr(`core.tool.${id}` as CoreKey) }) };
    },
  },
];

export const EDITING_TOOLS: readonly AssistantTool[] = tools;
