import { css, html, nothing } from 'lit';
import { CONNECTOR_MIN_VERSION, connectorDownloads, DEFAULT_CONNECTOR_URL, detectOs, PostgisConnectorClient, versionBefore, type ConnectorConnection, type ConnectorStatus } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

const URL_KEY = 'map-editor:conector:url';
const SOURCE_URL = 'https://github.com/cesarargul/map-editor/tree/main/connector';

const readUrl = () => {
  try {
    return localStorage.getItem(URL_KEY) || DEFAULT_CONNECTOR_URL;
  } catch {
    return DEFAULT_CONNECTOR_URL;
  }
};
const saveUrl = (u: string) => {
  try {
    if (u === DEFAULT_CONNECTOR_URL) localStorage.removeItem(URL_KEY);
    else localStorage.setItem(URL_KEY, u);
  } catch {
    /* sin almacenamiento */
  }
};

type Step = 'checking' | 'missing' | 'pair' | 'connections';

/**
 * Conexión a bases de datos PostgreSQL/PostGIS a través del conector `map-editor-pg`
 * (el navegador no puede hablar directamente con PostgreSQL). Pasos: comprobar si el conector
 * está en marcha (y, si no, ofrecer la descarga), emparejar el navegador, elegir o añadir una
 * conexión e iniciar sesión. Las tablas se cargan luego con el diálogo de OGC API Features.
 */
