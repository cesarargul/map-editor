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
  /** Tiene Z (las M se descartan al leer). */
  hasZ: boolean;
  /** Tiene M (al guardar se escribe M = 0 en las geometrías nuevas o modificadas). */
  hasM: boolean;
  /** Clave primaria de una sola columna, si la hay (necesaria para guardar). */
  primaryKey: string | null;
  /** La clave primaria tiene valor por defecto (serial, identity…): al insertar la genera la base de datos. */
  pkDefault: boolean;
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
  const r = await pool.query<{ schema: string; table: string; column: string; dims: number; srid: number; type: string; kind: string; pk: string | null; pkdef: boolean | null; description: string | null; cols: string[]; ncols: string }>(`
    SELECT g.f_table_schema AS schema, g.f_table_name AS table, g.f_geometry_column AS column,
           g.coord_dimension AS dims, g.srid, g.type, c.relkind AS kind,
           (SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indrelid = c.oid AND i.indisprimary AND array_length(i.indkey, 1) = 1) AS pk,
           (SELECT a.atthasdef OR a.attidentity <> '' FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indrelid = c.oid AND i.indisprimary AND array_length(i.indkey, 1) = 1) AS pkdef,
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
    hasM: x.dims === 4 || (x.dims === 3 && /M$/i.test(x.type)),
    primaryKey: x.pk,
    pkDefault: !!x.pkdef,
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

/** Geometría tal como se envía al editor: curvas a líneas, Z según la tabla (las M se descartan) y en WGS84. */
function readGeomSql(t: GeoTable, g: string): string {
  let geom = `CASE WHEN ST_HasArc(${g}) THEN ST_CurveToLine(${g}) ELSE ${g} END`;
  geom = t.hasZ ? `ST_Force3DZ(${geom})` : `ST_Force2D(${geom})`;
  if (t.srid > 0 && t.srid !== 4326) geom = `ST_Transform(${geom}, 4326)`;
  return geom;
}

/** Partes de la consulta de entidades (los identificadores salen del catálogo y se escapan). */
function itemsSql(t: GeoTable, q: ItemsQuery) {
  const g = `t.${ident(t.column)}`;
  const geom = readGeomSql(t, g);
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

/** Se puede guardar: tabla (no vista) con clave primaria de una columna. */
export const isEditable = (t: GeoTable) => !!t.primaryKey && (t.kind === 'r' || t.kind === 'p');

/** Entidad que llega para guardar: geometría GeoJSON en WGS84 y atributos por nombre de columna. */
export interface WriteFeature {
  id?: string | number | null;
  /** Versión leída (xmin): si la fila ha cambiado desde entonces, hay conflicto. */
  version?: string | null;
  geometry?: unknown;
  properties?: Record<string, unknown> | null;
}

export interface Transaction {
  insert: WriteFeature[];
  update: WriteFeature[];
  delete: WriteFeature[];
}

export interface TransactionResult {
  inserted: Array<{ id: string | number; version: string }>;
  updated: Array<{ id: string | number; version: string }>;
  deleted: number;
}

/** Error de una entidad concreta al guardar (para señalarla en el editor). */
export class WriteError extends Error {
  constructor(
    readonly op: 'insert' | 'update' | 'delete',
    readonly index: number,
    override readonly cause: unknown,
  ) {
    super(dbErrorMessage(cause, true).message);
  }
}

/** Filas que otro usuario ha cambiado o borrado desde que se leyeron. */
export class ConflictError extends Error {
  constructor(readonly conflicts: Array<{ op: 'update' | 'delete'; index: number; id: string | number; deleted: boolean }>) {
    super(`${conflicts.length === 1 ? 'Una entidad ha cambiado' : `${conflicts.length} entidades han cambiado`} en la base de datos desde que cargaste la capa.`);
  }
}

/** Expresión SQL de la geometría a guardar: de GeoJSON en WGS84 al SRID, dimensiones y tipo de la columna. */
function writeGeomSql(t: GeoTable, p: string): string {
  let g = `ST_SetSRID(ST_GeomFromGeoJSON(${p}::text), 4326)`;
  if (t.srid > 0 && t.srid !== 4326) g = `ST_Transform(${g}, ${t.srid})`;
  else if (t.srid === 0) g = `ST_SetSRID(${g}, 0)`;
  g = t.hasZ && t.hasM ? `ST_Force4D(${g})` : t.hasM ? `ST_Force3DM(${g})` : t.hasZ ? `ST_Force3DZ(${g})` : `ST_Force2D(${g})`;
  if (/^MULTI/i.test(t.type)) g = `ST_Multi(${g})`;
  return `CASE WHEN ${p}::text IS NULL THEN NULL ELSE ${g} END`;
}

/** Columnas de atributos que se escriben: las de la tabla presentes en la entidad (nunca la clave en una modificación). */
function writeColumns(t: GeoTable, props: Record<string, unknown>, withKey: boolean): string[] {
  return t.columns.filter((c) => c in props && (c !== t.primaryKey || withKey));
}

/**
 * Guarda altas, modificaciones y bajas en una sola transacción (todo o nada). Las modificaciones y
 * bajas comprueban la versión (xmin) leída: si otro usuario ha cambiado la fila, no se guarda nada.
 * Los valores se convierten al tipo de cada columna con `jsonb_populate_record`.
 */
export async function writeTransaction(pool: pg.Pool, t: GeoTable, tx: Transaction): Promise<TransactionResult> {
  const pk = ident(t.primaryKey!);
  const table = `${ident(t.schema)}.${ident(t.table)}`;
  const g = ident(t.column);
  const client = await pool.connect();
  const result: TransactionResult = { inserted: [], updated: [], deleted: 0 };
  const conflicts: ConflictError['conflicts'] = [];
  try {
    // El pool es de solo lectura por defecto: solo estas transacciones pueden escribir
    await client.query('BEGIN TRANSACTION READ WRITE');
    const run = async <R extends pg.QueryResultRow>(op: WriteError['op'], index: number, sql: string, params: unknown[]) => {
      try {
        return await client.query<R>(sql, params);
      } catch (err) {
        throw new WriteError(op, index, err);
      }
    };
    const missing = async (id: unknown) => !(await client.query(`SELECT 1 FROM ${table} WHERE ${pk} = ${param(1)}`, [id])).rowCount;

    for (const [i, f] of tx.delete.entries()) {
      const r = await run('delete', i, `DELETE FROM ${table} WHERE ${pk} = ${param(1)} AND (${param(2)}::text IS NULL OR xmin::text = ${param(2)})`, [f.id, f.version ?? null]);
      if (r.rowCount) result.deleted += r.rowCount;
      else conflicts.push({ op: 'delete', index: i, id: f.id!, deleted: await missing(f.id) });
    }
    for (const [i, f] of tx.update.entries()) {
      const props = f.properties ?? {};
      const cols = writeColumns(t, props, false);
      const params: unknown[] = [f.id, f.version ?? null];
      const sets: string[] = [];
      if (cols.length) {
        params.push(JSON.stringify(props));
        sets.push(`(${cols.map(ident).join(', ')}) = (SELECT ${cols.map((c) => `r.${ident(c)}`).join(', ')} FROM jsonb_populate_record(NULL::${table}, ${param(params.length)}) r)`);
      }
      if (f.geometry !== undefined) {
        params.push(f.geometry === null ? null : JSON.stringify(f.geometry));
        // Si la geometría es la que se leyó (solo han cambiado atributos), se conserva la guardada: sin
        // la pequeña deriva de reproyectar ida y vuelta, y con sus curvas o su M si las tenía
        const p = param(params.length);
        const same = `ST_AsGeoJSON(${readGeomSql(t, g)}, 9)::jsonb = ST_AsGeoJSON(ST_SetSRID(ST_GeomFromGeoJSON(${p}::text), 4326), 9)::jsonb`;
        sets.push(`${g} = CASE WHEN ${p}::text IS NOT NULL AND ${g} IS NOT NULL AND ${same} THEN ${g} ELSE ${writeGeomSql(t, p)} END`);
      }
      if (!sets.length) continue;
      const r = await run<{ id: string | number; version: string }>(
        'update',
        i,
        `UPDATE ${table} SET ${sets.join(', ')} WHERE ${pk} = ${param(1)} AND (${param(2)}::text IS NULL OR xmin::text = ${param(2)}) RETURNING ${pk} AS id, xmin::text AS version`,
        params,
      );
      if (r.rows[0]) result.updated.push(r.rows[0]);
      else conflicts.push({ op: 'update', index: i, id: f.id!, deleted: await missing(f.id) });
    }
    for (const [i, f] of tx.insert.entries()) {
      const props = f.properties ?? {};
      // Si la clave la genera la base de datos, se ignora la que traiga la entidad (p. ej. copiada de otra)
      const cols = writeColumns(t, props, !t.pkDefault).filter((c) => c !== t.primaryKey || (props[c] !== null && props[c] !== ''));
      const r = await run<{ id: string | number; version: string }>(
        'insert',
        i,
        `INSERT INTO ${table} (${[...cols.map(ident), g].join(', ')})
         SELECT ${[...cols.map((c) => `r.${ident(c)}`), writeGeomSql(t, param(1))].join(', ')} FROM jsonb_populate_record(NULL::${table}, ${param(2)}) r
         RETURNING ${pk} AS id, xmin::text AS version`,
        [f.geometry ? JSON.stringify(f.geometry) : null, JSON.stringify(props)],
      );
      result.inserted.push(r.rows[0]!);
    }
    if (conflicts.length) throw new ConflictError(conflicts);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Mensaje comprensible para los errores habituales de PostgreSQL. */
export function dbErrorMessage(err: unknown, writing = false): { status: number; message: string } {
  const e = err as { code?: string; message?: string; detail?: string; column?: string };
  switch (e.code) {
    case '28P01':
    case '28000':
      return { status: 401, message: 'Usuario o contraseña incorrectos.' };
    case '3D000':
      return { status: 404, message: 'La base de datos no existe.' };
    case '42501':
      return { status: 403, message: writing ? 'No tienes permiso para modificar esa tabla.' : 'No tienes permiso para leer esa tabla.' };
    case '25006':
      return { status: 403, message: 'La base de datos no admite cambios (es de solo lectura).' };
    case '23505':
      return { status: 409, message: `Valor repetido en un campo único${e.detail ? ` (${e.detail})` : ''}.` };
    case '23502':
      return { status: 400, message: `El campo «${e.column ?? '?'}» es obligatorio.` };
    case '23503':
      return { status: 409, message: `Referencia a un registro que no existe o que se está usando${e.detail ? ` (${e.detail})` : ''}.` };
    case '23514':
      return { status: 400, message: `Un valor no cumple las restricciones de la tabla${e.message ? ` (${e.message})` : ''}.` };
    case '22023':
      return { status: 400, message: /does not match column type/i.test(e.message ?? '') ? `La geometría no es del tipo de la columna (${e.message}).` : `Valor no válido: ${e.message ?? ''}` };
    case '22P02':
    case '22007':
    case '22008':
    case '22003':
      return { status: 400, message: `Valor no válido para el tipo del campo: ${e.message ?? ''}` };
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
