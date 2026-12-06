import { css, html, nothing } from 'lit';
import type { ExportFormat, ExportScope, PastePlan, SnapConfig, SnapType } from '@map-editor/core';
import { ALL_SNAP_TYPES, defaultExportFormat, EXPORT_FORMATS, KNOWN_CRS } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';

const dialogStyles = css`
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
    padding: 16px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }
  header h2 {
    font-size: 16px;
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: 140px 1fr;
    gap: 8px 12px;
    align-items: center;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
  .hint {
    font-size: 12px;
    margin: 4px 0 0;
  }
`;

const SNAP_LABEL: Record<SnapType, string> = {
  vertex: 'Vértice',
  endpoint: 'Extremo',
  edge: 'Arista',
  midpoint: 'Punto medio',
  intersection: 'Intersección',
};

/** Diálogo de exportación: formato, CRS y alcance (todo o solo cambios). */
export class MeExportDialog extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, layerId: { type: String }, busy: { state: true } };
  declare layerId: string;
  declare busy: boolean;
  static override styles = [theme, controls, dialogStyles];

  constructor() {
    super();
    this.layerId = '';
    this.busy = false;
  }

  override render() {
    const ed = this.editor;
    const layer = ed?.getLayer(this.layerId);
    if (!ed || !layer) return nothing;
    const ch = ed.store.changeSummary(layer.id);
    const original = defaultExportFormat(layer.source.format);
    const tag = layer.source.format === 'memory' || layer.source.format === 'ogcapi' ? ' (recomendado)' : ' (original)';
    const crsOptions = KNOWN_CRS.some((c) => c.code === layer.source.crs) ? KNOWN_CRS : [{ code: layer.source.crs, name: 'CRS original' }, ...KNOWN_CRS];
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label="Descargar capa" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>Descargar «${layer.name}»</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      <div class="grid">
        <label for="fmt">Formato</label>
        <select id="fmt">
          ${EXPORT_FORMATS.map((f) => html`<option value=${f.id} ?selected=${f.id === original}>${f.name}${f.id === original ? tag : ''}</option>`)}
        </select>
        <label for="crs">Sistema de referencia</label>
        <select id="crs">
          ${crsOptions.map((c) => html`<option value=${c.code} ?selected=${c.code === layer.source.crs}>${c.code} · ${c.name}${c.code === layer.source.crs ? ' (original)' : ''}</option>`)}
        </select>
        <label for="scope">Contenido</label>
        <select id="scope">
          <option value="all">Capa completa (estado actual)</option>
          <option value="changes">Solo cambios (+${ch.new} ~${ch.modified} −${ch.deleted})</option>
        </select>
        <label for="name">Nombre del fichero</label>
        <input id="name" .value=${layer.source.fileName ?? layer.name} />
      </div>
      <p class="hint muted">
        ${layer.source.hasZ ? 'La capa es 3D: se conserva la Z. ' : ''}${layer.source.crsGuessed ? 'Atención: el CRS de origen se dedujo automáticamente. ' : ''}KML y GPX
        siempre se exportan en WGS84. «Solo cambios» añade el atributo <code>_cambio</code>.
      </p>
      <footer>
        <button class="outline" @click=${this.close}>Cancelar</button>
        <button class="primary" ?disabled=${this.busy} @click=${this.download}>${icons.download} ${this.busy ? 'Generando…' : 'Descargar'}</button>
      </footer>
    </div>`;
  }

  private close = () => this.fire('me-close-dialog');

  private download = async () => {
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s)!;
    this.busy = true;
    try {
      const errors = await this.editor!.layerErrorCount(this.layerId);
      if (errors && !confirm(`La capa tiene ${errors} error${errors === 1 ? '' : 'es'} de geometría (mira el panel de validación). ¿Descargarla igualmente?`)) return;
      await this.editor!.downloadLayer(this.layerId, {
        format: q<HTMLSelectElement>('#fmt').value as ExportFormat,
        crs: q<HTMLSelectElement>('#crs').value,
        scope: q<HTMLSelectElement>('#scope').value as ExportScope,
        fileName: q<HTMLInputElement>('#name').value.trim() || 'capa',
      });
      this.close();
    } catch (err) {
      this.editor!.message('error', `No se pudo exportar: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.busy = false;
    }
  };
}

