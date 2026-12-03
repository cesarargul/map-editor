import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from './version.js';

/** Conexión a una base de datos (sin credenciales: el usuario las da al iniciar sesión). */
export interface ConnectionDef {
  id: string;
  name: string;
  host: string;
  port: number;
  database: string;
  /** Usar TLS con el servidor de base de datos. */
  ssl: boolean;
  /** Definida en el fichero de configuración (no se puede borrar desde el editor). */
  fixed?: boolean;
}

export interface ConnectorOptions {
  /** `personal`: en el equipo, solo 127.0.0.1, conexiones desde el editor y emparejamiento. `equipo`: en un servidor de red, conexiones fijas. */
  mode: 'personal' | 'equipo';
  host: string;
  port: number;
  /** Webs que pueden usar el conector. */
  origins: string[];
  /** Conexiones fijas (fichero de configuración). */
  connections: ConnectionDef[];
  /** Carpeta donde se guardan las conexiones añadidas y los emparejamientos (modo personal). */
  dataDir: string | null;
}

export const DEFAULT_ORIGINS = ['https://cesarargul.github.io', 'http://localhost:5173', 'http://localhost:4173', 'http://127.0.0.1:5173', 'http://127.0.0.1:4173'];

const HELP = `map-editor-pg: conector PostGIS para Map Editor

Uso: map-editor-pg [opciones]

  --puerto <n>        Puerto (por defecto ${DEFAULT_PORT}, el que busca el editor)
  --equipo            Modo servidor de red: escucha en todas las interfaces, usa las
                      conexiones del fichero de configuración y no pide emparejamiento
                      (ponlo detrás de HTTPS)
  --config <fichero>  Fichero JSON con conexiones y orígenes:
                      { "origenes": ["https://mi-web"], "conexiones": [
                        { "id": "sig", "nombre": "SIG", "host": "db", "puerto": 5432,
                          "baseDeDatos": "sig", "ssl": false } ] }
  --origen <url>      Web adicional que puede usar el conector (repetible)
  --ayuda             Esta ayuda
`;

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ConnectorOptions | { help: string } {
  const opts: ConnectorOptions = {
    mode: 'personal',
    host: '127.0.0.1',
    port: Number(env['MAP_EDITOR_PG_PORT'] ?? DEFAULT_PORT),
    origins: [...DEFAULT_ORIGINS],
    connections: [],
    dataDir: join(homedir(), '.map-editor-pg'),
  };
  let config: string | null = env['MAP_EDITOR_PG_CONFIG'] ?? null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => argv[++i] ?? '';
    if (a === '--ayuda' || a === '--help' || a === '-h') return { help: HELP };
    else if (a === '--puerto' || a === '--port') opts.port = Number(next());
    else if (a === '--equipo') opts.mode = 'equipo';
    else if (a === '--config') config = next();
    else if (a === '--origen') opts.origins.push(next());
    else return { help: `Opción desconocida: ${a}\n\n${HELP}` };
  }
  if (env['MAP_EDITOR_PG_MODE'] === 'equipo') opts.mode = 'equipo';
  if (env['MAP_EDITOR_PG_ORIGINS']) opts.origins.push(...env['MAP_EDITOR_PG_ORIGINS'].split(',').map((x) => x.trim()).filter(Boolean));
  if (opts.mode === 'equipo') {
    opts.host = '0.0.0.0';
    opts.dataDir = null;
  }
  // En Docker: escuchar en todas las interfaces del contenedor (publicando solo en 127.0.0.1) y guardar en un volumen
  if (env['MAP_EDITOR_PG_HOST']) opts.host = env['MAP_EDITOR_PG_HOST'];
  if (env['MAP_EDITOR_PG_DATA'] && opts.mode === 'personal') opts.dataDir = env['MAP_EDITOR_PG_DATA'];
  if (config) {
    const c = JSON.parse(readFileSync(config, 'utf8')) as { origenes?: string[]; conexiones?: Array<Record<string, unknown>> };
    opts.origins.push(...(c.origenes ?? []));
    opts.connections = (c.conexiones ?? []).map((x, i) => ({
      id: String(x['id'] ?? `c${i + 1}`),
      name: String(x['nombre'] ?? x['name'] ?? x['baseDeDatos'] ?? `Conexión ${i + 1}`),
      host: String(x['host'] ?? 'localhost'),
      port: Number(x['puerto'] ?? x['port'] ?? 5432),
      database: String(x['baseDeDatos'] ?? x['database'] ?? ''),
      ssl: x['ssl'] === true,
      fixed: true,
    }));
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) return { help: `Puerto no válido.\n\n${HELP}` };
  return opts;
}

/** Datos que se recuerdan entre arranques en modo personal: conexiones añadidas y navegadores emparejados. */
export class LocalStore {
  constructor(private readonly dir: string | null) {}

  private read<T>(name: string, fallback: T): T {
    if (!this.dir) return fallback;
    try {
      return JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private write(name: string, value: unknown): void {
    if (!this.dir) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, name), JSON.stringify(value, null, 2), { mode: 0o600 });
  }

  connections(): ConnectionDef[] {
    return this.read<ConnectionDef[]>('conexiones.json', []);
  }

  saveConnections(list: ConnectionDef[]): void {
    this.write('conexiones.json', list.filter((c) => !c.fixed));
  }

  tokens(): string[] {
    return this.read<string[]>('emparejados.json', []);
  }

  saveTokens(list: string[]): void {
    this.write('emparejados.json', list);
  }
}

export const newToken = () => randomBytes(24).toString('base64url');
export const newPairingCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