export class MePostgisDialog extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    step: { state: true },
    baseUrl: { state: true },
    status: { state: true },
    connections: { state: true },
    editable: { state: true },
    selected: { state: true },
    adding: { state: true },
    error: { state: true },
    working: { state: true },
  };
  declare step: Step;
  declare baseUrl: string;
  declare status: ConnectorStatus | null;
  declare connections: ConnectorConnection[];
  declare editable: boolean;
  declare selected: string | null;
  declare adding: boolean;
  declare error: string;
  declare working: boolean;
  private client: PostgisConnectorClient;
  private readonly os = detectOs();

  static override styles = [
    theme,
    controls,
    css`
      :host {
        position: absolute;
        inset: 0;
        /* Flex (no grid): así el max-height del diálogo se resuelve y su contenido hace scroll */
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(0, 0, 0, 0.35);
        z-index: 20;
        padding: 16px;
      }
      .dialog {
        width: min(560px, 100%);
        max-height: 100%;
        min-height: 0;
        overflow: auto;
        display: flex;
        flex-direction: column;
        padding: 16px;
        gap: 10px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      h2 {
        font-size: 16px;
        margin: 0;
      }
      h3 {
        font-size: 14px;
        margin: 4px 0 0;
      }
      p {
        margin: 0;
      }
      .muted,
      small {
        color: var(--me-fg-muted);
      }
      .error {
        color: var(--me-deleted);
      }
      .downloads {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .downloads a {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border: 1px solid var(--me-border);
        border-radius: 6px;
        color: inherit;
        text-decoration: none;
      }
      .downloads a.mine {
        border-color: var(--me-accent);
        font-weight: 600;
      }
      details {
        font-size: 13px;
      }
      code,
      pre {
        font-size: 12px;
        background: var(--me-bg-muted, rgba(127, 127, 127, 0.12));
        border-radius: 4px;
        padding: 1px 4px;
      }
      pre {
        padding: 6px 8px;
        white-space: pre-wrap;
        word-break: break-all;
        margin: 4px 0;
      }
      form {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: flex-end;
      }
      form label {
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 12px;
        flex: 1 1 140px;
      }
      form label.check {
        flex-direction: row;
        align-items: center;
        gap: 6px;
        flex: none;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .row input {
        flex: 1;
        min-width: 0;
      }
      .code {
        font-size: 20px;
        letter-spacing: 0.2em;
        text-align: center;
        max-width: 10em;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        border: 1px solid var(--me-border);
        border-radius: 6px;
      }
      li {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--me-border);
      }
      li:last-child {
        border-bottom: none;
      }
      li label {
        flex: 1;
        display: flex;
        gap: 8px;
        align-items: flex-start;
        min-width: 0;
      }
      li small {
        display: block;
        overflow-wrap: anywhere;
      }
      footer {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
    `,
  ];

  constructor() {
    super();
    this.baseUrl = readUrl();
    this.client = new PostgisConnectorClient(this.baseUrl);
    this.step = 'checking';
    this.status = null;
    this.connections = [];
    this.editable = false;
    this.selected = null;
    this.adding = false;
    this.error = '';
    this.working = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.check();
  }

  /** Comprueba si el conector responde y en qué paso hay que seguir. */
  async check(): Promise<void> {
    this.step = 'checking';
    this.error = '';
    this.client = new PostgisConnectorClient(this.baseUrl);
    const s = await this.client.status();
    this.status = s;
    if (!s) {
      this.step = 'missing';
      return;
    }
    saveUrl(this.client.baseUrl);
    if (versionBefore(s.version, CONNECTOR_MIN_VERSION)) this.error = `El conector (versión ${s.version}) es antiguo: descarga la versión ${CONNECTOR_MIN_VERSION} o posterior.`;
    if (s.mode === 'personal' && !this.client.token) {
      this.step = 'pair';
      return;
    }
    await this.loadConnections();
  }

  private async loadConnections(): Promise<void> {
    try {
      const r = await this.client.listConnections();
      this.connections = r.connections;
      this.editable = r.editable;
      if (!this.selected || !r.connections.some((c) => c.id === this.selected)) this.selected = r.connections[0]?.id ?? null;
      this.adding = this.editable && !r.connections.length;
      this.step = 'connections';
    } catch (err) {
      // Token caducado o de otro conector: hay que volver a emparejar
      if (!this.client.token && this.status?.mode === 'personal') this.step = 'pair';
      this.error = message(err);
    }
  }

  override render() {
    if (!this.editor) return nothing;
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label="Base de datos PostGIS" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>Base de datos (PostGIS)</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      ${this.step === 'checking' ? html`<p class="muted" role="status">Buscando el conector en ${this.baseUrl}…</p>` : nothing} ${this.step === 'missing' ? this.renderMissing() : nothing}
      ${this.step === 'pair' ? this.renderPair() : nothing} ${this.step === 'connections' ? this.renderConnections() : nothing}
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      <footer>
        <span class="muted">${this.status ? html`<small>Conector ${this.status.version} · modo ${this.status.mode} · ${this.client.baseUrl}</small>` : nothing}</span>
        <button class="outline" @click=${this.close}>Cerrar</button>
      </footer>
    </div>`;
  }

  private renderMissing() {
    const mobile = this.os === 'android' || this.os === 'ios';
    const downloads = connectorDownloads();
    const local = this.baseUrl === DEFAULT_CONNECTOR_URL;
    return html`<p>
        El navegador no puede conectarse directamente a PostgreSQL. Hace falta el <strong>conector PostGIS</strong>, un pequeño programa que ofrece tus tablas al editor
        ${local ? html`y que no se ha encontrado en este equipo.` : html`y que no responde en <code>${this.baseUrl}</code>.`}
      </p>
      ${mobile
        ? html`<p class="muted">Desde el móvil no se puede ejecutar el conector. Usa el editor en un ordenador con el conector instalado, o escribe abajo la dirección del conector de tu equipo de trabajo (modo equipo, con HTTPS).</p>`
        : html`<h3>1. Descárgalo y ábrelo</h3>
            <div class="downloads">
              ${downloads.map((d) => html`<a href=${d.url} class=${d.os === this.os ? 'mine' : ''} download>${icons.download} ${d.label}</a>`)}
            </div>
            <details>
              <summary>Avisos al abrirlo (los ejecutables aún no están firmados)</summary>
              <p>Windows: si SmartScreen lo bloquea, pulsa «Más información» → «Ejecutar de todas formas».</p>
              <p>macOS: dale permiso con <code>chmod +x map-editor-pg-macos-*</code> y <code>xattr -d com.apple.quarantine map-editor-pg-macos-*</code>, o clic derecho → Abrir.</p>
              <p>Linux: <code>chmod +x map-editor-pg-linux-*</code> y ejecútalo.</p>
            </details>
            <details>
              <summary>Otras formas: Node.js o Docker</summary>
              <pre>npx map-editor-pg</pre>
              <pre>docker run --rm -p 127.0.0.1:47800:47800 ghcr.io/cesarargul/map-editor-pg</pre>
              <p>Código fuente e instrucciones del modo equipo: <a href=${SOURCE_URL} target="_blank" rel="noopener">connector/</a>.</p>
            </details>
            <h3>2. Déjalo abierto y comprueba de nuevo</h3>`}
      <div class="row">
        <input type="url" inputmode="url" aria-label="Dirección del conector" .value=${this.baseUrl} @input=${(e: Event) => (this.baseUrl = (e.target as HTMLInputElement).value.trim())} @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && void this.check()} />
        <button class="primary" @click=${() => void this.check()}>Comprobar de nuevo</button>
      </div>
      <small>Por defecto, el conector de este equipo (${DEFAULT_CONNECTOR_URL}). Para un conector compartido en red, escribe su dirección (p. ej. https://conector.mi-empresa.es).</small>`;
  }

  private renderPair() {
    return html`<p>El conector está en marcha. Para que solo tus navegadores puedan usarlo, escribe el <strong>código de emparejamiento</strong> que muestra su ventana (solo se pide una vez en cada navegador).</p>
      <form
        @submit=${async (e: Event) => {
          e.preventDefault();
          const code = new FormData(e.target as HTMLFormElement).get('codigo')?.toString() ?? '';
          await this.run(async () => {
            await this.client.pair(code);
            await this.loadConnections();
          });
        }}
      >
        <input class="code" name="codigo" inputmode="numeric" autocomplete="one-time-code" placeholder="000 000" aria-label="Código de emparejamiento" required />
        <button class="primary" type="submit" ?disabled=${this.working}>Emparejar</button>
      </form>`;
  }

  private renderConnections() {
    const sel = this.connections.find((c) => c.id === this.selected);
    return html`${this.connections.length
        ? html`<ul aria-label="Conexiones">
            ${this.connections.map(
              (c) => html`<li>
                <label>
                  <input type="radio" name="conexion" .checked=${c.id === this.selected} @change=${() => (this.selected = c.id)} />
                  <span>${c.name}<small>${c.host}:${c.port}/${c.database}${c.ssl ? ' · SSL' : ''}${c.fixed ? ' · definida por el administrador' : ''}</small></span>
                </label>
                ${this.editable && !c.fixed ? html`<button class="icon" aria-label=${`Borrar la conexión ${c.name}`} title="Borrar" @click=${() => this.removeConnection(c)}>${icons.trash}</button>` : nothing}
              </li>`,
            )}
          </ul>`
        : html`<p class="muted">${this.editable ? 'Aún no hay conexiones: añade la primera.' : 'El conector no tiene conexiones definidas. Pide a quien lo administra que las añada.'}</p>`}
      ${this.editable && !this.adding ? html`<div><button class="outline" @click=${() => (this.adding = true)}>${icons.plus} Añadir conexión</button></div>` : nothing}
      ${this.adding ? this.renderAdd() : nothing}
      ${sel && !this.adding
        ? html`<h3>Iniciar sesión en «${sel.name}»</h3>
            <form @submit=${(e: Event) => this.login(e, sel)}>
              <label>Usuario <input name="usuario" autocomplete="username" required /></label>
              <label>Contraseña <input name="contrasena" type="password" autocomplete="current-password" /></label>
              <button class="primary" type="submit" ?disabled=${this.working}>${this.working ? 'Conectando…' : 'Conectar'}</button>
            </form>
            <small>Se usan tus permisos de PostgreSQL: verás las tablas con geometría que puedas leer. La contraseña no se guarda en el navegador.</small>`
        : nothing}`;
  }

  private renderAdd() {
    return html`<h3>Nueva conexión</h3>
      <form @submit=${this.add}>
        <label>Nombre <input name="nombre" placeholder="Opcional" /></label>
        <label>Servidor <input name="host" value="localhost" required autocapitalize="off" /></label>
        <label style="flex: 0 1 90px">Puerto <input name="puerto" type="number" min="1" max="65535" value="5432" required /></label>
        <label>Base de datos <input name="baseDeDatos" required autocapitalize="off" /></label>
        <label class="check"><input name="ssl" type="checkbox" /> SSL</label>
        <button class="primary" type="submit" ?disabled=${this.working}>Guardar</button>
        ${this.connections.length ? html`<button class="outline" type="button" @click=${() => (this.adding = false)}>Cancelar</button>` : nothing}
      </form>
      <small>El servidor es el que ve el conector: «localhost» si PostgreSQL está en el mismo equipo que el conector.</small>`;
  }

  private add = async (e: Event) => {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const v = (k: string) => f.get(k)?.toString().trim() ?? '';
    await this.run(async () => {
      const c = await this.client.addConnection({ name: v('nombre') || undefined, host: v('host'), port: Number(v('puerto')), database: v('baseDeDatos'), ssl: f.has('ssl') });
      this.selected = c.id;
      await this.loadConnections();
      this.adding = false;
    });
  };

  private async removeConnection(c: ConnectorConnection): Promise<void> {
    if (!confirm(`¿Borrar la conexión «${c.name}»?`)) return;
    await this.run(async () => {
      await this.client.removeConnection(c.id);
      await this.loadConnections();
    });
  }

  private async login(e: Event, c: ConnectorConnection): Promise<void> {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    await this.run(async () => {
      const s = await this.client.login(c.id, f.get('usuario')?.toString() ?? '', f.get('contrasena')?.toString() ?? '');
      this.fire('me-open-ogc', { url: s.ogcUrl });
    });
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.working = true;
    this.error = '';
    try {
      await fn();
    } catch (err) {
      this.error = message(err);
      if (!this.client.token && this.status?.mode === 'personal') this.step = 'pair';
    } finally {
      this.working = false;
    }
  }

  private close = () => this.fire('me-close-dialog');
}

const message = (err: unknown) => (err instanceof Error ? (err.name === 'TypeError' ? 'No se puede contactar con el conector. ¿Sigue abierto?' : err.message) : String(err));
