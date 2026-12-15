import type { Geometry, Position } from 'geojson';
import { searchCatalog } from '../catalog.js';
import { pointInRing } from '../geom/coords.js';
import { tr } from '../messages/index.js';
import { flattenWmsLayers } from '../wms/capabilities.js';
import { wmsDefaultFormat, wmsLayerDef, wmtsLayerDef } from '../wms/layer-def.js';
import { asNumber, bool, findByName, liveFeatures, needEditor, num, pointArg, pointParams, round, str, strList, ToolError, withWarnings, type AssistantEditor, type AssistantHost, type AssistantTool } from './tool-kit.js';

/** Herramientas de servicios y navegación: catálogo, WMS/WMTS, OGC API Features, capas de imagen, mapa base, escala, lugares, información de un punto y Catastro. */

const MAX_LIST = 100;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Capa de imagen por id o título. */
function resolveImage(ed: AssistantEditor, ref: unknown) {
  const list = ed.getRasterLayers();
  const r = findByName(list, ref, (x) => x.id, (x) => x.title);
  if (!r) throw new ToolError(`Image layer not found: "${str(ref) ?? ''}". Image layers: ${list.map((x) => `"${x.title}" (id ${x.id})`).join(', ') || 'none'}.`);
  return r;
}

/** Metros entre dos posiciones cercanas (aproximación plana, suficiente para «cerca de»). */
function metres(a: Position, b: Position): number {
  const k = Math.cos(((a[1]! + b[1]!) / 2) * (Math.PI / 180));
  const dx = (a[0]! - b[0]!) * k * 111320;
  const dy = (a[1]! - b[1]!) * 110574;
  return Math.hypot(dx, dy);
}

function distToSegment(p: Position, a: Position, b: Position): number {
  const k = Math.cos(p[1]! * (Math.PI / 180));
  const ax = (a[0]! - p[0]!) * k, ay = a[1]! - p[1]!;
  const bx = (b[0]! - p[0]!) * k, by = b[1]! - p[1]!;
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
  return metres([p[0]!, p[1]!], [p[0]! + (ax + t * dx) / k, p[1]! + ay + t * dy]);
}

/** Distancia (m) de un punto a una geometría; 0 si está dentro de un polígono. */
function distanceTo(g: Geometry, p: Position): number {
  switch (g.type) {
    case 'Point':
      return metres(p, g.coordinates);
    case 'MultiPoint':
      return Math.min(...g.coordinates.map((c) => metres(p, c)));
    case 'LineString':
      return lineDist(g.coordinates, p);
    case 'MultiLineString':
      return Math.min(...g.coordinates.map((l) => lineDist(l, p)));
    case 'Polygon':
      return polyDist(g.coordinates, p);
    case 'MultiPolygon':
      return Math.min(...g.coordinates.map((poly) => polyDist(poly, p)));
    case 'GeometryCollection':
      return Math.min(...g.geometries.map((x) => distanceTo(x, p)));
  }
}
const lineDist = (line: Position[], p: Position) => (line.length === 1 ? metres(p, line[0]!) : Math.min(...line.slice(1).map((b, i) => distToSegment(p, line[i]!, b))));
function polyDist(rings: Position[][], p: Position): number {
  if (rings[0] && pointInRing(p, rings[0]) && !rings.slice(1).some((h) => pointInRing(p, h))) return 0;
  return Math.min(...rings.map((r) => lineDist(r, p)));
}

/** Entidades visibles en un punto (o a menos de `tolerance` metros). */
function vectorAt(host: AssistantHost, p: Position, tolerance: number) {
  const out: Array<{ layer: string; id: string; distance_m: number; attributes: Record<string, unknown> }> = [];
  for (const l of host.getLayers()) {
    if (!l.visible) continue;
    for (const f of liveFeatures(host, l.id)) {
      if (!f.geometry) continue;
      const d = distanceTo(f.geometry, p);
      if (d <= tolerance) out.push({ layer: l.name, id: f.id, distance_m: round(d, 1), attributes: f.properties });
    }
  }
  return out.sort((a, b) => a.distance_m - b.distance_m).slice(0, 20);
}

