import { css, html } from 'lit';
import type { ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { GEOMETRY_TOOLS } from './geometry-menu.js';
import { t, type UiKey } from '../i18n/index.js';

const TOOLS: Array<{ id: ToolId; key: string; icon: keyof typeof icons }> = [
  { id: 'select', key: 'V', icon: 'select' },
  { id: 'draw-point', key: 'P', icon: 'point' },
  { id: 'draw-line', key: 'L', icon: 'line' },
  { id: 'draw-polygon', key: 'G', icon: 'polygon' },
  { id: 'move', key: 'M', icon: 'move' },
  { id: 'measure', key: 'R', icon: 'ruler' },
  { id: 'info', key: 'I', icon: 'info' },
  { id: 'vertices', key: 'E', icon: 'vertices' },
];

type ToolText = 'label' | 'help';
/** Nombre o ayuda de una herramienta en el idioma activo. */
export const toolText = (id: ToolId, what: ToolText): string => t(`tool.${id}.${what}` as UiKey);

/** Barra de herramientas de edición. */
export class MeToolbar extends EditorConsumer {
  static override properties = { ...EditorConsumer.properties, issuesOpen: { type: Boolean }, geometryOpen: { type: Boolean } };
  /** El menú «Geometría» está abierto. */
  declare geometryOpen: boolean;
  /** El panel de validación está abierto (botón pulsado). */
  declare issuesOpen: boolean;
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 4px;
      }
      .sep {
        height: 1px;
        background: var(--me-border);
        margin: 4px 2px;
      }
      /* También con el puntero encima: en pantallas táctiles el «hover» se queda tras tocar */
      button[aria-pressed='true'],
      button[aria-pressed='true']:hover:not(:disabled) {
        background: var(--me-primary);
        color: var(--me-primary-contrast);
      }
      button.snap[aria-pressed='false'] {
        opacity: 0.6;
      }
      .issues {
        position: relative;
      }
      .issues .count {
        position: absolute;
        top: 0;
        right: 0;
        min-width: 16px;
        padding: 0 4px;
        border-radius: 8px;
        font-size: 10px;
        line-height: 16px;
        text-align: center;
        color: #fff;
        background: var(--me-modified);
        pointer-events: none;
      }
      .issues .count.error {
        background: var(--me-deleted);
      }
      @media (max-width: 640px) {
        .bar {
          flex-direction: row;
          flex-wrap: nowrap;
          overflow-x: auto;
          scrollbar-width: none;
        }
        button.icon {
          padding: 8px;
          flex: none;
        }
        .sep {
          width: 1px;
          height: auto;
          margin: 2px 4px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.issuesOpen = false;
    this.geometryOpen = false;
    this.watch = ['validation-changed', 'tool-changed', 'history-changed', 'selection-changed', 'snap-config-changed', 'selection-mode-changed', 'active-layer-changed', 'layers-changed', 'available-tools-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return html``;
    const tool = ed.getTool();
    const snap = ed.getSnapConfig().enabled;
    const sel = ed.getSelection().length;
    const additive = ed.isAdditiveSelection();
    return html`<div class="bar panel" role="toolbar" aria-label=${t('toolbar.label')}>
      ${TOOLS.filter((tl) => ed.isToolAvailable(tl.id)).map(
        (tl) => html`<button class="icon" title="${toolText(tl.id, 'label')} (${tl.key})" aria-label=${toolText(tl.id, 'label')} aria-pressed=${tool === tl.id} @click=${() => ed.setTool(tl.id)}>
          ${icons[tl.icon]}
        </button>`,
      )}
      <button
        class="icon"
        title=${t('toolbar.geometry.title')}
        aria-label=${t('toolbar.geometry')}
        aria-haspopup="menu"
        aria-expanded=${this.geometryOpen}
        aria-pressed=${this.geometryOpen || GEOMETRY_TOOLS.some((g) => g.id === tool)}
        @click=${() => this.fire('me-toggle-geometry-menu')}
      >
        ${icons.geometry}
      </button>
      <div class="sep"></div>
      <button
        class="icon"
        title=${t(additive ? 'toolbar.additive.on' : 'toolbar.additive.off')}
        aria-label=${t('toolbar.additive')}
        aria-pressed=${additive}
        @click=${() => ed.setAdditiveSelection(!additive)}
      >
        ${icons.selectAdd}
      </button>
      <button class="icon" title="${t('toolbar.delete')} (${t('key.delete')})" aria-label=${t('toolbar.delete')} ?disabled=${!sel} @click=${() => ed.deleteSelected()}>${icons.trash}</button>
      <button class="icon" title="${t('toolbar.undo')} (Ctrl+Z)" aria-label=${t('toolbar.undo')} ?disabled=${!ed.canUndo()} @click=${() => ed.undo()}>${icons.undo}</button>
      <button class="icon" title="${t('toolbar.redo')} (Ctrl+Y)" aria-label=${t('toolbar.redo')} ?disabled=${!ed.canRedo()} @click=${() => ed.redo()}>${icons.redo}</button>
      <div class="sep"></div>
      <button class="icon snap" title="${t(snap ? 'toolbar.snap.on' : 'toolbar.snap.off')} (S)" aria-label="Snapping" aria-pressed=${snap} @click=${() => ed.setSnapping(!snap)}>
        ${icons.magnet}
      </button>
      <button class="icon" title=${t('toolbar.snapSettings')} aria-label=${t('toolbar.snapSettings')} @click=${() => this.fire('me-open-snap-settings')}>${icons.settings}</button>
      <div class="sep"></div>
      ${this.issuesButton()}
    </div>`;
  }

  private issuesButton() {
    const s = this.editor!.getValidationSummary();
    const n = s.errors + s.warnings;
    const title = s.ran ? t('toolbar.validation.summary', { errors: s.errors, warnings: s.warnings }) : t('toolbar.validate');
    return html`<button class="icon issues" title=${title} aria-label=${t('toolbar.validate')} aria-pressed=${!!this.issuesOpen} @click=${() => this.fire('me-toggle-issues-panel')}>
      ${icons.shield}${s.ran && n ? html`<span class="count ${s.errors ? 'error' : ''}" aria-hidden="true">${n > 999 ? '999+' : n}</span>` : ''}
    </button>`;
  }
}
