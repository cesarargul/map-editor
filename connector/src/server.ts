import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import { newPairingCode, newToken, type ConnectionDef, type ConnectorOptions, type LocalStore } from './config.js';
import { ConflictError, countItems, dbErrorMessage, estimatedExtent, isEditable, listTables, openPool, postgisVersion, readItems, writeTransaction, WriteError, type GeoTable, type WriteFeature } from './db.js';
import { VERSION } from './version.js';

interface Session {
  pool: pg.Pool;
  connection: ConnectionDef;
  user: string;
  lastUsed: number;
  tables?: { at: number; list: GeoTable[] };
}

/** Error con código HTTP y mensaje para el usuario. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const TABLES_CACHE_MS = 60 * 1000;
const MAX_LIMIT = 10_000;
/** Tamaño máximo de una petición de guardado (geometrías incluidas). */
const MAX_WRITE_BYTES = 50 * 1024 * 1024;
const CRS84 = 'http://www.opengis.net/def/crs/OGC/1.3/CRS84';
const epsgUri = (srid: number) => `http://www.opengis.net/def/crs/EPSG/0/${srid}`;

/**
 * Conector PostGIS: API de administración (estado, emparejamiento, conexiones, sesiones) y las tablas
 * de cada sesión como OGC API Features en `/ogc/{sesión}/…`. Se lee en transacciones de solo lectura;
 * los cambios se guardan con `POST …/collections/{id}/transaction`, con los permisos del usuario.
 */