const tools: AssistantTool[] = [
  {
    spec: {
      name: 'search_catalog',
      description: 'Searches the catalogue of public WMS/WMTS map services (Spanish agencies: orthophotos, cadastre, land cover, geology, planning, hydrography, protected areas…) by words. Returns matching layers with their service URL; add one with add_service.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Words to find, e.g. "ortofoto", "catastro", "red natura asturias".' }, kind: { type: 'string', enum: ['wms', 'wmts'] }, limit: { type: 'integer', minimum: 1, maximum: 30 } },
        required: ['query'],
      },
    },
    run: async (a, { host }) => {
      if (!host.catalog) throw new ToolError('The service catalogue is not available here.');
      const q = str(a['query'])?.trim();
      if (!q) throw new ToolError('Missing "query".');
      let catalog;
      try {
        catalog = await host.catalog();
      } catch (err) {
        throw new ToolError(`The catalogue could not be downloaded: ${errText(err)}`);
      }
      const kind = str(a['kind']);
      const limit = Math.min(30, Math.max(1, Math.floor(asNumber(a['limit']) ?? 10)));
      const { hits, total } = searchCatalog(catalog, q, { kind: kind === 'wms' || kind === 'wmts' ? kind : null, limit });
      const rows = hits.map((h) => ({ kind: h.service.kind, url: h.service.url, service: h.service.title, organism: h.service.organism, ...(h.layer ? { layer: h.layer.name, title: h.layer.title } : { layers: h.service.layers.length }), ...(h.service.error ? { failing: true } : {}) }));
      return { data: { total, results: rows }, summary: tr('core.ai.sum.catalog', { count: total }) };
    },
  },
  {
    spec: {
      name: 'add_service',
      description:
        'Connects to a map service by URL. kind "wms" or "wmts" adds image layers; "ogc" (OGC API Features) loads vector collections as editable layers. Without "layers" it lists what the service offers (filter with "filter"); with "layers" (WMS layer names, WMTS identifiers or OGC collection ids) it adds them. OGC collections load the features of the current view by default (extent "all" for everything, up to "max").',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['wms', 'wmts', 'ogc'] },
          url: { type: 'string' },
          layers: { type: 'array', items: { type: 'string' } },
          filter: { type: 'string', description: 'List only layers whose name or title contains this.' },
          extent: { type: 'string', enum: ['view', 'all'], description: 'ogc: features of the view (default) or all.' },
          max: { type: 'integer', minimum: 1, maximum: 50000, description: 'ogc: most features to load (default 10000).' },
        },
        required: ['kind', 'url'],
      },
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const url = str(a['url'])?.trim();
      if (!url) throw new ToolError('Missing "url".');
      const kind = str(a['kind']);
      const wanted = strList(a['layers']);
      const filter = (str(a['filter']) ?? '').toLowerCase();
      const match = (name: string, title: string) => !filter || name.toLowerCase().includes(filter) || title.toLowerCase().includes(filter);
      const pick = <T>(items: T[], name: (x: T) => string, title: (x: T) => string) =>
        wanted.map((w) => {
          const found = findByName(items, w, name, title);
          if (!found) throw new ToolError(`"${w}" is not in the service. Call add_service without "layers" to list them.`);
          return found;
        });
      try {
        if (kind === 'wms') {
          const { capabilities: c, useProxy } = await ed.connectWms(url);
          const layers = flattenWmsLayers(c.layers).map((x) => x.layer).filter((l) => l.name);
          if (!wanted.length) {
            const list = layers.filter((l) => match(l.name!, l.title));
            return { data: { service: c.title, total: list.length, layers: list.slice(0, MAX_LIST).map((l) => ({ name: l.name, title: l.title, ...(l.queryable ? { queryable: true } : {}) })) }, summary: tr('core.ai.sum.serviceLayers', { service: c.title, count: list.length }) };
          }
          const added: string[] = [];
          const format = wmsDefaultFormat(c);
          for (const l of pick(layers, (x) => x.name!, (x) => x.title)) {
            const def = wmsLayerDef(c, l, { url, format, useProxy });
            if (!def) throw new ToolError(`"${l.title}" cannot be shown on this map (no Web Mercator).`);
            added.push(ed.addWmsLayer(def).title);
          }
          return { data: { added }, summary: tr('core.ai.sum.imagesAdded', { count: added.length }) };
        }
        if (kind === 'wmts') {
          const { capabilities: c, useProxy } = await ed.connectWmts(url);
          if (!wanted.length) {
            const list = c.layers.filter((l) => match(l.identifier, l.title));
            return { data: { service: c.title, total: list.length, layers: list.slice(0, MAX_LIST).map((l) => ({ name: l.identifier, title: l.title })) }, summary: tr('core.ai.sum.serviceLayers', { service: c.title, count: list.length }) };
          }
          const added: string[] = [];
          for (const l of pick(c.layers, (x) => x.identifier, (x) => x.title)) {
            const def = wmtsLayerDef(c, l, { url, useProxy });
            if (!def) throw new ToolError(`"${l.title}" cannot be shown on this map (no Web Mercator grid).`);
            added.push(ed.addWmtsLayer(def).title);
          }
          return { data: { added }, summary: tr('core.ai.sum.imagesAdded', { count: added.length }) };
        }
        if (kind === 'ogc') {
          const { service, useProxy } = await ed.connectOgcFeatures(url);
          if (!wanted.length) {
            const list = service.collections.filter((c) => match(c.id, c.title));
            return { data: { service: service.title, total: list.length, collections: list.slice(0, MAX_LIST).map((c) => ({ id: c.id, title: c.title, ...(c.transactionUrl ? { editable_at_source: true } : {}) })) }, summary: tr('core.ai.sum.serviceLayers', { service: service.title, count: list.length }) };
          }
          const loaded: Array<{ id: string; name: string; features: number }> = [];
          for (const c of pick(service.collections, (x) => x.id, (x) => x.title)) {
            const max = num(a['max']);
            const { value: layer, warning } = await withWarnings(host, () => ed.loadOgcCollection(service, c, { useProxy, bbox: str(a['extent']) === 'all' ? null : 'view', ...(max ? { max: Math.round(max) } : {}) }));
            if (!layer) throw new ToolError(warning || `"${c.title}" has no features here.`);
            loaded.push({ id: layer.id, name: layer.name, features: liveFeatures(host, layer.id).length });
          }
          return { data: { created_layers: loaded }, summary: tr('core.ai.sum.layersLoaded', { count: loaded.length }) };
        }
      } catch (err) {
        if (err instanceof ToolError) throw err;
        throw new ToolError(`The service did not answer: ${errText(err)}`);
      }
      throw new ToolError('kind must be wms, wmts or ogc.');
    },
  },
  {
    spec: {
      name: 'image_layers',
      description: 'Changes an image layer (WMS/WMTS): opacity (0-1), move up/down (drawn on top of or below other images), rename, zoom to its extent or remove it from the map. Show or hide it with set_layer_visibility.',
      parameters: {
        type: 'object',
        properties: {
          layer: { type: 'string', description: 'Image layer id or title (see get_map_state).' },
          action: { type: 'string', enum: ['opacity', 'move_up', 'move_down', 'rename', 'zoom', 'remove'] },
          opacity: { type: 'number', minimum: 0, maximum: 1 },
          name: { type: 'string' },
        },
        required: ['layer', 'action'],
      },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      const r = resolveImage(ed, a['layer']);
      switch (str(a['action'])) {
        case 'opacity': {
          const o = num(a['opacity']);
          if (o === undefined || o < 0 || o > 1) throw new ToolError('"opacity" goes from 0 to 1.');
          ed.updateRasterLayer(r.id, { opacity: o });
          return { data: { layer: r.title, opacity: o, before: r.opacity }, summary: tr('core.ai.sum.opacity', { layer: r.title, value: String(Math.round(o * 100)) }) };
        }
        case 'move_up':
        case 'move_down':
          ed.moveRasterLayer(r.id, str(a['action']) === 'move_up' ? 1 : -1);
          return { data: { order: ed.getRasterLayers().map((x) => x.title) }, summary: tr('core.ai.sum.moved', { layer: r.title }) };
        case 'rename': {
          const name = str(a['name'])?.trim();
          if (!name) throw new ToolError('Missing "name".');
          ed.updateRasterLayer(r.id, { title: name });
          return { data: { renamed: r.title, to: name }, summary: tr('core.ai.sum.renamed', { layer: r.title, name }) };
        }
        case 'zoom':
          ed.zoomToRasterLayer(r.id);
          return { data: { layer: r.title }, summary: tr('core.ai.sum.zoom') };
        case 'remove':
          ed.removeRasterLayer(r.id);
          return { data: { removed: r.title }, summary: tr('core.ai.sum.layerDeleted', { layer: r.title }) };
        default:
          throw new ToolError('Unknown action.');
      }
    },
  },
  {
    spec: {
      name: 'map_view',
      description: 'The map itself: "basemap" changes the background map (without "basemap" it lists them), "scale" zooms to a scale (denominator: 5000 = 1:5,000), "lock_scale" fixes the scale (the user can only pan; uses "scale" or the current one) and "unlock_scale" frees it.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['basemap', 'scale', 'lock_scale', 'unlock_scale'] }, basemap: { type: 'string', description: 'Basemap id or name.' }, scale: { type: 'number', minimum: 1 } },
        required: ['action'],
      },
    },
    run: (a, { host }) => {
      const ed = needEditor(host);
      switch (str(a['action'])) {
        case 'basemap': {
          const list = ed.basemaps.map((b) => ({ id: b.id, name: b.name, group: b.group }));
          if (a['basemap'] === undefined) return { data: { current: ed.getBasemap(), basemaps: list }, summary: tr('core.ai.sum.basemaps', { count: list.length }) };
          const b = findByName(list, a['basemap'], (x) => x.id, (x) => x.name);
          if (!b) throw new ToolError(`Unknown basemap. Basemaps: ${list.map((x) => `"${x.name}" (${x.id})`).join(', ')}.`);
          ed.setBasemap(b.id);
          return { data: { basemap: b.id }, summary: tr('core.ai.sum.basemap', { name: b.name }) };
        }
        case 'scale': {
          const s = num(a['scale']);
          if (!s || s <= 0) throw new ToolError('Give "scale" as a denominator, e.g. 5000.');
          ed.zoomToScale(s);
          return { data: { scale: Math.round(s) }, summary: tr('core.ai.sum.scale', { scale: Math.round(s).toLocaleString() }) };
        }
        case 'lock_scale': {
          const s = num(a['scale']);
          ed.setScaleLock(s && s > 0 ? s : true);
          return { data: { locked: ed.getScaleLock() }, summary: tr('core.ai.sum.scaleLocked', { scale: (ed.getScaleLock() ?? 0).toLocaleString() }) };
        }
        case 'unlock_scale':
          ed.setScaleLock(null);
          return { data: { locked: null }, summary: tr('core.ai.sum.scaleUnlocked') };
        default:
          throw new ToolError('Unknown action.');
      }
    },
  },
  {
    spec: {
      name: 'search_place',
      description: 'Finds a place (address, town, street, mountain, coordinates or Spanish cadastral reference), moves the map there and marks it. Returns the candidates; "pick" chooses another one (0 = first). With add_point=true the place is also added as a point to the active layer (it must be a point layer).',
      parameters: { type: 'object', properties: { query: { type: 'string' }, pick: { type: 'integer', minimum: 0 }, add_point: { type: 'boolean' } }, required: ['query'] },
    },
    run: async (a, { host, signal }) => {
      const ed = needEditor(host);
      const q = str(a['query'])?.trim();
      if (!q) throw new ToolError('Missing "query".');
      const res = await ed.searchPlaces(q, { complete: true, ...(signal ? { signal } : {}) });
      if (!res.results.length) throw new ToolError(res.errors.length ? `Search failed: ${res.errors.map((e) => e.message).join('; ')}` : `Nothing found for "${q}".`);
      const i = Math.min(res.results.length - 1, Math.max(0, Math.floor(asNumber(a['pick']) ?? 0)));
      const shown = await ed.showSearchResult(res.results[i]!);
      if (!shown) throw new ToolError('The place could not be located on the map.');
      let added: string | null = null;
      if (bool(a['add_point'])) {
        const { value: ref, warning } = await withWarnings(host, () => ed.addSearchResultAsPoint());
        if (!ref) throw new ToolError(warning || 'The point could not be added: make a point layer active first.');
        added = ref.featureId;
      }
      return {
        data: {
          shown: { name: shown.name, type: shown.type, detail: shown.detail, point: shown.point?.map((n) => round(n, 6)) },
          candidates: res.results.slice(0, 8).map((r, k) => ({ pick: k, name: r.name, type: r.type, detail: r.detail })),
          ...(added ? { added_point: added } : {}),
        },
        summary: tr('core.ai.sum.place', { name: shown.name }),
      };
    },
  },
  {
    spec: {
      name: 'point_info',
      description: 'Information at a point: the visible vector features there (within "tolerance" metres, default 5), what the queryable image layers (WMS/WMTS GetFeatureInfo) say there, and optionally the Spanish cadastre parcel (cadastre=true).',
      parameters: { type: 'object', properties: { ...pointParams, tolerance: { type: 'number', minimum: 0, maximum: 1000 }, cadastre: { type: 'boolean' } }, required: ['lng', 'lat'] },
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      const p = pointArg(a);
      const tol = num(a['tolerance']) ?? 5;
      const vector = vectorAt(host, p, tol);
      const images = (await ed.identify(p)).map((r) => ({
        layer: r.title,
        ...(r.error ? { error: r.error } : r.empty ? { empty: true } : {}),
        ...(r.features ? { features: r.features.slice(0, 10).map((f) => f.properties) } : {}),
        ...(r.text && !r.features ? { text: r.text.slice(0, 2000) } : {}),
        ...(r.html && !r.features && !r.text ? { text: r.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000) } : {}),
      }));
      const cad = bool(a['cadastre']) ? await ed.catastroAt(p) : null;
      return {
        data: {
          point: p,
          features: vector,
          image_layers: images,
          ...(cad ? { cadastre: { parcels: cad.candidates, ...(cad.property ? { property: cad.property } : {}), ...(cad.errors.length ? { errors: cad.errors } : {}) } } : {}),
        },
        summary: tr('core.ai.sum.pointInfo', { count: vector.length }),
      };
    },
  },
  {
    spec: {
      name: 'load_cadastre_parcel',
      description: 'Loads a Spanish cadastre parcel (its polygon and reference) into the layer "Parcelas catastrales", selects it and zooms to it. Give the cadastral reference (14 or 20 characters) or a point.',
      parameters: { type: 'object', properties: { reference: { type: 'string' }, ...pointParams } },
    },
    run: async (a, { host }) => {
      const ed = needEditor(host);
      let rc = str(a['reference'])?.replace(/\s+/g, '').toUpperCase();
      if (!rc) {
        const info = await ed.catastroAt(pointArg(a));
        rc = info.candidates[0]?.rc;
        if (!rc) throw new ToolError(info.errors.join('; ') || 'There is no parcel at that point.');
      }
      const { value: ref, warning } = await withWarnings(host, () => ed.loadCatastroParcel(rc!));
      if (!ref) throw new ToolError(warning || `Parcel ${rc} not found.`);
      return { data: { reference: rc.slice(0, 14), layer: host.getLayer(ref.layerId)?.name, feature: ref.featureId }, summary: tr('core.ai.sum.parcel', { rc: rc.slice(0, 14) }) };
    },
  },
];

export const SERVICE_TOOLS: readonly AssistantTool[] = tools;
