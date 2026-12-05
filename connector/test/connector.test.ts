import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalStore, parseArgs, type ConnectorOptions } from '../src/config.js';
import { Connector } from '../src/server.js';

/**
 * Pruebas contra un PostgreSQL con PostGIS real. Se configuran con MAP_EDITOR_PG_TEST
 * (p. ej. postgres://postgres:clave@127.0.0.1:5432/postgres); sin ella se saltan.
 */
const DB = process.env['MAP_EDITOR_PG_TEST'];
const ORIGIN = 'http://localhost:4173';

describe('opciones de la línea de órdenes', () => {
  it('modo personal por defecto en 127.0.0.1:47800; modo equipo en todas las interfaces', () => {
    const p = parseArgs([], {}) as ConnectorOptions;
    expect(p).toMatchObject({ mode: 'personal', host: '127.0.0.1', port: 47800 });
    const e = parseArgs(['--equipo', '--puerto', '8080', '--origen', 'https://mi.web'], {}) as ConnectorOptions;
    expect(e).toMatchObject({ mode: 'equipo', host: '0.0.0.0', port: 8080, dataDir: null });
    expect(e.origins).toContain('https://mi.web');
    expect('help' in (parseArgs(['--nada'], {}) as object)).toBe(true);
  });
});

describe.skipIf(!DB)('conector PostGIS (con base de datos)', () => {
  let server: Server;
  let base = '';
  let connector: Connector;
  let admin: pg.Client;
  const dbUrl = new URL(DB ?? 'postgres://x@localhost/x');

  const req = async (path: string, init: RequestInit & { token?: string; origin?: string | null } = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (init.origin !== null) headers['Origin'] = init.origin ?? ORIGIN;
    if (init.token) headers['X-Pair-Token'] = init.token;
    const res = await fetch(base + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, any>) : null };
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: DB });
    await admin.connect();
    await admin.query(`
      CREATE EXTENSION IF NOT EXISTS postgis;
      DROP SCHEMA IF EXISTS mepg_red CASCADE;
      DROP TABLE IF EXISTS public.mepg_parcelas, public.mepg_arcos, public.mepg_zonas CASCADE;
      DROP ROLE IF EXISTS mepg_lector;
      CREATE SCHEMA mepg_red;
      CREATE TABLE mepg_red.tuberias (id serial PRIMARY KEY, codigo text, diametro integer, instalada date, geom geometry(LineStringZ, 25830));
      INSERT INTO mepg_red.tuberias (codigo, diametro, instalada, geom) VALUES
        ('T-001', 300, '2010-05-01', ST_GeomFromText('LINESTRING Z (440000 4474000 650, 440200 4474000 650, 440200 4474150 649.5)', 25830)),
        ('T-002', 160, NULL, ST_GeomFromText('LINESTRING Z (440200 4474000 650, 440350 4474000 650.2)', 25830)),
        ('T-003', 110, NULL, ST_GeomFromText('LINESTRING Z (450000 4480000 600, 450100 4480000 600)', 25830));
      COMMENT ON TABLE mepg_red.tuberias IS 'Red de abastecimiento';
      CREATE TABLE public.mepg_parcelas (refcat text, superficie numeric, datos jsonb, geom geometry(MultiPolygon, 4326));
      INSERT INTO public.mepg_parcelas VALUES ('9872023VH5797S', 6400.5, '{"uso":"residencial"}', ST_Multi(ST_Transform(ST_GeomFromText('POLYGON((440010 4474010, 440090 4474010, 440090 4474090, 440010 4474090, 440010 4474010))', 25830), 4326)));
      CREATE TABLE public.mepg_arcos (id integer PRIMARY KEY, geom geometry(CircularString, 25830));
      INSERT INTO public.mepg_arcos VALUES (1, ST_GeomFromText('CIRCULARSTRING(440000 4474000, 440050 4474050, 440100 4474000)', 25830));
      CREATE TABLE public.mepg_zonas (gid integer PRIMARY KEY, nombre text NOT NULL, geom geometry(MultiPolygon, 4326));
      CREATE VIEW mepg_red.grandes AS SELECT * FROM mepg_red.tuberias WHERE diametro > 200;
      CREATE ROLE mepg_lector LOGIN PASSWORD 'lector';
      GRANT USAGE ON SCHEMA mepg_red TO mepg_lector;
      GRANT SELECT ON mepg_red.tuberias TO mepg_lector;
      ANALYZE mepg_red.tuberias;
    `);
    const options: ConnectorOptions = { mode: 'personal', host: '127.0.0.1', port: 0, origins: [ORIGIN], connections: [], dataDir: null };
    connector = new Connector(options, new LocalStore(null));
    server = createServer(connector.handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await connector?.close();
    server?.close();
    await admin?.query('DROP SCHEMA IF EXISTS mepg_red CASCADE; DROP TABLE IF EXISTS public.mepg_parcelas, public.mepg_arcos, public.mepg_zonas; DROP ROLE IF EXISTS mepg_lector;');
    await admin?.end();
  });

  let token = '';
  let ogc = '';

  it('estado sin emparejar, orígenes y permiso de red privada', async () => {
    const s = await req('/estado');
    expect(s.body).toMatchObject({ app: 'map-editor-pg', mode: 'personal', paired: false });
    expect(s.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const pre = await fetch(base + '/estado', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Private-Network': 'true' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-private-network')).toBe('true');
    expect((await req('/estado', { origin: 'https://malvada.example' })).status).toBe(403);
  });

  it('emparejamiento: sin token no hay conexiones; con el código correcto, sí', async () => {
    expect((await req('/conexiones')).status).toBe(401);
    expect((await req('/emparejar', { method: 'POST', body: JSON.stringify({ codigo: '000000x' }) })).status).toBe(403);
    const p = await req('/emparejar', { method: 'POST', body: JSON.stringify({ codigo: connector.pairingCode }) });
    expect(p.status).toBe(200);
    token = p.body!['token'];
    expect((await req('/estado', { token })).body).toMatchObject({ paired: true });
  });

  it('añadir una conexión e iniciar sesión (y errores claros)', async () => {
    const c = await req('/conexiones', { method: 'POST', token, body: JSON.stringify({ nombre: 'Pruebas', host: dbUrl.hostname, puerto: Number(dbUrl.port || 5432), baseDeDatos: dbUrl.pathname.slice(1) }) });
    expect(c.status).toBe(201);
    const id = c.body!['id'];
    expect((await req('/conexiones', { token })).body!['conexiones']).toHaveLength(1);
    const bad = await req(`/conexiones/${id}/sesion`, { method: 'POST', token, body: JSON.stringify({ usuario: dbUrl.username, contrasena: 'mala' }) });
    expect(bad.status).toBe(401);
    expect(bad.body!['error']).toContain('contraseña incorrectos');
    const ok = await req(`/conexiones/${id}/sesion`, { method: 'POST', token, body: JSON.stringify({ usuario: decodeURIComponent(dbUrl.username), contrasena: decodeURIComponent(dbUrl.password) }) });
    expect(ok.status).toBe(201);
    expect(ok.body!['postgis']).toMatch(/^\d/);
    ogc = ok.body!['ogc'];
    expect(ogc).toContain('/ogc/');
  });

  it('OGC API Features: colecciones con CRS de almacenamiento, clave primaria y si se podrá guardar', async () => {
    const path = new URL(ogc).pathname;
    const landing = await req(path, { origin: null });
    expect(landing.body!['links'].some((l: { rel: string }) => l.rel === 'data')).toBe(true);
    const cols = (await req(`${path}/collections`)).body!['collections'] as Array<Record<string, any>>;
    const byId = Object.fromEntries(cols.map((c) => [c['id'], c]));
    expect(byId['mepg_red.tuberias']).toMatchObject({ title: 'mepg_red.tuberias', storageCrs: 'http://www.opengis.net/def/crs/EPSG/0/25830', 'x-primaryKey': 'id', 'x-editable': true, 'x-hasZ': true, description: 'Red de abastecimiento' });
    expect(byId['mepg_red.tuberias']['extent']['spatial']['bbox'][0][0]).toBeCloseTo(-3.7, 0);
    expect(byId['public.mepg_parcelas']).toMatchObject({ title: 'mepg_parcelas', 'x-editable': false });
    expect(byId['public.mepg_parcelas']['description']).toContain('Sin clave primaria');
    expect(byId['mepg_red.grandes']['x-editable']).toBe(false);
  });

  it('entidades en WGS84 con Z, id, versión y atributos; paginación y filtro por caja', async () => {
    const path = new URL(ogc).pathname;
    const items = (await req(`${path}/collections/mepg_red.tuberias/items?limit=2`)).body!;
    expect(items['numberMatched']).toBe(3);
    expect(items['features']).toHaveLength(2);
    const f = items['features'][0];
    expect(f).toMatchObject({ id: 1, properties: { id: 1, codigo: 'T-001', diametro: 300, instalada: '2010-05-01' } });
    expect(f['version']).toMatch(/^\d+$/);
    expect(f['properties']['geom']).toBeUndefined();
    expect(f['geometry']['coordinates'][0][0]).toBeCloseTo(-3.7067, 3);
    expect(f['geometry']['coordinates'][0][2]).toBe(650);
    const next = items['links'].find((l: { rel: string }) => l.rel === 'next');
    const page2 = (await req(new URL(next.href).pathname + new URL(next.href).search)).body!;
    expect(page2['features'].map((x: { id: number }) => x.id)).toEqual([3]);
    const boxed = (await req(`${path}/collections/mepg_red.tuberias/items?bbox=-3.72,40.40,-3.70,40.43`)).body!;
    expect(boxed['numberMatched']).toBe(2);
    // Curva convertida a línea y tipos de PostgreSQL a JSON
    const arc = (await req(`${path}/collections/public.mepg_arcos/items`)).body!['features'][0];
    expect(arc['geometry']['type']).toBe('LineString');
    expect(arc['geometry']['coordinates'].length).toBeGreaterThan(5);
    const parcela = (await req(`${path}/collections/public.mepg_parcelas/items`)).body!['features'][0];
    expect(parcela['properties']).toEqual({ refcat: '9872023VH5797S', superficie: 6400.5, datos: { uso: 'residencial' } });
    expect(parcela['id']).toBeUndefined();
  });

  it('guardar: altas, modificaciones y bajas en una transacción, en el SRID y con la Z de la tabla', async () => {
    const path = new URL(ogc).pathname;
    const col = (await req(`${path}/collections/mepg_red.tuberias`)).body!;
    const txUrl = new URL(col['links'].find((l: { rel: string }) => l.rel === 'x-transaction').href).pathname;
    const before = (await req(`${path}/collections/mepg_red.tuberias/items`)).body!['features'] as Array<Record<string, any>>;
    const [f1, , f3] = before;
    const line = [[-3.71, 40.41, 655], [-3.709, 40.411, 656]];
    const r = await req(txUrl, {
      method: 'POST',
      body: JSON.stringify({
        // La clave la genera la base de datos: se ignora la copiada; texto a entero y a fecha
        insert: [{ geometry: { type: 'LineString', coordinates: [[-3.7, 40.4], [-3.701, 40.401]] }, properties: { id: 1, codigo: 'T-004', diametro: '200', instalada: '2024-01-02', desconocida: 'x' } }],
        update: [{ id: f1!['id'], version: f1!['version'], geometry: { type: 'LineString', coordinates: line }, properties: { ...f1!['properties'], codigo: 'T-001b' } }],
        delete: [{ id: f3!['id'], version: f3!['version'] }],
      }),
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ inserted: [{ id: 4 }], updated: [{ id: 1 }], deleted: 1 });
    expect(r.body!['updated'][0]['version']).not.toBe(f1!['version']);
    const rows = (await admin.query(`SELECT id, codigo, diametro, instalada::text, ST_SRID(geom) srid, ST_Z(ST_StartPoint(geom)) z FROM mepg_red.tuberias ORDER BY id`)).rows;
    expect(rows).toEqual([
      { id: 1, codigo: 'T-001b', diametro: 300, instalada: '2010-05-01', srid: 25830, z: 655 },
      { id: 2, codigo: 'T-002', diametro: 160, instalada: null, srid: 25830, z: 650 },
      { id: 4, codigo: 'T-004', diametro: 200, instalada: '2024-01-02', srid: 25830, z: 0 },
    ]);
    // La geometría vuelve igual (ida y vuelta por EPSG:25830)
    const back = (await req(`${path}/collections/mepg_red.tuberias/items`)).body!['features'][0];
    expect(back['geometry']['coordinates'][1][0]).toBeCloseTo(-3.709, 7);
    expect(back['version']).toBe(r.body!['updated'][0]['version']);

    // Versión antigua: conflicto y no se guarda nada (tampoco el alta)
    const stale = await req(txUrl, { method: 'POST', body: JSON.stringify({ insert: [{ geometry: null, properties: { codigo: 'T-005' } }], update: [{ id: 1, version: f1!['version'], properties: { codigo: 'otra' } }], delete: [{ id: 3, version: f3!['version'] }] }) });
    expect(stale.status).toBe(409);
    expect(stale.body!['conflicts']).toEqual([
      { op: 'delete', index: 0, id: 3, deleted: true },
      { op: 'update', index: 0, id: 1, deleted: false },
    ]);
    expect((await admin.query(`SELECT count(*)::int n FROM mepg_red.tuberias WHERE codigo IN ('T-005', 'otra')`)).rows[0].n).toBe(0);

    // Geometría de otro tipo: error con la entidad que lo causa
    const bad = await req(txUrl, { method: 'POST', body: JSON.stringify({ insert: [{ geometry: { type: 'LineString', coordinates: [[-3.7, 40.4], [-3.7, 40.5]] }, properties: {} }, { geometry: { type: 'Point', coordinates: [-3.7, 40.4] }, properties: {} }] }) });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ op: 'insert', index: 1 });
    expect(bad.body!['error']).toContain('no es del tipo de la columna');
    expect((await admin.query('SELECT count(*)::int n FROM mepg_red.tuberias')).rows[0].n).toBe(3);
  });

  it('guardar: polígono a multipolígono, clave sin valor por defecto, obligatorios y tablas no editables', async () => {
    const path = new URL(ogc).pathname;
    const zonas = `${path}/collections/public.mepg_zonas/transaction`;
    const poly = { type: 'Polygon', coordinates: [[[-3.7, 40.4], [-3.69, 40.4], [-3.69, 40.41], [-3.7, 40.4]]] };
    const ok = await req(zonas, { method: 'POST', body: JSON.stringify({ insert: [{ geometry: poly, properties: { gid: 7, nombre: 'Centro' } }] }) });
    expect(ok.status).toBe(200);
    expect(ok.body!['inserted'][0]['id']).toBe(7);
    expect((await admin.query('SELECT GeometryType(geom) t FROM public.mepg_zonas')).rows[0].t).toBe('MULTIPOLYGON');
    const sinNombre = await req(zonas, { method: 'POST', body: JSON.stringify({ insert: [{ geometry: poly, properties: { gid: 8 } }] }) });
    expect(sinNombre.status).toBe(400);
    expect(sinNombre.body!['error']).toBe('El campo «nombre» es obligatorio.');
    const repetida = await req(zonas, { method: 'POST', body: JSON.stringify({ insert: [{ geometry: poly, properties: { gid: 7, nombre: 'Otra' } }] }) });
    expect(repetida.status).toBe(409);
    expect((await req(`${path}/collections/public.mepg_parcelas/transaction`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await req(`${path}/collections/mepg_red.grandes/transaction`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await req(`${path}/collections/public.mepg_zonas/items`, { method: 'POST', body: '{}' })).status).toBe(405);
    // Solo atributos: la geometría que se leyó se conserva tal cual (sin deriva y con sus curvas)
    const before = (await admin.query('SELECT ST_AsText(geom) g FROM mepg_red.tuberias WHERE id = 2')).rows[0].g;
    const t2 = (await req(`${path}/collections/mepg_red.tuberias/items`)).body!['features'].find((f: { id: number }) => f.id === 2);
    expect((await req(`${path}/collections/mepg_red.tuberias/transaction`, { method: 'POST', body: JSON.stringify({ update: [{ ...t2, properties: { ...t2.properties, codigo: 'T-002b' } }] }) })).status).toBe(200);
    expect((await admin.query('SELECT codigo, ST_AsText(geom) g FROM mepg_red.tuberias WHERE id = 2')).rows[0]).toEqual({ codigo: 'T-002b', g: before });
    const arc = (await req(`${path}/collections/public.mepg_arcos/items`)).body!['features'][0];
    expect((await req(`${path}/collections/public.mepg_arcos/transaction`, { method: 'POST', body: JSON.stringify({ update: [arc] }) })).status).toBe(200);
    expect((await admin.query('SELECT GeometryType(geom) t FROM public.mepg_arcos')).rows[0].t).toBe('CIRCULARSTRING');
  });

  it('solo lectura y permisos de cada usuario', async () => {
    const c = (await req('/conexiones', { token })).body!['conexiones'][0];
    const s = await req(`/conexiones/${c.id}/sesion`, { method: 'POST', token, body: JSON.stringify({ usuario: 'mepg_lector', contrasena: 'lector' }) });
    expect(s.status).toBe(201);
    const path = new URL(s.body!['ogc']).pathname;
    const cols = (await req(`${path}/collections`)).body!['collections'] as Array<{ id: string }>;
    expect(cols.map((x) => x.id)).toEqual(['mepg_red.tuberias']); // solo lo que puede leer
    expect((await req(`${path}/collections/public.mepg_parcelas/items`)).status).toBe(404);
    expect((await req('/ogc/sesion-falsa/collections')).status).toBe(401);
    // Sin permiso de modificación: mensaje claro y nada guardado
    const w = await req(`${path}/collections/mepg_red.tuberias/transaction`, { method: 'POST', body: JSON.stringify({ delete: [{ id: 1 }] }) });
    expect(w.status).toBe(403);
    expect(w.body!['error']).toBe('No tienes permiso para modificar esa tabla.');
  });
});
