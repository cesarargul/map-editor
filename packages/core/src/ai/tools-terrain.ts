import { tr } from '../messages/index.js';
import { TERRAIN_FALLBACKS, type TerrainConfig, type TerrainFallback, type TerrainRow } from '../elevation/configs.js';
import type { JsonSchema } from './types.js';
import { asNumber, bool, needEditor, resolveLayer, str, ToolError, type AssistantHost, type AssistantTool } from './tool-kit.js';

/**
 * Herramientas de terreno para «Subir a cota»: configuraciones guardadas (capas de referencia con su
 * condición WHERE y si son líneas de rotura) y la prueba de una condición. El proceso se ejecuta con
 * `run_process` (`setzfromsurface`).
 */

const ROW_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    layer: { type: 'string', description: 'Layer name or id (it must be a 3D layer: its vertices give the heights).' },
    where: { type: 'string', description: 'SQL-like condition on the attributes to use only some features, e.g. "tipo = \'explanada\'". Empty = all.' },
    breaklines: { type: 'boolean', description: 'Its segments are forced as triangle edges (default true). Use false for scattered spot heights.' },
  },
  required: ['layer'],
};

/** Filas de terreno de un argumento (array o JSON); comprueba capas y condiciones. */
export function terrainRowsArg(host: AssistantHost, v: unknown): TerrainRow[] {
  let raw = v;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new ToolError('"rows" must be an array of {"layer", "where", "breaklines"}.');
    }
  }
  if (!Array.isArray(raw) || !raw.length) throw new ToolError('"rows" must be a non-empty array of {"layer", "where", "breaklines"}.');
  const ed = host.editor;
  return raw.map((r, i) => {
    if (!r || typeof r !== 'object') throw new ToolError(`Row ${i + 1} is not an object.`);
    const o = r as Record<string, unknown>;
    const layer = resolveLayer(host, o['layer'] ?? o['name']);
    if (!layer.source.hasZ) throw new ToolError(`Layer "${layer.name}" is 2D: it has no heights for the terrain.`);
    const where = str(o['where'])?.trim() ?? '';
    if (ed && where) {
      const c = ed.countWhere(layer.id, where);
      if ('error' in c) throw new ToolError(`Row ${i + 1} ("${layer.name}"): ${c.error}`);
    }
    return { layer: layer.name, ...(where ? { where } : {}), breaklines: o['breaklines'] === undefined ? true : bool(o['breaklines']) };
  });
}

const configOut = (c: TerrainConfig) => ({ name: c.name, rows: c.rows, max_edge_m: c.maxEdge, fallback: c.fallback });

export const TERRAIN_TOOLS: AssistantTool[] = [
  {
    spec: {
      name: 'list_terrain_configs',
      description: 'Lists the saved terrain configurations of "Set Z from surface" (process setzfromsurface): name, reference layers with their WHERE condition and breaklines flag, maximum triangle side and the DEM used where the triangulation does not reach.',
      parameters: { type: 'object', properties: {} },
    },
    run: (_a, { host }) => {
      const list = needEditor(host).getTerrainConfigs();
      return { data: { configs: list.map(configOut) }, summary: tr('core.ai.sum.terrainConfigs', { count: list.length }) };
    },
  },
  {
    spec: {
      name: 'test_where',
      description: 'Checks a WHERE condition on a layer and counts the features that match (to build terrain rows). Syntax: = <> < > <= >=, AND, OR, NOT, IN (...), LIKE/ILIKE with % and _, IS [NOT] NULL, BETWEEN; texts in single quotes; field names as they are, or in double quotes.',
      parameters: { type: 'object', properties: { layer: { type: 'string' }, where: { type: 'string' } }, required: ['layer', 'where'] },
    },
    run: (a, { host }) => {
      const layer = resolveLayer(host, a['layer']);
      const c = needEditor(host).countWhere(layer.id, str(a['where']) ?? '');
      if ('error' in c) throw new ToolError(c.error);
      return { data: { layer: layer.name, matched: c.matched, total: c.total }, summary: tr('core.ai.sum.testWhere', { layer: layer.name, count: c.matched, total: c.total }) };
    },
  },
  {
    spec: {
      name: 'save_terrain_config',
      description:
        'Creates or replaces a saved terrain configuration for "Set Z from surface": the 3D layers (and subsets by WHERE) whose vertices are triangulated into the ground surface. The user can then pick it by name in the process dialog, or you can run it with run_process (SURFACE "config", CONFIG = name). Check conditions with test_where first.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          previous_name: { type: 'string', description: 'To rename an existing configuration.' },
          rows: { type: 'array', items: ROW_SCHEMA },
          max_edge_m: { type: 'number', minimum: 0, description: 'Triangles with a longer side are dropped (metres; 0 = no limit, default).' },
          fallback: { type: 'string', enum: [...TERRAIN_FALLBACKS], description: 'Surface where the triangulation does not reach: none, dem (DEM files loaded by the user), ign5 / ign25 (Spanish IGN DEM, 5 m or 25 m) or global (world relief tiles). Default none.' },
        },
        required: ['name', 'rows'],
      },
    },
    confirm: (a, { host }) => {
      const name = str(a['name'])?.trim() ?? '';
      return host.editor?.getTerrainConfig(name) ? tr('core.ai.confirm.replaceTerrainConfig', { name }) : null;
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const name = str(a['name'])?.trim();
      if (!name) throw new ToolError('Missing "name".');
      const fb = (str(a['fallback']) ?? 'none') as TerrainFallback;
      if (!TERRAIN_FALLBACKS.includes(fb)) throw new ToolError(`"fallback" must be one of ${TERRAIN_FALLBACKS.join(', ')}.`);
      const prev = str(a['previous_name'])?.trim();
      if (prev && !ed.getTerrainConfig(prev)) throw new ToolError(`There is no configuration called "${prev}".`);
      const saved = ed.saveTerrainConfig({ name, rows: terrainRowsArg(host, a['rows']), maxEdge: Math.max(0, asNumber(a['max_edge_m']) ?? 0), fallback: fb }, prev);
      if (!saved) throw new ToolError('The configuration could not be saved.');
      return { data: { saved: configOut(saved) }, summary: tr('core.ai.sum.saveTerrainConfig', { name: saved.name }) };
    },
  },
  {
    spec: {
      name: 'delete_terrain_config',
      description: 'Deletes a saved terrain configuration.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
    confirm: (a) => tr('core.ai.confirm.deleteTerrainConfig', { name: str(a['name']) ?? '' }),
    run: (a, { host }) => {
      const name = str(a['name'])?.trim() ?? '';
      if (!needEditor(host).deleteTerrainConfig(name)) throw new ToolError(`There is no configuration called "${name}".`);
      return { data: { deleted: name }, summary: tr('core.ai.sum.deleteTerrainConfig', { name }) };
    },
  },
];
