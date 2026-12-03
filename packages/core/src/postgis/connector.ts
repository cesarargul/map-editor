/**
 * Cliente del conector PostGIS (`map-editor-pg`): un programa que el usuario ejecuta en su equipo
 * (o en un servidor de su red) y que ofrece las tablas de PostgreSQL/PostGIS como OGC API Features.
 */

/** Dirección del conector local (la que usa por defecto). */
export const DEFAULT_CONNECTOR_URL = 'http://127.0.0.1:47800';
/** Versión mínima del conector que entiende este editor. */
export const CONNECTOR_MIN_VERSION = '0.1.0';
/**
 * Versión del conector que se descarga desde el editor (la de la etiqueta `conector-vX.Y.Z`).
 * Se enlaza a la versión exacta y no a «latest», porque GitHub no considera «latest» las
 * versiones marcadas como pre-release y el repositorio puede tener otras releases.
 */
export const CONNECTOR_VERSION = '0.1.0';
/** Releases del repositorio en GitHub. */
export const CONNECTOR_RELEASES_URL = 'https://github.com/cesarargul/map-editor/releases';

export interface ConnectorStatus {
  app: 'map-editor-pg';
  version: string;
  mode: 'personal' | 'equipo';
  /** Este navegador ya está emparejado (en modo equipo, siempre). */
  paired: boolean;
}

export interface ConnectorConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  database: string;
  ssl: boolean;
  /** Definida por quien administra el conector (no se puede borrar). */
  fixed: boolean;
}

export type ConnectorOs = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'otro';

export interface ConnectorDownload {
  os: Exclude<ConnectorOs, 'android' | 'ios' | 'otro'>;
  label: string;
  file: string;
  url: string;
}

/** Ejecutables publicados por el flujo de GitHub Actions del conector. */
export function connectorDownloads(base = `${CONNECTOR_RELEASES_URL}/download/conector-v${CONNECTOR_VERSION}`): ConnectorDownload[] {
  const d = (os: ConnectorDownload['os'], label: string, file: string) => ({ os, label, file, url: `${base}/${file}` });
  return [
    d('windows', 'Windows (x64)', 'map-editor-pg-windows-x64.exe'),
    d('macos', 'macOS (Apple Silicon)', 'map-editor-pg-macos-arm64'),
    d('macos', 'macOS (Intel)', 'map-editor-pg-macos-x64'),
    d('linux', 'Linux (x64)', 'map-editor-pg-linux-x64'),
    d('linux', 'Linux (ARM64)', 'map-editor-pg-linux-arm64'),
  ];
}

/** Sistema operativo del navegador (para destacar la descarga adecuada). */
export function detectOs(nav: { userAgent?: string; platform?: string; userAgentData?: { platform?: string } } = typeof navigator !== 'undefined' ? navigator : {}): ConnectorOs {
  const s = `${nav.userAgentData?.platform ?? ''} ${nav.platform ?? ''} ${nav.userAgent ?? ''}`.toLowerCase();
  if (/android/.test(s)) return 'android';
  if (/iphone|ipad|ipod/.test(s)) return 'ios';
  if (/win/.test(s)) return 'windows';
  if (/mac/.test(s)) return 'macos';
  if (/linux|x11|cros/.test(s)) return 'linux';
  return 'otro';
}

/** `true` si la versión `a` es anterior a `b` (x.y.z). */
export function versionBefore(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}

const storageGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const storageSet = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* sin almacenamiento: habrá que emparejar en cada visita */
  }
};

export class ConnectorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class PostgisConnectorClient {
  readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_CONNECTOR_URL) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
  }

  private get tokenKey(): string {
    return `map-editor:conector:${this.baseUrl}`;
  }

  /** Código que demuestra que este navegador está emparejado (se guarda en el navegador). */
  get token(): string | null {
    return storageGet(this.tokenKey);
  }

  /** Estado del conector, o `null` si no responde (no está en marcha, o el navegador no deja llegar a él). */
  async status(timeoutMs = 2500): Promise<ConnectorStatus | null> {
    try {
      const s = await this.request<ConnectorStatus>('/estado', { signal: AbortSignal.timeout(timeoutMs) });
      return s?.app === 'map-editor-pg' ? s : null;
    } catch {
      return null;
    }
  }

  /** Empareja este navegador con el código que muestra el conector. */
  async pair(code: string): Promise<void> {
    const r = await this.request<{ token: string }>('/emparejar', { method: 'POST', body: JSON.stringify({ codigo: code.replace(/\s+/g, '') }) });
    storageSet(this.tokenKey, r.token);
  }

  /** Olvida el emparejamiento de este navegador. */
  forget(): void {
    storageSet(this.tokenKey, null);
  }

  async listConnections(): Promise<{ connections: ConnectorConnection[]; editable: boolean }> {
    const r = await this.request<{ conexiones: ConnectorConnection[]; editable: boolean }>('/conexiones');
    return { connections: r.conexiones, editable: r.editable };
  }

  addConnection(c: { name?: string; host: string; port: number; database: string; ssl?: boolean }): Promise<ConnectorConnection> {
    return this.request<ConnectorConnection>('/conexiones', { method: 'POST', body: JSON.stringify({ nombre: c.name, host: c.host, puerto: c.port, baseDeDatos: c.database, ssl: !!c.ssl }) });
  }

  async removeConnection(id: string): Promise<void> {
    await this.request(`/conexiones/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  /** Inicia sesión con el usuario de la base de datos. Devuelve la URL OGC API Features de la sesión. */
  async login(id: string, user: string, password: string): Promise<{ ogcUrl: string; postgis: string; name: string }> {
    const r = await this.request<{ ogc: string; postgis: string; conexion: string }>(`/conexiones/${encodeURIComponent(id)}/sesion`, { method: 'POST', body: JSON.stringify({ usuario: user, contrasena: password }) });
    return { ogcUrl: r.ogc, postgis: r.postgis, name: r.conexion };
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = this.token;
    if (token) headers['X-Pair-Token'] = token;
    const res = await fetch(this.baseUrl + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      // Emparejamiento perdido (conector reinstalado…): hay que volver a emparejar
      if (res.status === 401 && token && /no está emparejado/.test(String(body['error']))) this.forget();
      throw new ConnectorError(res.status, String(body['error'] ?? `El conector ha respondido ${res.status}.`));
    }
    return body as T;
  }
}
