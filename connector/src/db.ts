import pg from 'pg';
import type { ConnectionDef } from './config.js';

/** Tabla o vista con geometría que el usuario puede leer. */
export interface GeoTable {
  /** Identificador de la colección: `esquema.tabla` (y `.columna` si la tabla tiene varias geometrías). */
  id: string;
  schema: string;
  table: string;
  column: string;
  /** Tipo de geometría declarado (LINESTRING, MULTIPOLYGON, GEOMETRY…). */
  type: string;
  srid: number;
  /** Tiene Z (las M se descartan). */
  hasZ: boolean;
  /** Clave primaria de una sola columna, si la hay (necesaria para guardar más adelante). */
  primaryKey: string | null;
  /** `r` tabla, `v` vista, `m` vista materializada, `p` tabla particionada, `f` tabla externa. */
  kind: string;
  description: string;
  /** Columnas que no son de geometría (los atributos). */
  columns: string[];
}

export interface ItemsQuery {
  bbox?: [number, number, number, number] | null;
  limit: number;
  offset: number;
}

const ident = (s: string) => pg.escapeIdentifier(s);
/** Marcador de parámetro de PostgreSQL ($1, $2…). */
const param = (n: number) => '$' + String(n);

/** Abre un pool de conexiones de solo lectura con las credenciales del usuario. */
export function openPool(c: ConnectionDef, user: string, password: string): pg.Pool {
  return new pg.Pool({
    host: c.host,
    port: c.port,
    database: c.database,
    user,
    password,
    max: 4,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 10_000,
    // Solo lectura y con límite de tiempo por consulta
    options: '-c default_transaction_read_only=on -c statement_timeout=60000',
    ...(c.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
    application_name: 'map-editor-pg',
  });
}

/** Versión de PostGIS (falla si la base de datos no lo tiene). */
export async function postgisVersion(pool: pg.Pool): Promise<string> {
  const r = await pool.query<{ v: string }>('SELECT postgis_lib_version() AS v');
  return r.rows[0]!.v;
}

/** Tablas y vistas con geometría que el usuario puede leer. */
export async function listTables(pool: pg.Pool): Promise<GeoTable[]> {
  const r = await pool.query<{ schema: string; table: string; column: string; dims: number; srid: number; type: string; kind: string; pk: string | null; description: string | null; cols: string[]; ncols: string }>(`
    SELECT g.f_table_schema AS schema, g.f_table_name AS table, g.f_geometry_column AS column,
           g.coord_dimension AS dims, g.srid, g.type, c.relkind AS kind,
           (SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indrelid = c.oid AND i.indisprimary AND array_length(i.indkey, 1) = 1) AS pk,
           obj_description(c.oid, 'pg_class') AS description,
           (SELECT coalesce(array_agg(a.attname::text ORDER BY a.attnum), '{}'::text[]) FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
               AND format_type(a.atttypid, NULL) NOT IN ('geometry', 'geography', 'raster')) AS cols,
           count(*) OVER (PARTITION BY g.f_table_schema, g.f_table_name) AS ncols
      FROM geometry_columns g
      JOIN pg_namespace n ON n.nspname = g.f_table_schema
      JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = g.f_table_name
     WHERE has_table_privilege(c.oid, 'SELECT')
     ORDER BY 1, 2, 3`);
  return r.rows.map((x) => ({
    id: `${x.schema}.${x.table}${Number(x.ncols) > 1 ? `.${x.column}` : ''}`,
    schema: x.schema,
    table: x.table,
    column: x.column,
    type: x.type,
    srid: x.srid,
    // coord_dimension 3 puede ser XYZ o XYM (tipo terminado en M); 4 es XYZM
    hasZ: x.dims === 4 || (x.dims === 3 && !/M$/i.test(x.type)),
    primaryKey: x.pk,
    kind: x.kind,
    description: x.description ?? '',
    columns: x.cols,
  }));
}

/** Extensión aproximada (de las estadísticas) en grados, o `null`. */
export async function estimatedExtent(pool: pg.Pool, t: GeoTable): Promise<[number, number, number, number] | null> {
  if (t.kind !== 'r' && t.kind !== 'p' && t.kind !== 'm') return null;
  try {
    const est = `ST_EstimatedExtent(${param(1)}, ${param(2)}, ${param(3)})::geometry`;
    const box = t.srid > 0 && t.srid !== 4326 ? `ST_Transform(ST_SetSRID(${est}, ${t.srid}), 4326)` : est;
    const r = await pool.query<{ w: number | null; s: number | null; e: number | null; n: number | null }>(`SELECT ST_XMin(b) w, ST_YMin(b) s, ST_XMax(b) e, ST_YMax(b) n FROM (SELECT ${box} AS b) x`, [t.schema, t.table, t.column]);
    const b = r.rows[0];
    return b && b.w !== null && b.s !== null && b.e !== null && b.n !== null ? [b.w, b.s, b.e, b.n] : null;
  } catch {
    return null;
  }
}

/** Partes de la consulta de entidades (los identificadores salen del catálogo y se escapan). */
function itemsSql(t: GeoTable, q: ItemsQuery) {
  const g = `t.${ident(t.column)}`;
  // Curvas a líneas, Z según la tabla (las M se descartan) y a WGS84
  let geom = `CASE WHEN ST_HasArc(${g}) THEN ST_CurveToLine(${g}) ELSE ${g} END`;
  geom = t.hasZ ? `ST_Force3DZ(${geom})` : `ST_Force2D(${geom})`;
  if (t.srid > 0 && t.srid !== 4326) geom = `ST_Transform(${geom}, 4326)`;
  const params: unknown[] = [];
  let where = 'TRUE';
  if (q.bbox) {
    params.push(...q.bbox);
    const env = `ST_MakeEnvelope(${param(1)}, ${param(2)}, ${param(3)}, ${param(4)}, 4326)`;
    const box = t.srid > 0 && t.srid !== 4326 ? `ST_Transform(${env}, ${t.srid})` : t.srid === 0 ? `ST_SetSRID(${env}, 0)` : env;
    where = `${g} && ${box}`;
  }
  const from = `${ident(t.schema)}.${ident(t.table)} t`;
  // Atributos sin las columnas de geometría (convertirlas a JSON fallaría con curvas y sería costoso)
  const props = t.columns.length ? `(SELECT to_jsonb(x) FROM (SELECT ${t.columns.map((c) => `t.${ident(c)}`).join(', ')}) x)` : `'{}'::jsonb`;
  const version = t.kind === 'r' || t.kind === 'p' ? 't.xmin::text' : 'NULL';
  const id = t.primaryKey ? `t.${ident(t.primaryKey)}` : 'NULL';
  const order = t.primaryKey ? `ORDER BY t.${ident(t.primaryKey)}` : '';
  return { geom, where, from, props, version, id, order, params };
}

/** Número de entidades (con el filtro de la caja). */
export async function countItems(pool: pg.Pool, t: GeoTable, q: ItemsQuery): Promise<number> {
  const s = itemsSql(t, q);
  const r = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${s.from} WHERE ${s.where}`, s.params);
  return Number(r.rows[0]!.n);
}

export interface Item {
  id: string | number | null;
  version: string | null;
  geometry: unknown;
  properties: Record<string, unknown>;
}

/** Entidades como GeoJSON en WGS84, ordenadas por la clave primaria (para paginar de forma estable). */
export async function readItems(pool: pg.Pool, t: GeoTable, q: ItemsQuery): Promise<Item[]> {
  const s = itemsSql(t, q);
  const n = s.params.length;
  const sql = `SELECT ${s.id} AS __id, ${s.version} AS __version, ST_AsGeoJSON(${s.geom}, 9)::json AS __geom, ${s.props} AS __props
                 FROM ${s.from} WHERE ${s.where} ${s.order} LIMIT ${param(n + 1)} OFFSET ${param(n + 2)}`;
  const r = await pool.query<{ __id: string | number | null; __version: string | null; __geom: unknown; __props: Record<string, unknown> }>(sql, [...s.params, q.limit, q.offset]);
  return r.rows.map((x) => ({ id: x.__id, version: x.__version, geometry: x.__geom, properties: x.__props }));
}

/** Mensaje comprensible para los errores habituales de PostgreSQL. */
export function dbErrorMessage(err: unknown): { status: number; message: string } {
  const e = err as { code?: string; message?: string };
  switch (e.code) {
    case '28P01':
    case '28000':
      return { status: 401, message: 'Usuario o contraseña incorrectos.' };
    case '3D000':
      return { status: 404, message: 'La base de datos no existe.' };
    case '42501':
      return { status: 403, message: 'No tienes permiso para leer esa tabla.' };
    case '42883':
      return { status: 400, message: 'La base de datos no tiene PostGIS instalado.' };
    case '57014':
      return { status: 504, message: 'La consulta ha tardado demasiado.' };
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
      return { status: 502, message: `No se puede conectar con el servidor de base de datos (${e.code}).` };
    default:
      return { status: 500, message: e.message ?? String(err) };
  }
}