export class Connector {
  readonly connections = new Map<string, ConnectionDef>();
  private readonly sessions = new Map<string, Session>();
  private readonly pairTokens: Set<string>;
  private pairing = { code: newPairingCode(), fails: 0 };
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    readonly options: ConnectorOptions,
    private readonly store: LocalStore,
    /** Se llama cuando cambia el código de emparejamiento (para mostrarlo en la consola). */
    private readonly onPairingCode: (code: string) => void = () => {},
  ) {
    for (const c of [...options.connections, ...(options.mode === 'personal' ? store.connections() : [])]) this.connections.set(c.id, c);
    this.pairTokens = new Set(options.mode === 'personal' ? store.tokens() : []);
    this.timer = setInterval(() => this.expireSessions(), 60_000);
    this.timer.unref?.();
  }

  get pairingCode(): string {
    return this.pairing.code;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.sessions.values()].map((s) => s.pool.end().catch(() => undefined)));
    this.sessions.clear();
  }

  private expireSessions(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions) {
      if (now - s.lastUsed > SESSION_IDLE_MS) {
        void s.pool.end().catch(() => undefined);
        this.sessions.delete(k);
      }
    }
  }

  // --- HTTP ------------------------------------------------------------------------------------

  /** Manejador para `http.createServer`. */
  handler = (req: IncomingMessage, res: ServerResponse): void => {
    void this.handle(req, res).catch((err: unknown) => {
      const e = err instanceof HttpError ? err : { status: dbErrorMessage(err).status, message: dbErrorMessage(err).message };
      this.send(req, res, e.status, { error: e.message });
    });
  };

  private allowedOrigin(req: IncomingMessage): string | null | false {
    const origin = req.headers.origin;
    if (!origin) return null; // sin Origin: curl, QGIS…
    return this.options.origins.includes(origin) ? origin : false;
  }

  private corsHeaders(req: IncomingMessage): Record<string, string> {
    const origin = this.allowedOrigin(req);
    const h: Record<string, string> = { Vary: 'Origin' };
    if (origin) {
      h['Access-Control-Allow-Origin'] = origin;
      h['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
      h['Access-Control-Allow-Headers'] = 'Content-Type, X-Pair-Token';
      h['Access-Control-Max-Age'] = '600';
      // Acceso desde una web pública a la red local (Private Network Access de Chrome)
      if (req.headers['access-control-request-private-network'] === 'true') h['Access-Control-Allow-Private-Network'] = 'true';
    }
    return h;
  }

  private send(req: IncomingMessage, res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', ...this.corsHeaders(req) });
    res.end(body === null ? undefined : JSON.stringify(body));
  }

  private async body(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > limit) throw new HttpError(413, 'Petición demasiado grande.');
      chunks.push(c as Buffer);
    }
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      throw new HttpError(400, 'El cuerpo de la petición no es JSON válido.');
    }
  }

  /** Las rutas de administración exigen emparejamiento en modo personal. */
  private requirePaired(req: IncomingMessage): void {
    if (this.options.mode !== 'personal') return;
    const token = req.headers['x-pair-token'];
    if (typeof token !== 'string' || !this.pairTokens.has(token)) throw new HttpError(401, 'Este navegador no está emparejado con el conector.');
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.allowedOrigin(req) === false) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Origin' });
      res.end(JSON.stringify({ error: `Origen no permitido: ${req.headers.origin}. Añádelo con --origen.` }));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, this.corsHeaders(req));
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://conector');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const [head, ...rest] = parts;
    const m = req.method ?? 'GET';

    if (!head || head === 'estado') {
      const token = req.headers['x-pair-token'];
      this.send(req, res, 200, { app: 'map-editor-pg', version: VERSION, mode: this.options.mode, paired: this.options.mode !== 'personal' || (typeof token === 'string' && this.pairTokens.has(token)) });
      return;
    }
    if (head === 'emparejar' && m === 'POST') {
      if (this.options.mode !== 'personal') throw new HttpError(400, 'En modo equipo no hace falta emparejar.');
      const code = String((await this.body(req))['codigo'] ?? '').trim();
      if (code !== this.pairing.code) {
        // Tras 5 intentos fallidos el código cambia (evita probar todos)
        if (++this.pairing.fails >= 5) {
          this.pairing = { code: newPairingCode(), fails: 0 };
          this.onPairingCode(this.pairing.code);
        }
        throw new HttpError(403, 'Código de emparejamiento incorrecto.');
      }
      const token = newToken();
      this.pairTokens.add(token);
      this.store.saveTokens([...this.pairTokens]);
      this.pairing = { code: newPairingCode(), fails: 0 };
      this.onPairingCode(this.pairing.code);
      this.send(req, res, 200, { token });
      return;
    }
    if (head === 'conexiones') {
      this.requirePaired(req);
      return this.connectionsRoute(req, res, m, rest);
    }
    if (head === 'sesiones' && m === 'DELETE' && rest[0]) {
      const s = this.sessions.get(rest[0]);
      if (s) {
        this.sessions.delete(rest[0]);
        await s.pool.end().catch(() => undefined);
      }
      this.send(req, res, 204, null);
      return;
    }
    if (head === 'ogc' && rest[0]) return this.ogcRoute(req, res, url, rest[0], rest.slice(1));
    throw new HttpError(404, 'Ruta desconocida.');
  }

  private async connectionsRoute(req: IncomingMessage, res: ServerResponse, method: string, rest: string[]): Promise<void> {
    const personal = this.options.mode === 'personal';
    if (!rest.length && method === 'GET') {
      this.send(req, res, 200, { conexiones: [...this.connections.values()].map((c) => ({ ...c, fixed: !!c.fixed })), editable: personal });
      return;
    }
    if (!rest.length && method === 'POST') {
      if (!personal) throw new HttpError(403, 'Las conexiones de este conector las define quien lo administra.');
      const b = await this.body(req);
      const host = String(b['host'] ?? '').trim();
      const database = String(b['baseDeDatos'] ?? b['database'] ?? '').trim();
      const port = Number(b['puerto'] ?? b['port'] ?? 5432);
      if (!host || !database || !Number.isInteger(port) || port <= 0 || port > 65535) throw new HttpError(400, 'Indica servidor, puerto y base de datos.');
      const c: ConnectionDef = { id: newToken().slice(0, 10), name: String(b['nombre'] ?? b['name'] ?? '').trim() || `${database} en ${host}`, host, port, database, ssl: b['ssl'] === true };
      this.connections.set(c.id, c);
      this.store.saveConnections([...this.connections.values()]);
      this.send(req, res, 201, c);
      return;
    }
    const c = rest[0] ? this.connections.get(rest[0]) : undefined;
    if (!c) throw new HttpError(404, 'La conexión no existe.');
    if (rest.length === 1 && method === 'DELETE') {
      if (c.fixed || !personal) throw new HttpError(403, 'Esta conexión no se puede borrar desde el editor.');
      this.connections.delete(c.id);
      this.store.saveConnections([...this.connections.values()]);
      this.send(req, res, 204, null);
      return;
    }
    if (rest[1] === 'sesion' && method === 'POST') {
      const b = await this.body(req);
      const user = String(b['usuario'] ?? b['user'] ?? '').trim();
      const password = String(b['contrasena'] ?? b['password'] ?? '');
      if (!user) throw new HttpError(400, 'Indica el usuario de la base de datos.');
      const pool = openPool(c, user, password);
      let version: string;
      try {
        version = await postgisVersion(pool);
      } catch (err) {
        await pool.end().catch(() => undefined);
        throw err;
      }
      const token = newToken();
      this.sessions.set(token, { pool, connection: c, user, lastUsed: Date.now() });
      const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? 'http';
      const base = `${proto}://${req.headers['x-forwarded-host'] ?? req.headers.host ?? `127.0.0.1:${this.options.port}`}`;
      this.send(req, res, 201, { sesion: token, ogc: `${base}/ogc/${token}`, postgis: version, conexion: c.name });
      return;
    }
    throw new HttpError(404, 'Ruta desconocida.');
  }

  // --- OGC API Features ------------------------------------------------------------------------

  private async tables(s: Session): Promise<GeoTable[]> {
    if (!s.tables || Date.now() - s.tables.at > TABLES_CACHE_MS) s.tables = { at: Date.now(), list: await listTables(s.pool) };
    return s.tables.list;
  }

  private async collectionJson(s: Session, t: GeoTable, base: string) {
    const extent = await estimatedExtent(s.pool, t);
    const editable = isEditable(t);
    const title = t.schema === 'public' ? t.table : `${t.schema}.${t.table}`;
    return {
      id: t.id,
      title: t.id.split('.').length > 2 ? `${title} (${t.column})` : title,
      description: [t.description, editable ? '' : t.primaryKey ? 'Vista: no se podrá guardar en la base de datos.' : 'Sin clave primaria: no se podrá guardar en la base de datos.'].filter(Boolean).join(' '),
      itemType: 'feature',
      crs: [CRS84, ...(t.srid > 0 && t.srid !== 4326 ? [epsgUri(t.srid)] : [])],
      ...(t.srid > 0 ? { storageCrs: t.srid === 4326 ? CRS84 : epsgUri(t.srid) } : {}),
      ...(extent ? { extent: { spatial: { bbox: [extent], crs: CRS84 } } } : {}),
      links: [
        { rel: 'items', type: 'application/geo+json', title: 'Entidades', href: `${base}/collections/${encodeURIComponent(t.id)}/items` },
        // Guardar cambios (altas, modificaciones y bajas en una transacción): extensión de este conector
        ...(editable ? [{ rel: 'x-transaction', type: 'application/json', title: 'Guardar cambios', href: `${base}/collections/${encodeURIComponent(t.id)}/transaction` }] : []),
      ],
      'x-geometryType': t.type,
      'x-srid': t.srid,
      'x-hasZ': t.hasZ,
      'x-primaryKey': t.primaryKey,
      'x-editable': editable,
    };
  }

  private async ogcRoute(req: IncomingMessage, res: ServerResponse, url: URL, token: string, rest: string[]): Promise<void> {
    const writing = rest.length === 3 && rest[0] === 'collections' && rest[2] === 'transaction';
    if (req.method !== (writing ? 'POST' : 'GET')) throw new HttpError(405, 'Método no permitido.');
    const s = this.sessions.get(token);
    if (!s) throw new HttpError(401, 'La sesión no existe o ha caducado: vuelve a conectar.');
    s.lastUsed = Date.now();
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? 'http';
    const base = `${proto}://${req.headers['x-forwarded-host'] ?? req.headers.host}/ogc/${token}`;
    const json = (body: unknown, type = 'application/json') => this.send(req, res, 200, body, type);

    if (!rest.length) {
      json({
        title: `${s.connection.name} (PostGIS)`,
        description: `${s.connection.database} en ${s.connection.host}:${s.connection.port} · usuario ${s.user} · los cambios se guardan con sus permisos`,
        links: [
          { rel: 'self', type: 'application/json', href: base },
          { rel: 'conformance', type: 'application/json', href: `${base}/conformance` },
          { rel: 'data', type: 'application/json', href: `${base}/collections` },
        ],
      });
      return;
    }
    if (rest[0] === 'conformance') {
      json({ conformsTo: ['http://www.opengis.net/spec/ogcapi-features-1/1.0/conf/core', 'http://www.opengis.net/spec/ogcapi-features-1/1.0/conf/geojson'] });
      return;
    }
    if (rest[0] !== 'collections') throw new HttpError(404, 'Ruta desconocida.');
    const tables = await this.tables(s);
    if (rest.length === 1) {
      json({ collections: await Promise.all(tables.map((t) => this.collectionJson(s, t, base))), links: [{ rel: 'self', type: 'application/json', href: `${base}/collections` }] });
      return;
    }
    const t = tables.find((x) => x.id === rest[1]);
    if (!t) throw new HttpError(404, 'La colección no existe o no tienes permiso para leerla.');
    if (writing) return this.transaction(req, res, s, t);
    if (rest.length === 2) {
      json(await this.collectionJson(s, t, base));
      return;
    }
    if (rest[2] !== 'items' || rest.length > 3) throw new HttpError(404, 'Ruta desconocida.');
    const limit = Math.max(1, Math.min(MAX_LIMIT, Number(url.searchParams.get('limit') ?? 1000) || 1000));
    const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0);
    const rawBox = url.searchParams.get('bbox');
    let bbox: [number, number, number, number] | null = null;
    if (rawBox) {
      const b = rawBox.split(',').map(Number);
      if (b.length !== 4 || b.some((n) => !Number.isFinite(n))) throw new HttpError(400, 'El parámetro bbox debe ser oeste,sur,este,norte.');
      bbox = b as [number, number, number, number];
    }
    const q = { bbox, limit, offset };
    const [matched, items] = await Promise.all([countItems(s.pool, t, q), readItems(s.pool, t, q)]);
    const page = (o: number) => {
      const u = new URL(`${base}/collections/${encodeURIComponent(t.id)}/items`);
      u.searchParams.set('limit', String(limit));
      u.searchParams.set('offset', String(o));
      if (rawBox) u.searchParams.set('bbox', rawBox);
      return u.toString();
    };
    json(
      {
        type: 'FeatureCollection',
        numberMatched: matched,
        numberReturned: items.length,
        features: items.map((it) => ({
          type: 'Feature',
          ...(it.id !== null ? { id: it.id } : {}),
          geometry: it.geometry,
          properties: it.properties,
          // Versión de la fila (xmin): para detectar cambios ajenos al guardar en el futuro
          ...(it.version !== null ? { version: it.version } : {}),
        })),
        links: [{ rel: 'self', type: 'application/geo+json', href: page(offset) }, ...(offset + items.length < matched ? [{ rel: 'next', type: 'application/geo+json', href: page(offset + limit) }] : [])],
      },
      'application/geo+json',
    );
  }

  /**
   * Guarda los cambios de una colección: `{ insert: [], update: [], delete: [] }` con entidades GeoJSON en
   * WGS84 (`id` y `version` en modificaciones y bajas). Todo o nada; responde con los id y versiones nuevos.
   */
  private async transaction(req: IncomingMessage, res: ServerResponse, s: Session, t: GeoTable): Promise<void> {
    if (!isEditable(t)) throw new HttpError(403, t.primaryKey ? 'Es una vista: no se puede guardar en ella.' : 'La tabla no tiene clave primaria: no se puede guardar en ella.');
    const b = await this.body(req, MAX_WRITE_BYTES);
    const list = (k: string): WriteFeature[] => {
      const v = b[k] ?? [];
      if (!Array.isArray(v) || v.some((f) => !f || typeof f !== 'object')) throw new HttpError(400, `«${k}» debe ser una lista de entidades.`);
      return v as WriteFeature[];
    };
    const tx = { insert: list('insert'), update: list('update'), delete: list('delete') };
    if ([...tx.update, ...tx.delete].some((f) => f.id === undefined || f.id === null)) throw new HttpError(400, 'Las modificaciones y bajas necesitan el id de la entidad.');
    try {
      const r = await writeTransaction(s.pool, t, tx);
      s.tables = undefined; // la extensión estimada puede haber cambiado
      this.send(req, res, 200, r);
    } catch (err) {
      if (err instanceof ConflictError) {
        this.send(req, res, 409, { error: err.message, conflicts: err.conflicts });
        return;
      }
      if (err instanceof WriteError) {
        const { status } = dbErrorMessage(err.cause, true);
        this.send(req, res, status === 500 ? 400 : status, { error: err.message, op: err.op, index: err.index });
        return;
      }
      const e = dbErrorMessage(err, true);
      this.send(req, res, e.status, { error: e.message });
    }
  }
}
