import { css, html, nothing } from 'lit';
import { DEFAULT_VALIDATION_CONFIG, RULE_INFO, RULES, type IssueSeverity, type RuleId, type ValidationConfig, type ValidationIssue, type ValidationScope } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';

/** Incidencias que se listan por grupo antes de «ver más». */
const GROUP_LIMIT = 100;

const scope = (id: ValidationScope) => ({
  id,
  get label() {
    return t(`validation.scope.${id}` as UiKey);
  },
});
const SCOPES: Array<{ id: ValidationScope; readonly label: string }> = [scope('active'), scope('visible'), scope('all'), scope('selection'),
];

/**
 * Panel de validación: valida las geometrías, lista las incidencias agrupadas por regla y permite
 * ir a cada una, arreglarla (una o todas las de la regla) o darla por buena.
 */
export class MeIssuesPanel extends EditorConsumer {
  static override properties = {
    ...EditorConsumer.properties,
    collapsible: { type: Boolean },
    collapsed: { type: Boolean },
    scope: { state: true },
    severity: { state: true },
    showIgnored: { state: true },
    expanded: { state: true },
    choosing: { state: true },
  };
  /** En pantallas estrechas el panel se puede plegar (solo cabecera). */
  declare collapsible: boolean;
  declare collapsed: boolean;
  declare scope: ValidationScope;
  declare severity: IssueSeverity | 'all';
  declare showIgnored: boolean;
  /** Grupos en los que se ha pedido ver todas las incidencias. */
  declare expanded: Set<RuleId>;
  /** Incidencia (de una regla manual) cuyas opciones de arreglo se están mostrando. */
  declare choosing: string | null;

  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
      }
      header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--me-border);
        flex-wrap: wrap;
      }
      header .spacer {
        flex: 1;
      }
      .counts {
        display: inline-flex;
        gap: 4px;
      }
      .badge.error {
        background: var(--me-deleted);
      }
      .badge.warning {
        background: var(--me-modified);
      }
      .badge.ignored {
        background: var(--me-fg-muted);
      }
      .controls {
        display: flex;
        align-items: center;
        gap: 6px 10px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--me-border);
        flex-wrap: wrap;
      }
      .controls label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .scroll {
        overflow: auto;
        flex: 1;
        min-height: 0;
        -webkit-overflow-scrolling: touch;
        overscroll-behavior: contain;
      }
      .empty {
        padding: 14px 12px;
        margin: 0;
      }
      .group {
        border-bottom: 1px solid var(--me-border);
      }
      .group-head {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        background: var(--me-bg-alt);
        position: sticky;
        top: 0;
        z-index: 1;
        flex-wrap: wrap;
      }
      .group-head strong {
        flex: 1;
        min-width: 12em;
      }
      .group-head small {
        display: block;
        font-weight: normal;
        color: var(--me-fg-muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 10px;
        border-top: 1px solid var(--me-border);
        cursor: pointer;
      }
      li:hover {
        background: var(--me-bg-alt);
      }
      li.active {
        background: color-mix(in srgb, #ffb400 28%, transparent);
      }
      /* Reglas que se arreglan eligiendo a mano: en amarillo y con «!» */
      .group.manual .group-head {
        background: color-mix(in srgb, #fdd835 38%, var(--me-bg-alt));
      }
      .group.manual li {
        border-left: 4px solid #fdd835;
        flex-wrap: wrap;
      }
      .choices {
        flex-basis: 100%;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 4px 0 6px 18px;
      }
      .choices p {
        margin: 0;
        font-size: 12px;
        color: var(--me-fg-muted);
      }
      .choices button {
        justify-content: flex-start;
        text-align: left;
        white-space: normal;
      }
      li.ignored .text {
        opacity: 0.55;
        text-decoration: line-through;
      }
      .dot {
        flex: none;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--me-modified);
      }
      .dot.error {
        background: var(--me-deleted);
      }
      .text {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .text small {
        display: block;
        color: var(--me-fg-muted);
      }
      .item-actions {
        display: flex;
        gap: 2px;
        flex: none;
      }
      .more {
        padding: 6px 10px;
      }
      .ok {
        color: var(--me-new);
        font-weight: 600;
      }
      @media (max-width: 640px) {
        .group-head small {
          display: none;
        }
        li {
          padding: 6px 10px;
        }
        .item-actions button {
          padding: 8px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.collapsible = false;
    this.collapsed = false;
    this.scope = 'active';
    this.severity = 'all';
    this.showIgnored = false;
    this.expanded = new Set();
    this.choosing = null;
    this.watch = ['validation-changed', 'issue-focused', 'layers-changed', 'active-layer-changed', 'selection-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const s = ed.getValidationSummary();
    return html`
      <header>
        <h3>${t('validation.title')}</h3>
        ${s.ran
          ? html`<span class="counts">
              <span class="badge error" title=${t('validation.errors')}>${s.errors}</span>
              <span class="badge warning" title=${t('validation.warnings')}>${s.warnings}</span>
              ${s.ignored ? html`<span class="badge ignored" title=${t('validation.ignored')}>${s.ignored}</span>` : nothing}
            </span>`
          : nothing}
        <span class="spacer"></span>
        <button class="icon" title=${t('validation.settings')} aria-label=${t('validation.settings')} @click=${() => this.fire('me-open-validation-settings')}>${icons.settings}</button>
        ${this.collapsible
          ? html`<button class="icon" title=${t(this.collapsed ? 'validation.show' : 'validation.hide')} aria-label=${t(this.collapsed ? 'validation.show' : 'validation.hide')} aria-expanded=${!this.collapsed} @click=${() => this.fire('me-toggle-issues')}>
              ${this.collapsed ? icons.up : icons.down}
            </button>`
          : nothing}
        <button class="icon" title=${t('validation.close')} aria-label=${t('validation.close')} @click=${() => this.fire('me-close-issues')}>${icons.close}</button>
      </header>
      ${this.collapsed ? nothing : html`${this.renderControls(s.ran)}<div class="scroll">${this.renderBody(s.ran)}</div>`}
    `;
  }

  private renderControls(ran: boolean) {
    const ed = this.editor!;
    const hasSel = ed.getSelection().length > 0;
    return html`<div class="controls">
      <select aria-label=${t('validation.what')} .value=${this.scope} @change=${(e: Event) => (this.scope = (e.target as HTMLSelectElement).value as ValidationScope)}>
        ${SCOPES.map((o) => html`<option value=${o.id} ?selected=${o.id === this.scope} ?disabled=${o.id === 'selection' && !hasSel}>${o.label}</option>`)}
      </select>
      <button class="primary" @click=${() => void ed.validate({ scope: this.scope })}>${icons.shield} ${t('validation.run')}</button>
      ${ran
        ? html`
            <select aria-label=${t('validation.level')} .value=${this.severity} @change=${(e: Event) => (this.severity = (e.target as HTMLSelectElement).value as IssueSeverity | 'all')}>
              <option value="all">${t('validation.level.all')}</option>
              <option value="error">${t('validation.level.error')}</option>
              <option value="warning">${t('validation.level.warning')}</option>
            </select>
            <label><input type="checkbox" .checked=${this.showIgnored} @change=${(e: Event) => (this.showIgnored = (e.target as HTMLInputElement).checked)} /> ${t('validation.showIgnored')}</label>
            <select
              aria-label=${t('validation.report')}
              title=${t('validation.report.title')}
              @change=${(e: Event) => {
                const sel = e.target as HTMLSelectElement;
                if (sel.value === 'csv' || sel.value === 'geojson') ed.downloadIssueReport(sel.value);
                sel.value = '';
              }}
            >
              <option value="" selected>${t('validation.report')}…</option>
              <option value="csv">${t('validation.report.csv')}</option>
              <option value="geojson">${t('validation.report.geojson')}</option>
            </select>
          `
        : nothing}
    </div>`;
  }

  private renderBody(ran: boolean) {
    const ed = this.editor!;
    if (!ran) {
      return html`<p class="empty muted">
        ${t('validation.intro.before')} <strong>${t('validation.run')}</strong>${t('validation.intro.after')}
        ${icons.settings}.
      </p>`;
    }
    const issues = ed.getIssues({ includeIgnored: this.showIgnored }).filter((i) => this.severity === 'all' || i.severity === this.severity);
    const layers = ed.getValidationSummary().layerIds.map((id) => ed.getLayer(id)?.name).filter(Boolean);
    const where = html`<p class="empty muted">${t('validation.validated', { layers: layers.join(', ') || '—' })}</p>`;
    if (!issues.length) {
      return html`<p class="empty"><span class="ok">✓ ${t('validation.none')}</span>${this.severity !== 'all' ? ` ${t('validation.none.level')}` : ''}.</p>
        ${where}`;
    }
    const groups = new Map<RuleId, ValidationIssue[]>();
    for (const i of issues) groups.set(i.rule, [...(groups.get(i.rule) ?? []), i]);
    const focused = ed.getFocusedIssue();
    return html`${RULES.filter((r) => groups.has(r.id)).map((r) => this.renderGroup(r.id, groups.get(r.id)!, focused))} ${where}`;
  }

  private renderGroup(rule: RuleId, issues: ValidationIssue[], focused: string | null) {
    const ed = this.editor!;
    const info = RULE_INFO[rule];
    // Las reglas manuales no entran en «Arreglar todas»: cada una se arregla eligiendo una opción
    const fixable = info.manual ? [] : issues.filter((i) => i.fixable && !i.ignored && ed.getLayer(i.layerId)?.editable);
    const shown = this.expanded.has(rule) ? issues : issues.slice(0, GROUP_LIMIT);
    return html`<section class="group ${info.manual ? 'manual' : ''}" data-rule=${rule}>
      <div class="group-head">
        <span class="dot ${info.severity}" aria-hidden="true"></span>
        <strong title=${info.description}>${info.label}${info.manual ? ' !' : ''} (${issues.length})<small>${info.description}</small></strong>
        ${fixable.length > 1
          ? html`<button class="outline" title=${t('validation.fixAll.title', { fix: info.fixLabel ?? '' })} @click=${() => ed.fixIssues(fixable.map((i) => i.id))}>${t('validation.fixAll', { count: fixable.length })}</button>`
          : nothing}
      </div>
      <ul>
        ${shown.map((i) => this.renderIssue(i, i.id === focused))}
      </ul>
      ${shown.length < issues.length
        ? html`<div class="more"><button class="outline" @click=${() => (this.expanded = new Set([...this.expanded, rule]))}>${t('validation.more', { count: issues.length - shown.length })}</button></div>`
        : nothing}
    </section>`;
  }

  private renderIssue(i: ValidationIssue, active: boolean) {
    const ed = this.editor!;
    const layer = ed.getLayer(i.layerId);
    const f = ed.store.getFeature(i.layerId, i.featureId);
    const who = f?.sourceId !== undefined ? `id ${f.sourceId}` : t(f?.status === 'new' ? 'validation.newFeature' : 'validation.feature');
    const manual = !!RULE_INFO[i.rule].manual;
    const canFix = i.fixable && !i.ignored && (manual || !!layer?.editable);
    const choosing = manual && this.choosing === i.id;
    return html`<li class="${active ? 'active' : ''} ${i.ignored ? 'ignored' : ''}" data-issue=${i.id} @click=${() => ed.focusIssue(i.id)}>
      <span class="dot ${i.severity}" aria-hidden="true"></span>
      <span class="text">${i.message}<small>${layer?.name ?? ''} · ${who}${i.path ? ` · ${t('validation.vertexN', { n: (i.path.at(-1) ?? 0) + 1 })}` : ''}</small></span>
      <span class="item-actions" @click=${(e: Event) => e.stopPropagation()}>
        ${canFix
          ? manual
            ? html`<button class="outline" title=${RULE_INFO[i.rule].fixLabel ?? t('validation.fix')} aria-expanded=${choosing} @click=${() => {
                this.choosing = choosing ? null : i.id;
                ed.focusIssue(i.id);
              }}>${t('validation.fixChoose')}</button>`
            : html`<button class="outline" title=${RULE_INFO[i.rule].fixLabel ?? t('validation.fix')} @click=${() => ed.fixIssue(i.id)}>${t('validation.fix')}</button>`
          : nothing}
        <button class="icon" title=${t(i.ignored ? 'validation.unignore.title' : 'validation.ignore.title')} aria-label=${t(i.ignored ? 'validation.unignore' : 'validation.ignore')} @click=${() => ed.setIssueIgnored(i.id, !i.ignored)}>
          ${i.ignored ? icons.eye : icons.eyeOff}
        </button>
      </span>
      ${choosing ? this.renderChoices(i) : nothing}
    </li>`;
  }

  /** Opciones para arreglar a mano un solape o un hueco: qué polígono se queda la zona. */
  private renderChoices(i: ValidationIssue) {
    const ed = this.editor!;
    const options = ed.getIssueFixOptions(i.id);
    return html`<div class="choices" role="group" aria-label=${RULE_INFO[i.rule].fixLabel ?? ''} @click=${(e: Event) => e.stopPropagation()}>
      <p>${RULE_INFO[i.rule].fixLabel}:</p>
      ${options.map(
        (o, n) => html`<button class="outline" data-option=${n} ?disabled=${!!o.disabled} title=${o.disabled ?? o.label} @click=${() => {
          if (ed.applyIssueFixOption(i.id, n)) this.choosing = null;
        }}>${o.label}</button>`,
      )}
    </div>`;
  }

  protected override updated(): void {
    // Mantener visible la incidencia marcada (p. ej. tras elegirla en el mapa o por API)
    const id = this.editor?.getFocusedIssue();
    if (id && id !== this.lastFocused) {
      const li = [...this.renderRoot.querySelectorAll<HTMLElement>('li[data-issue]')].find((el) => el.dataset.issue === id);
      li?.scrollIntoView({ block: 'nearest' });
    }
    this.lastFocused = id ?? null;
  }

  private lastFocused: string | null = null;
}

const NUMBERS: Array<{ key: 'xyTolerance' | 'zTolerance' | 'minLength' | 'minArea' | 'spikeAngle' | 'zJump' | 'dangleDistance' | 'maxGapWidth'; unit: string }> = [
  { key: 'xyTolerance', unit: 'm' },
  { key: 'zTolerance', unit: 'm' },
  { key: 'minLength', unit: 'm' },
  { key: 'minArea', unit: 'm²' },
  { key: 'spikeAngle', unit: '°' },
  { key: 'zJump', unit: 'm' },
  { key: 'dangleDistance', unit: 'm' },
  { key: 'maxGapWidth', unit: 'm' },
];

/** Configuración de la validación: tolerancias XY y Z, mínimos y reglas activas. */
export class MeValidationSettings extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, draft: { state: true } };
  declare draft: ValidationConfig | null;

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
        width: min(620px, 100%);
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
      h2 {
        font-size: 16px;
        margin: 0;
      }
      .grid {
        display: grid;
        grid-template-columns: minmax(110px, auto) minmax(0, 1fr);
        gap: 8px 12px;
        align-items: center;
      }
      .grid input {
        width: 9em;
      }
      .grid small {
        display: block;
        color: var(--me-fg-muted);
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
      .rules label {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        padding: 3px 0;
      }
      .rules small {
        display: block;
        color: var(--me-fg-muted);
      }
      .dot {
        flex: none;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        margin-top: 4px;
        background: var(--me-modified);
      }
      .dot.error {
        background: var(--me-deleted);
      }
      footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 16px;
        flex-wrap: wrap;
      }
      footer .spacer {
        flex: 1;
      }
    `,
  ];

  constructor() {
    super();
    this.draft = null;
  }

  protected override editorBound(): void {
    this.draft = this.editor!.getValidationConfig();
  }

  override render() {
    const d = this.draft;
    if (!this.editor || !d) return nothing;
    return html`<div class="dialog panel" role="dialog" aria-modal="true" aria-label=${t('validation.settings')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h2>${t('validation.settings.title')}</h2>
        <button class="icon" aria-label=${t('common.close')} @click=${this.close}>${icons.close}</button>
      </header>
      <div class="grid">
        ${NUMBERS.map(
          (n) => html`<label for=${n.key}>${t(`validation.cfg.${n.key}` as UiKey)}</label>
            <span
              ><input
                id=${n.key}
                type="number"
                min="0"
                step="any"
                .value=${String(d[n.key])}
                @change=${(e: Event) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(v) && v >= 0) this.draft = { ...d, [n.key]: v };
                }}
              />
              ${n.unit}<small>${t(`validation.cfg.${n.key}.hint` as UiKey)}</small></span
            >`,
        )}
      </div>
      <fieldset class="rules">
        <legend>${t('validation.rules')}</legend>
        ${RULES.map(
          (r) => html`<label>
            <input
              type="checkbox"
              .checked=${d.rules[r.id] !== false}
              @change=${(e: Event) => (this.draft = { ...d, rules: { ...d.rules, [r.id]: (e.target as HTMLInputElement).checked } })}
            />
            <span class="dot ${r.severity}" title=${t(r.severity === 'error' ? 'validation.error' : 'validation.warning')}></span>
            <span>${r.label}${r.fixLabel ? html` <span class="muted">· ${t('validation.fixLabel')}: ${r.fixLabel.toLowerCase()}</span>` : nothing}<small>${r.description}</small></span>
          </label>`,
        )}
      </fieldset>
      <footer>
        <button class="outline" @click=${() => (this.draft = structuredClone(DEFAULT_VALIDATION_CONFIG))}>
          Valores por defecto
        </button>
        <span class="spacer"></span>
        <button class="outline" @click=${this.close}>${t('common.cancel')}</button>
        <button class="primary" @click=${this.save}>${t('common.save')}</button>
      </footer>
    </div>`;
  }

  private close = () => this.fire('me-close-dialog');

  private save = async () => {
    // Leer también un valor tecleado sin salir del campo
    const d = { ...this.draft! };
    for (const n of NUMBERS) {
      const v = Number(this.renderRoot.querySelector<HTMLInputElement>(`#${n.key}`)?.value);
      if (Number.isFinite(v) && v >= 0) d[n.key] = v;
    }
    this.close();
    await this.editor!.setValidationConfig(d);
  };
}