/** Configuración del snapping: tolerancia, tipos, matriz de capas y opciones 3D. */
export class MeSnapSettings extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, draft: { state: true } };
  declare draft: SnapConfig | null;
  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      .dialog {
        width: min(760px, 100%);
      }
      fieldset {
        border: 1px solid var(--me-border);
        border-radius: 6px;
        margin: 12px 0 0;
        padding: 8px 12px;
      }
      legend {
        padding: 0 4px;
        color: var(--me-fg-muted);
      }
      .types {
        display: flex;
        gap: 12px;
        flex-wrap: wrap;
      }
      .matrix {
        overflow: auto;
      }
      table {
        border-collapse: collapse;
      }
      th,
      td {
        padding: 4px 6px;
        text-align: center;
        border-bottom: 1px solid var(--me-border);
      }
      th.row {
        text-align: left;
        font-weight: normal;
        white-space: nowrap;
      }
      thead th {
        font-weight: 600;
        font-size: 12px;
        max-width: 110px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ];

  constructor() {
    super();
    this.draft = null;
  }

  protected override editorBound(): void {
    this.draft = this.editor!.getSnapConfig();
  }

  override render() {
    const ed = this.editor;
    const d = this.draft;
    if (!ed || !d) return nothing;
    const layers = ed.getLayers();
    const update = (patch: Partial<SnapConfig>) => (this.draft = { ...d, ...patch });
    const targetsOf = (id: string) => {
      const spec = d.rules[id] ?? d.defaultTargets;
      return new Set(spec.flatMap((t) => (t === '*' ? layers.map((l) => l.id) : t === 'self' ? [id] : [t])));
    };
    const toggle = (src: string, tgt: string, on: boolean) => {
      const set = targetsOf(src);
      if (on) set.add(tgt);
      else set.delete(tgt);
      update({ rules: { ...d.rules, [src]: [...set] } });
    };
    const typesOf = (id: string) => new Set(d.targets[id]?.types ?? d.defaultTypes);
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label="Configurar snapping" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>Snapping</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      <div class="grid">
        <label for="en">Activado</label>
        <input id="en" type="checkbox" .checked=${d.enabled} @change=${(e: Event) => update({ enabled: (e.target as HTMLInputElement).checked })} />
        <label for="tol">Tolerancia</label>
        <span><input id="tol" type="range" min="2" max="30" .value=${String(d.tolerancePx)} @input=${(e: Event) => update({ tolerancePx: Number((e.target as HTMLInputElement).value) })} /> ${d.tolerancePx} px</span>
        <label for="vis">Solo capas visibles</label>
        <input id="vis" type="checkbox" .checked=${d.visibleOnly} @change=${(e: Event) => update({ visibleOnly: (e.target as HTMLInputElement).checked })} />
      </div>

      <fieldset>
        <legend>Tipos de snap por defecto</legend>
        <div class="types">
          ${ALL_SNAP_TYPES.map(
            (t) => html`<label
              ><input
                type="checkbox"
                .checked=${d.defaultTypes.includes(t)}
                @change=${(e: Event) => update({ defaultTypes: (e.target as HTMLInputElement).checked ? [...d.defaultTypes, t] : d.defaultTypes.filter((x) => x !== t) })}
              />
              ${SNAP_LABEL[t]}</label
            >`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>Entre qué capas (fila: capa que editas · columna: capa a la que se engancha)</legend>
        ${layers.length
          ? html`<div class="matrix">
              <table>
                <thead>
                  <tr>
                    <th></th>
                    ${layers.map((l) => html`<th title=${l.name}>${l.name}</th>`)}
                  </tr>
                </thead>
                <tbody>
                  ${layers.map((src) => {
                    const set = targetsOf(src.id);
                    return html`<tr>
                      <th class="row">${src.name}</th>
                      ${layers.map(
                        (tgt) => html`<td>
                          <input type="checkbox" aria-label="${src.name} → ${tgt.name}" .checked=${set.has(tgt.id)} @change=${(e: Event) => toggle(src.id, tgt.id, (e.target as HTMLInputElement).checked)} />
                        </td>`,
                      )}
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>`
          : html`<p class="muted">Carga o crea capas para configurar la matriz.</p>`}
      </fieldset>

      ${layers.length
        ? html`<fieldset>
            <legend>Tipos de snap permitidos hacia cada capa</legend>
            <div class="matrix">
              <table>
                <thead>
                  <tr>
                    <th></th>
                    ${ALL_SNAP_TYPES.map((t) => html`<th>${SNAP_LABEL[t]}</th>`)}
                  </tr>
                </thead>
                <tbody>
                  ${layers.map((l) => {
                    const ts = typesOf(l.id);
                    return html`<tr>
                      <th class="row">${l.name}</th>
                      ${ALL_SNAP_TYPES.map(
                        (t) => html`<td>
                          <input
                            type="checkbox"
                            aria-label="${l.name}: ${SNAP_LABEL[t]}"
                            .checked=${ts.has(t)}
                            @change=${(e: Event) => {
                              const next = new Set(ts);
                              if ((e.target as HTMLInputElement).checked) next.add(t);
                              else next.delete(t);
                              update({ targets: { ...d.targets, [l.id]: { ...d.targets[l.id], types: [...next] } } });
                            }}
                          />
                        </td>`,
                      )}
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>
          </fieldset>`
        : nothing}

      <fieldset>
        <legend>3D</legend>
        <div class="grid">
          <label for="iz">Heredar la Z</label>
          <input id="iz" type="checkbox" .checked=${d.inheritZ} @change=${(e: Event) => update({ inheritZ: (e.target as HTMLInputElement).checked })} />
          <label for="zt">Tolerancia Z</label>
          <span><input id="zt" type="number" step="0.001" min="0" .value=${String(d.zTolerance)} @change=${(e: Event) => update({ zTolerance: Number((e.target as HTMLInputElement).value) || 0 })} /> unidades del dato</span>
        </div>
        <p class="hint muted">Dos elementos que se cruzan en planta solo se consideran conectados si su Z coincide dentro de la tolerancia. Los cruces sin conexión se marcan en rojo al acercar el cursor.</p>
      </fieldset>

      <footer>
        <button class="outline" @click=${() => (this.draft = this.editor!.getSnapConfig())}>Descartar cambios</button>
        <button class="primary" @click=${this.apply}>Aplicar</button>
      </footer>
    </div>`;
  }

  private close = () => this.fire('me-close-dialog');

  private apply = () => {
    if (this.draft) this.editor!.setSnapConfig(this.draft);
    this.fire('me-snap-config-applied', this.draft);
    this.close();
  };
}

/**
 * Pegar con emparejamiento de atributos: para cada campo de la capa de destino, de qué campo copiado
 * toma el valor; y qué campos copiados que no existen se añaden a la capa.
 */
export class MePasteDialog extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, plan: { attribute: false }, mapping: { state: true }, addFields: { state: true } };
  declare plan: PastePlan | null;
  declare mapping: Record<string, string | null>;
  declare addFields: Set<string>;
  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      table {
        border-collapse: collapse;
        width: 100%;
      }
      th,
      td {
        padding: 4px 6px;
        border-bottom: 1px solid var(--me-border);
        text-align: left;
      }
      td select {
        width: 100%;
      }
      fieldset {
        border: 1px solid var(--me-border);
        border-radius: 6px;
        margin: 12px 0 0;
        padding: 8px 12px;
      }
      legend {
        padding: 0 4px;
        color: var(--me-fg-muted);
      }
      .adds {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 14px;
      }
    `,
  ];

  constructor() {
    super();
    this.plan = null;
    this.mapping = {};
    this.addFields = new Set();
  }

  protected override willUpdate(changed: Map<PropertyKey, unknown>): void {
    super.willUpdate(changed);
    if (changed.has('plan') && this.plan) {
      this.mapping = { ...this.plan.mapping };
      this.addFields = new Set(this.plan.unmatchedSource);
    }
  }

  override render() {
    const p = this.plan;
    if (!this.editor || !p) return nothing;
    const used = new Set(Object.values(this.mapping).filter(Boolean));
    const unmatched = p.sourceFields.map((f) => f.name).filter((n) => !used.has(n));
    const n = p.count === 1 ? '1 entidad' : `${p.count} entidades`;
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label="Pegar entidades" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>Pegar ${n} en «${p.targetLayerName}»</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      <p class="hint muted">Los campos no coinciden: elige de qué campo copiado toma su valor cada campo de la capa.${p.rejected ? ` ${p.rejected} entidad${p.rejected === 1 ? '' : 'es'} no se pegará${p.rejected === 1 ? '' : 'n'}: su geometría no encaja en la capa.` : ''}</p>
      ${p.targetFields.length
        ? html`<table>
            <thead>
              <tr><th>Campo de «${p.targetLayerName}»</th><th>Toma el valor de</th></tr>
            </thead>
            <tbody>
              ${p.targetFields.map(
                (t) => html`<tr>
                  <td>${t.name}</td>
                  <td>
                    <select
                      aria-label=${`Origen de ${t.name}`}
                      @change=${(e: Event) => {
                        const v = (e.target as HTMLSelectElement).value;
                        this.mapping = { ...this.mapping, [t.name]: v || null };
                      }}
                    >
                      <option value="" ?selected=${!this.mapping[t.name]}>— vacío —</option>
                      ${p.sourceFields.map((s) => html`<option value=${s.name} ?selected=${this.mapping[t.name] === s.name}>${s.name}</option>`)}
                    </select>
                  </td>
                </tr>`,
              )}
            </tbody>
          </table>`
        : html`<p class="hint">La capa «${p.targetLayerName}» no tiene campos.</p>`}
      ${unmatched.length
        ? html`<fieldset>
            <legend>Campos copiados sin destino: añadirlos a la capa</legend>
            <div class="adds">
              ${unmatched.map(
                (name) => html`<label
                  ><input
                    type="checkbox"
                    .checked=${this.addFields.has(name)}
                    @change=${(e: Event) => {
                      const s = new Set(this.addFields);
                      if ((e.target as HTMLInputElement).checked) s.add(name);
                      else s.delete(name);
                      this.addFields = s;
                    }}
                  />
                  ${name}</label
                >`,
              )}
            </div>
            <p class="hint muted">Los que no marques se pierden al pegar.</p>
          </fieldset>`
        : nothing}
      <footer>
        <button class="outline" @click=${this.close}>Cancelar</button>
        <button class="primary" @click=${this.paste}>${icons.paste} Pegar ${n}</button>
      </footer>
    </div>`;
  }

  private close = () => this.fire('me-close-dialog');

  private paste = () => {
    const used = new Set(Object.values(this.mapping).filter(Boolean));
    this.editor!.paste({ targetLayerId: this.plan!.targetLayerId!, mapping: this.mapping, addFields: [...this.addFields].filter((n) => !used.has(n)) });
    this.close();
  };
}

/** Distancia para «Desplazar en paralelo» y «Zona de influencia», con sus opciones. */
export class MeDistanceDialog extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, kind: { type: String } };
  declare kind: 'offset' | 'buffer';
  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      .grid input[type='text'],
      .grid select {
        width: 100%;
      }
      label.check {
        grid-column: 2;
      }
    `,
  ];

  constructor() {
    super();
    this.kind = 'offset';
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const n = ed.getSelection().length;
    const offset = this.kind === 'offset';
    const polygonLayers = ed.getLayers().filter((l) => l.editable && l.visible && (l.geometryKind === 'Polygon' || l.geometryKind === 'Mixed'));
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${offset ? 'Desplazar en paralelo' : 'Zona de influencia'} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${offset ? 'Desplazar en paralelo' : 'Zona de influencia'} · ${n === 1 ? '1 entidad' : `${n} entidades`}</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.apply();
        }}
      >
        <label for="dist">Distancia (m)</label>
        <input id="dist" type="text" inputmode="decimal" autocomplete="off" placeholder=${offset ? 'p. ej. 5 o -5' : 'p. ej. 10'} />
        ${offset
          ? html`<span></span><p class="hint muted">Positiva: a la izquierda según el sentido de la línea. Negativa: a la derecha.</p>
              <label class="check"><input id="keep" type="checkbox" checked /> Conservar las originales (crear copias)</label>`
          : html`<span></span><p class="hint muted">En polígonos, una distancia negativa los encoge.</p>
              <label for="target">Guardar en</label>
              <select id="target">
                <option value="">Capa nueva</option>
                ${polygonLayers.map((l) => html`<option value=${l.id}>${l.name}</option>`)}
              </select>
              <label for="seg">Segmentos de curva</label>
              <input id="seg" type="text" inputmode="numeric" value="32" />
              <label class="check"><input id="dissolve" type="checkbox" /> Fundir en un solo polígono (sin atributos)</label>`}
        <button type="submit" hidden></button>
      </form>
      <footer>
        <button class="outline" @click=${this.close}>Cancelar</button>
        <button class="primary" @click=${() => this.apply()}>${offset ? 'Desplazar' : 'Crear zona'}</button>
      </footer>
    </div>`;
  }

  protected override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLInputElement>('#dist')?.focus();
  }

  private close = () => this.fire('me-close-dialog');

  private apply(): void {
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s);
    const distance = Number.parseFloat((q<HTMLInputElement>('#dist')?.value ?? '').replace(',', '.'));
    if (!Number.isFinite(distance) || distance === 0) {
      this.editor!.message('warning', 'Indica una distancia en metros distinta de 0.');
      return;
    }
    const done =
      this.kind === 'offset'
        ? this.editor!.offsetSelection({ distance, keepOriginal: q<HTMLInputElement>('#keep')!.checked })
        : this.editor!.bufferSelection({
            distance,
            segments: Number.parseInt(q<HTMLInputElement>('#seg')!.value, 10) || 32,
            dissolve: q<HTMLInputElement>('#dissolve')!.checked,
            targetLayerId: q<HTMLSelectElement>('#target')!.value || null,
          });
    if (done.length) this.close();
  }
}

/** «Ejes de polígonos»: capa de destino y opciones (ramas cortas, solo el eje principal, prolongar). */
export class MeCenterlineDialog extends EditorConsumer {
  static override styles = [
    theme,
    controls,
    dialogStyles,
    css`
      .grid input[type='text'],
      .grid select {
        width: 100%;
      }
      label.check {
        grid-column: 2;
      }
    `,
  ];

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const n = ed.getSelection().length;
    const lineLayers = ed.getLayers().filter((l) => l.editable && l.visible && (l.geometryKind === 'LineString' || l.geometryKind === 'Mixed'));
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label="Ejes de polígonos" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>Ejes de polígonos · ${n === 1 ? '1 polígono' : `${n} polígonos`}</h2>
        <button class="icon" aria-label="Cerrar" @click=${this.close}>${icons.close}</button>
      </header>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.apply();
        }}
      >
        <label for="target">Guardar en</label>
        <select id="target">
          <option value="">Capa nueva</option>
          ${lineLayers.map((l) => html`<option value=${l.id}>${l.name}</option>`)}
        </select>
        <label for="branch">Quitar ramas de menos de (m)</label>
        <input id="branch" type="text" inputmode="decimal" autocomplete="off" placeholder="Automático" />
        <span></span><p class="hint muted">Las ramas sueltas más cortas se quitan. En automático, 1,5 veces el ancho medio del polígono: quita las que van hacia las esquinas y deja los cruces con otras calles.</p>
        ${n > 1 ? html`<label class="check"><input id="merge" type="checkbox" checked /> Unir los polígonos que se tocan (ejes conectados en cruces y T)</label>` : nothing}
        <label class="check"><input id="main" type="checkbox" /> Solo el eje principal (el más largo, sin ramificaciones)</label>
        <label class="check"><input id="extend" type="checkbox" checked /> Prolongar los extremos hasta el borde</label>
        <button type="submit" hidden></button>
      </form>
      <footer>
        <button class="outline" @click=${this.close}>Cancelar</button>
        <button class="primary" @click=${() => this.apply()}>Crear ejes</button>
      </footer>
    </div>`;
  }

  protected override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLSelectElement>('#target')?.focus();
  }

  private close = () => this.fire('me-close-dialog');

  private apply(): void {
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s)!;
    const raw = q<HTMLInputElement>('#branch').value.trim().replace(',', '.');
    const minBranch = raw ? Number.parseFloat(raw) : null;
    if (minBranch !== null && !(minBranch >= 0)) {
      this.editor!.message('warning', 'Indica la longitud mínima de las ramas en metros, o déjala vacía.');
      return;
    }
    const done = this.editor!.centerlineSelection({
      minBranch,
      mainOnly: q<HTMLInputElement>('#main').checked,
      extend: q<HTMLInputElement>('#extend').checked,
      merge: this.renderRoot.querySelector<HTMLInputElement>('#merge')?.checked ?? false,
      targetLayerId: q<HTMLSelectElement>('#target').value || null,
    });
    if (done.length) this.close();
  }
}
