import type { Geometry } from 'geojson';
import type { FieldDef, GeometryKind, LayerInfo } from '../types.js';
import { family } from './merge.js';
import { tr } from '../messages/index.js';

/** Entidades copiadas (copia independiente de las originales). */
export interface ClipboardData {
  /** Capa de origen (si se copió de varias, la primera) y su nombre. */
  sourceLayerId: string;
  sourceLayerName: string;
  /** Campos de las capas de origen (unión por nombre). */
  fields: FieldDef[];
  features: Array<{ geometry: Geometry; properties: Record<string, unknown> }>;
}

/** Qué pasará al pegar en una capa. */
export interface PastePlan {
  targetLayerId: string | null;
  targetLayerName: string;
  /** Motivo por el que no se puede pegar (o `null`). */
  reason: string | null;
  /** Entidades que se pegarán y las que no (geometría incompatible con la capa). */
  count: number;
  rejected: number;
  sourceFields: FieldDef[];
  targetFields: FieldDef[];
  /** Campo de destino → campo de origen del que toma el valor (`null`: vacío). Emparejados por nombre. */
  mapping: Record<string, string | null>;
  /** Campos de origen sin campo de destino (sus valores se perderían salvo que se añadan a la capa). */
  unmatchedSource: string[];
  /** Hay campos que no se emparejan: conviene preguntar al usuario. */
  needsMapping: boolean;
}

/** Nombre comparable: sin mayúsculas, tildes, espacios ni guiones bajos. */
export const foldName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

const FAMILY_OF_KIND: Record<Exclude<GeometryKind, 'Mixed'>, ReturnType<typeof family>> = { Point: 'point', LineString: 'line', Polygon: 'polygon' };
const FAMILY_KIND = { point: 'Point', line: 'LineString', polygon: 'Polygon' } as const;

/** La capa admite esta geometría (las mixtas admiten todas). */
export function acceptsGeometry(kind: GeometryKind, g: Geometry): boolean {
  return kind === 'Mixed' || FAMILY_OF_KIND[kind] === family(g);
}

/** Planifica el pegado del portapapeles en una capa. */
export function planPaste(clip: ClipboardData | null, target: LayerInfo | null): PastePlan {
  const base: PastePlan = {
    targetLayerId: target?.id ?? null,
    targetLayerName: target?.name ?? '',
    reason: null,
    count: 0,
    rejected: 0,
    sourceFields: clip?.fields ?? [],
    targetFields: target?.fields ?? [],
    mapping: {},
    unmatchedSource: [],
    needsMapping: false,
  };
  if (!clip || !clip.features.length) return { ...base, reason: tr('core.paste.empty') };
  if (!target) return { ...base, reason: tr('core.paste.noTarget') };
  if (!target.editable || !target.visible) return { ...base, reason: tr('core.layer.lockedOrHidden', { layer: target.name }) };
  const count = clip.features.filter((f) => acceptsGeometry(target.geometryKind, f.geometry)).length;
  const rejected = clip.features.length - count;
  if (!count) {
    const kinds = [...new Set(clip.features.map((f) => tr(`core.kind.${FAMILY_KIND[family(f.geometry)!]}`)))].join(tr('core.and'));
    return { ...base, rejected, reason: tr('core.paste.wrongKind', { kinds, layer: target.name }) };
  }
  const bySource = new Map(clip.fields.map((f) => [foldName(f.name), f.name]));
  const mapping: Record<string, string | null> = {};
  for (const t of target.fields) mapping[t.name] = bySource.get(foldName(t.name)) ?? null;
  const used = new Set(Object.values(mapping).filter(Boolean));
  const unmatchedSource = clip.fields.map((f) => f.name).filter((n) => !used.has(n));
  return { ...base, count, rejected, mapping, unmatchedSource, needsMapping: unmatchedSource.length > 0 };
}

/** Atributos de una entidad pegada: los campos de destino según `mapping` y los campos añadidos con su mismo nombre. */
export function mapProperties(props: Record<string, unknown>, mapping: Record<string, string | null>, added: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [target, source] of Object.entries(mapping)) if (source && source in props) out[target] = props[source];
  for (const name of added) if (name in props) out[name] = props[name];
  return out;
}
