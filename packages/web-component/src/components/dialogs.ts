import { css, html, nothing } from 'lit';
import type { ExportFormat, ExportScope, LayerInfo, PastePlan, SnapConfig, SnapType, TopologyConfig } from '@map-editor/core';
import { ALL_SNAP_TYPES, defaultExportFormat, EXPORT_FORMATS, hasNoTopology, KNOWN_CRS, layersConnect, setLayersConnect } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

export const dialogStyles = css`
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

const snapLabel = (type: SnapType) => t(`snapType.${type}` as UiKey);

/** Diálogo de exportación: formato, CRS y alcance (todo o solo cambios). */
export class MeExportDialog extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, layerId: { type: String }, groupId: { type: String }, busy: { state: true } };
  declare layerId: string;
  /** Con un grupo: un ZIP con todas sus capas. */
  declare groupId: string;
  declare busy: boolean;
  static override styles = [theme, controls, dialogStyles];

  constructor() {
    super();
    this.layerId = '';
    this.groupId = '';
    this.busy = false;
  }

  override render() {
    const ed = this.editor;
    if (ed && this.groupId) return this.renderGroup();
    const layer = ed?.getLayer(this.layerId);
    if (!ed || !layer) return nothing;
    const ch = ed.store.changeSummary(layer.id);
    const original = defaultExportFormat(layer.source.format);
    const photos = this.editor!.getLayerPhotos(layer.id).length;
    const tag = ` (${t(layer.source.format === 'memory' || layer.source.format === 'ogcapi' ? 'export.recommended' : 'export.original')})`;
    const crsOptions = KNOWN_CRS.some((c) => c.code === layer.source.crs) ? KNOWN_CRS : [{ code: layer.source.crs, name: t('export.originalCrs') }, ...KNOWN_CRS];
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('layers.downloadLayer')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('export.title', { name: layer.name })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <div class="grid">
        <label for="fmt">${t('export.format')}</label>
        <select id="fmt">
          ${EXPORT_FORMATS.map((f) => html`<option value=${f.id} ?selected=${f.id === original}>${f.name}${f.id === original ? tag : ''}</option>`)}
        </select>
        <label for="crs">${t('export.crs')}</label>
        <select id="crs">
          ${crsOptions.map((c) => html`<option value=${c.code} ?selected=${c.code === layer.source.crs}>${c.code} · ${c.name}${c.code === layer.source.crs ? ` (${t('export.original')})` : ''}</option>`)}
        </select>
        <label for="scope">${t('export.scope')}</label>
        <select id="scope">
          <option value="all">${t('export.scope.all')}</option>
          <option value="changes">${t('export.scope.changes')} (+${ch.new} ~${ch.modified} −${ch.deleted})</option>
        </select>
        <label for="name">${t('export.fileName')}</label>
        <input id="name" .value=${layer.source.fileName ?? layer.name} />
        ${photos
          ? html`<span></span>
              <label class="check" style="display:flex;align-items:center;gap:8px"><input id="photos" type="checkbox" checked style="width:18px;height:18px" />${t('export.photos', { count: photos })}</label>`
          : nothing}
      </div>
      <p class="hint muted">
        ${layer.source.hasZ ? t('export.hint.z') + ' ' : ''}${layer.source.crsGuessed ? t('export.hint.crsGuessed') + ' ' : ''}${t('export.hint')} <code>_cambio</code>.
      </p>
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" ?disabled=${this.busy} @click=${this.download}>${icons.download} ${t(this.busy ? 'export.generating' : 'layers.download')}</button>
      </footer>
    </div>`;
  }

  /** Descarga de un grupo: formato y CRS de cada capa salvo que se elija uno para todas. */
  private renderGroup() {
    const ed = this.editor!;
    const group = ed.getLayerGroups().find((g) => g.id === this.groupId);
    if (!group) return nothing;
    const ids = ed.getLayerGroupLayers(group.id);
    const ch = ids.map((id) => ed.store.changeSummary(id)).reduce((a, c) => ({ new: a.new + c.new, modified: a.modified + c.modified, deleted: a.deleted + c.deleted }), { new: 0, modified: 0, deleted: 0 });
    const photos = ids.reduce((n, id) => n + ed.getLayerPhotos(id).length, 0);
    const hasZ = ids.some((id) => ed.getLayer(id)?.source.hasZ);
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('group.download')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('export.groupTitle', { name: group.name })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <div class="grid">
        <label for="fmt">${t('export.format')}</label>
        <select id="fmt">
          <option value="" selected>${t('export.eachFormat')}</option>
          ${EXPORT_FORMATS.map((f) => html`<option value=${f.id}>${f.name}</option>`)}
        </select>
        <label for="crs">${t('export.crs')}</label>
        <select id="crs">
          <option value="" selected>${t('export.eachCrs')}</option>
          ${KNOWN_CRS.map((c) => html`<option value=${c.code}>${c.code} · ${c.name}</option>`)}
        </select>
        <label for="scope">${t('export.scope')}</label>
        <select id="scope">
          <option value="all">${t('export.scope.all')}</option>
          <option value="changes">${t('export.scope.changes')} (+${ch.new} ~${ch.modified} −${ch.deleted})</option>
        </select>
        <label for="name">${t('export.fileName')}</label>
        <input id="name" .value=${group.name} />
        ${photos
          ? html`<span></span>
              <label class="check" style="display:flex;align-items:center;gap:8px"><input id="photos" type="checkbox" checked style="width:18px;height:18px" />${t('export.photos', { count: photos })}</label>`
          : nothing}
      </div>
      <p class="hint muted">${t('export.groupHint', { count: ids.length })} ${hasZ ? t('export.hint.z') + ' ' : ''}${t('export.hint')} <code>_cambio</code>.</p>
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" ?disabled=${this.busy} @click=${this.downloadGroup}>${icons.download} ${t(this.busy ? 'export.generating' : 'layers.download')}</button>
      </footer>
    </div>`;
  }

  private downloadGroup = async () => {
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s)!;
    const ed = this.editor!;
    this.busy = true;
    try {
      let errors = 0;
      for (const id of ed.getLayerGroupLayers(this.groupId)) errors += await ed.layerErrorCount(id);
      if (errors && !confirm(t('export.confirmErrors', { count: errors }))) return;
      const format = q<HTMLSelectElement>('#fmt').value as ExportFormat | '';
      const crs = q<HTMLSelectElement>('#crs').value;
      await ed.downloadLayerGroup(this.groupId, {
        ...(format ? { format } : {}),
        ...(crs ? { crs } : {}),
        scope: q<HTMLSelectElement>('#scope').value as ExportScope,
        fileName: q<HTMLInputElement>('#name').value.trim() || 'grupo',
        photos: !!this.renderRoot.querySelector<HTMLInputElement>('#photos')?.checked,
      });
      this.close();
    } catch (err) {
      ed.message('error', t('export.failed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      this.busy = false;
    }
  };

  private close = () => this.fire('me-close-dialog');

  private download = async () => {
    const q = <T extends HTMLElement>(s: string) => this.renderRoot.querySelector<T>(s)!;
    this.busy = true;
    try {
      const errors = await this.editor!.layerErrorCount(this.layerId);
      if (errors && !confirm(t('export.confirmErrors', { count: errors }))) return;
      await this.editor!.downloadLayer(this.layerId, {
        format: q<HTMLSelectElement>('#fmt').value as ExportFormat,
        crs: q<HTMLSelectElement>('#crs').value,
        scope: q<HTMLSelectElement>('#scope').value as ExportScope,
        fileName: q<HTMLInputElement>('#name').value.trim() || 'capa',
        photos: !!this.renderRoot.querySelector<HTMLInputElement>('#photos')?.checked,
      });
      this.close();
    } catch (err) {
      this.editor!.message('error', t('export.failed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      this.busy = false;
    }
  };
}

/** Configuración del snapping: tolerancia, tipos, matriz de capas y opciones 3D. */
export class MeSnapSettings extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, draft: { state: true }, tab: { state: true } };
  declare draft: SnapConfig | null;
  declare tab: 'snap' | 'topology';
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
        /* Un fieldset mide por defecto lo que su contenido más ancho: las tablas desplazarían todo el diálogo */
        min-width: 0;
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
      .grid > * {
        min-width: 0;
      }
      .grid input[type='number'] {
        width: 7em;
      }
      .tabs {
        display: flex;
        gap: 4px;
        border-bottom: 1px solid var(--me-border);
        margin-bottom: 8px;
      }
      .tabs button {
        border: none;
        border-bottom: 2px solid transparent;
        border-radius: 0;
        background: none;
        padding: 8px 12px;
        min-height: 40px;
      }
      .tabs button[aria-selected='true'] {
        border-bottom-color: var(--me-primary);
        font-weight: 600;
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
    this.tab = 'snap';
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
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('toolbar.snapSettings')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('topo.dialogTitle')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <div class="tabs" role="tablist">
        <button role="tab" data-tab="snap" aria-selected=${this.tab === 'snap'} @click=${() => (this.tab = 'snap')}>Snapping</button>
        <button role="tab" data-tab="topology" aria-selected=${this.tab === 'topology'} @click=${() => (this.tab = 'topology')}>${t('topo.tab')}</button>
      </div>
      ${this.tab === 'topology'
        ? this.renderTopology(d, layers)
        : html`<div class="grid">
        <label for="en">${t('snapCfg.enabled')}</label>
        <input id="en" type="checkbox" .checked=${d.enabled} @change=${(e: Event) => update({ enabled: (e.target as HTMLInputElement).checked })} />
        <label for="tol">${t('snapCfg.tolerance')}</label>
        <span><input id="tol" type="range" min="2" max="30" .value=${String(d.tolerancePx)} @input=${(e: Event) => update({ tolerancePx: Number((e.target as HTMLInputElement).value) })} /> ${d.tolerancePx} px</span>
        <label for="vis">${t('snapCfg.visibleOnly')}</label>
        <input id="vis" type="checkbox" .checked=${d.visibleOnly} @change=${(e: Event) => update({ visibleOnly: (e.target as HTMLInputElement).checked })} />
      </div>

      <fieldset>
        <legend>${t('snapCfg.defaultTypes')}</legend>
        <div class="types">
          ${ALL_SNAP_TYPES.map(
            (t) => html`<label
              ><input
                type="checkbox"
                .checked=${d.defaultTypes.includes(t)}
                @change=${(e: Event) => update({ defaultTypes: (e.target as HTMLInputElement).checked ? [...d.defaultTypes, t] : d.defaultTypes.filter((x) => x !== t) })}
              />
              ${snapLabel(t)}</label
            >`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>${t('snapCfg.matrix')}</legend>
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
          : html`<p class="muted">${t('snapCfg.noLayers')}</p>`}
      </fieldset>

      ${layers.length
        ? html`<fieldset>
            <legend>${t('snapCfg.layerTypes')}</legend>
            <div class="matrix">
              <table>
                <thead>
                  <tr>
                    <th></th>
                    ${ALL_SNAP_TYPES.map((st) => html`<th>${snapLabel(st)}</th>`)}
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
                            aria-label="${l.name}: ${snapLabel(t)}"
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
          <label for="iz">${t('snapCfg.inheritZ')}</label>
          <input id="iz" type="checkbox" .checked=${d.inheritZ} @change=${(e: Event) => update({ inheritZ: (e.target as HTMLInputElement).checked })} />
          <label for="zt">${t('snapCfg.zTolerance')}</label>
          <span><input id="zt" type="number" step="0.001" min="0" .value=${String(d.zTolerance)} @change=${(e: Event) => update({ zTolerance: Number((e.target as HTMLInputElement).value) || 0 })} /> ${t('snapCfg.dataUnits')}</span>
        </div>
        <p class="hint muted">${t('snapCfg.zHint')}</p>
      </fieldset>

      `}
      <footer>
        <button class="outline" @click=${() => (this.draft = this.editor!.getSnapConfig())}>${t('snapCfg.discard')}</button>
        <button class="primary" @click=${this.apply}>${t('common.apply')}</button>
      </footer>
    </div>`;
  }

  /** Pestaña «Topología»: activar la edición topológica, tolerancia y qué capas forman nodo entre sí. */
  private renderTopology(d: SnapConfig, layers: LayerInfo[]) {
    const topo = d.topology;
    const ids = layers.map((l) => l.id);
    const set = (patch: Partial<TopologyConfig>) => (this.draft = { ...d, topology: { ...topo, ...patch } });
    return html`<div class="grid">
        <label for="topo-en">${t('topo.enabled')}</label>
        <input id="topo-en" type="checkbox" .checked=${topo.enabled} @change=${(e: Event) => set({ enabled: (e.target as HTMLInputElement).checked })} />
        <label for="topo-tol">${t('topo.tolerance')}</label>
        <span><input id="topo-tol" type="number" step="0.001" min="0" .value=${String(topo.tolerance)} @change=${(e: Event) => set({ tolerance: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) })} /> m</span>
      </div>
      <p class="hint muted">${t('topo.hint')}</p>
      <fieldset>
        <legend>${t('topo.matrix')}</legend>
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
                    ${layers.map(
                      (a) => html`<tr>
                        <th class="row">${a.name}${hasNoTopology(topo, a.id, ids) ? html` <small class="muted">· ${t('topo.none')}</small>` : nothing}</th>
                        ${layers.map(
                          (b) => html`<td>
                            <input
                              type="checkbox"
                              aria-label="${a.name} ↔ ${b.name}"
                              .checked=${layersConnect(topo, a.id, b.id)}
                              @change=${(e: Event) => (this.draft = { ...d, topology: setLayersConnect(topo, a.id, b.id, (e.target as HTMLInputElement).checked) })}
                            />
                          </td>`,
                        )}
                      </tr>`,
                    )}
                  </tbody>
                </table>
              </div>
              <p class="hint muted">${t('topo.matrix.hint')}</p>`
          : html`<p class="muted">${t('snapCfg.noLayers')}</p>`}
      </fieldset>`;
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
    const n = t('features', { count: p.count });
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('paste.label')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('paste.title', { features: n, layer: p.targetLayerName })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <p class="hint muted">${t('paste.hint')}${p.rejected ? ` ${t('paste.rejected', { count: p.rejected })}` : ''}</p>
      ${p.targetFields.length
        ? html`<table>
            <thead>
              <tr><th>${t('paste.targetField', { layer: p.targetLayerName })}</th><th>${t('paste.sourceField')}</th></tr>
            </thead>
            <tbody>
              ${p.targetFields.map(
                (tf) => html`<tr>
                  <td>${tf.name}</td>
                  <td>
                    <select
                      aria-label=${t('paste.sourceOf', { name: tf.name })}
                      @change=${(e: Event) => {
                        const v = (e.target as HTMLSelectElement).value;
                        this.mapping = { ...this.mapping, [tf.name]: v || null };
                      }}
                    >
                      <option value="" ?selected=${!this.mapping[tf.name]}>— ${t('paste.empty')} —</option>
                      ${p.sourceFields.map((s) => html`<option value=${s.name} ?selected=${this.mapping[tf.name] === s.name}>${s.name}</option>`)}
                    </select>
                  </td>
                </tr>`,
              )}
            </tbody>
          </table>`
        : html`<p class="hint">${t('paste.noFields', { layer: p.targetLayerName })}</p>`}
      ${unmatched.length
        ? html`<fieldset>
            <legend>${t('paste.addFields')}</legend>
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
            <p class="hint muted">${t('paste.addFields.hint')}</p>
          </fieldset>`
        : nothing}
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" @click=${this.paste}>${icons.paste} ${t('paste.button', { features: n })}</button>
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
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t(offset ? 'offset.title' : 'buffer.title')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t(offset ? 'offset.title' : 'buffer.title')} · ${t('features', { count: n })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.apply();
        }}
      >
        <label for="dist">${t('numeric.distance')}</label>
        <input id="dist" type="text" inputmode="decimal" autocomplete="off" placeholder=${t(offset ? 'offset.placeholder' : 'buffer.placeholder')} />
        ${offset
          ? html`<span></span><p class="hint muted">${t('offset.hint')}</p>
              <label class="check"><input id="keep" type="checkbox" checked /> ${t('offset.keep')}</label>`
          : html`<span></span><p class="hint muted">${t('buffer.hint')}</p>
              <label for="target">${t('dialog.saveIn')}</label>
              <select id="target">
                <option value="">${t('dialog.newLayer')}</option>
                ${polygonLayers.map((l) => html`<option value=${l.id}>${l.name}</option>`)}
              </select>
              <label for="seg">${t('buffer.segments')}</label>
              <input id="seg" type="text" inputmode="numeric" value="32" />
              <label class="check"><input id="dissolve" type="checkbox" /> ${t('buffer.dissolve')}</label>`}
        <button type="submit" hidden></button>
      </form>
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" @click=${() => this.apply()}>${t(offset ? 'offset.apply' : 'buffer.apply')}</button>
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
      this.editor!.message('warning', t('offset.invalid'));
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
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('centerline.title')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('centerline.title')} · ${t('polygons', { count: n })}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <form
        class="grid"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.apply();
        }}
      >
        <label for="target">${t('dialog.saveIn')}</label>
        <select id="target">
          <option value="">${t('dialog.newLayer')}</option>
          ${lineLayers.map((l) => html`<option value=${l.id}>${l.name}</option>`)}
        </select>
        <label for="branch">${t('centerline.branch')}</label>
        <input id="branch" type="text" inputmode="decimal" autocomplete="off" placeholder=${t('centerline.auto')} />
        <span></span><p class="hint muted">${t('centerline.branch.hint')}</p>
        ${n > 1 ? html`<label class="check"><input id="merge" type="checkbox" checked /> ${t('centerline.merge')}</label>` : nothing}
        <label class="check"><input id="main" type="checkbox" /> ${t('centerline.main')}</label>
        <label class="check"><input id="extend" type="checkbox" checked /> ${t('centerline.extend')}</label>
        <button type="submit" hidden></button>
      </form>
      <footer>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" @click=${() => this.apply()}>${t('centerline.apply')}</button>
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
      this.editor!.message('warning', t('centerline.invalid'));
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
