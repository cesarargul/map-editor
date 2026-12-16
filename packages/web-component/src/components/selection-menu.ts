import { css, html, nothing } from 'lit';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t } from '../i18n/index.js';
import { toolText } from './toolbar.js';

/**
 * Menú de selección (se abre con la flecha junto a «Seleccionar»): la herramienta, el modo «Añadir
 * a la selección» y las selecciones por topología o por capa. Muestra por qué no se puede usar cada una.
 */
export class MeSelectionMenu extends EditorConsumer {
  static override styles = [
    theme,
    controls,
    css`
      :host {
        display: block;
      }
      .menu {
        padding: 6px 0;
        max-height: inherit;
        overflow: auto;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 6px 4px 12px;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0 4px;
      }
      .item {
        width: 100%;
        text-align: left;
        align-items: flex-start;
        padding: 8px;
        gap: 10px;
      }
      .item svg {
        flex: none;
        width: 20px;
        height: 20px;
        margin-top: 1px;
      }
      .item span {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .item strong {
        font-weight: 600;
      }
      .item small {
        color: var(--me-fg-muted);
        font-size: 12px;
        white-space: normal;
      }
      .item[aria-pressed='true'],
      .item[aria-checked='true'] {
        background: color-mix(in srgb, var(--me-primary) 14%, transparent);
      }
      .item:disabled {
        opacity: 1;
      }
      .item:disabled strong,
      .item:disabled svg {
        opacity: 0.45;
      }
      .sep {
        height: 1px;
        margin: 4px 8px;
        background: var(--me-border);
      }
    `,
  ];

  constructor() {
    super();
    this.watch = ['selection-changed', 'tool-changed', 'selection-mode-changed', 'active-layer-changed', 'layers-changed', 'snap-config-changed', 'features-changed'];
  }

  private close() {
    this.fire('me-close-selection-menu');
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const tool = ed.getTool();
    const additive = ed.isAdditiveSelection();
    const layerReason = ed.getSelectLayerAvailability();
    const layerName = ed.getActiveLayerId() ? ed.getLayer(ed.getActiveLayerId()!)?.name : null;
    const item = (o: { id: string; icon: keyof typeof icons; label: string; help: string; reason?: string | null; pressed?: boolean; checkbox?: boolean; run: () => unknown }) =>
      html`<li>
        <button
          class="item"
          role=${o.checkbox ? 'menuitemcheckbox' : 'menuitem'}
          data-action=${o.id}
          aria-pressed=${o.checkbox ? nothing : !!o.pressed}
          aria-checked=${o.checkbox ? !!o.pressed : nothing}
          ?disabled=${!!o.reason}
          @click=${() => {
            this.close();
            void o.run();
          }}
        >
          ${icons[o.icon]}<span><strong>${o.label}</strong><small>${o.reason ?? o.help}</small></span>
        </button>
      </li>`;
    return html`<div class="menu" role="menu" aria-label=${t('selection.title')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.close()}>
      <header>
        <h3>${t('selection.title')}</h3>
        <button class="icon" aria-label=${t('geometry.close')} @click=${() => this.close()}>${icons.close}</button>
      </header>
      <ul>
        ${item({ id: 'select', icon: 'select', label: toolText('select', 'label'), help: t('selection.tool.help'), pressed: tool === 'select' && !additive, run: () => {
            ed.setAdditiveSelection(false);
            ed.setTool('select');
          } })}
        ${item({
          id: 'additive',
          icon: 'selectAdd',
          label: t('toolbar.additive'),
          help: t('selection.additive.help'),
          pressed: additive,
          checkbox: true,
          run: () => {
            ed.setAdditiveSelection(!additive);
            if (!additive && tool !== 'select' && tool !== 'select-network') ed.setTool('select');
          },
        })}
      </ul>
      <div class="sep"></div>
      <ul>
        ${item({ id: 'connected', icon: 'network', label: t('selection.connected'), help: t('selection.connected.help'), pressed: tool === 'select-network', run: () => ed.setTool('select-network') })}
        ${item({ id: 'all', icon: 'selectAll', label: t('selection.all'), help: t('selection.all.help', { layer: layerName ?? '' }), reason: layerReason, run: () => ed.selectAll() })}
        ${item({ id: 'invert', icon: 'selectInvert', label: t('selection.invert'), help: t('selection.invert.help', { layer: layerName ?? '' }), reason: layerReason, run: () => ed.invertSelection() })}
      </ul>
    </div>`;
  }
}
