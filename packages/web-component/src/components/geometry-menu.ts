import { css, html, nothing } from 'lit';
import type { CommandId, ToolId } from '@map-editor/core';
import { EditorConsumer } from '../base.js';
import { icons } from '../icons.js';
import { controls, theme } from '../styles.js';
import { t, type UiKey } from '../i18n/index.js';
import type { CadDialogKind } from './cad.js';

/** Herramientas de operación sobre geometrías (se activan y se usan en el mapa). */
const tool = (id: ToolId, icon: keyof typeof icons) => ({
  id,
  icon,
  get label() {
    return t(`tool.${id}.label` as UiKey);
  },
  get help() {
    return t(`tool.${id}.help` as UiKey);
  },
});

export const GEOMETRY_TOOLS: Array<{ id: ToolId; readonly label: string; icon: keyof typeof icons; readonly help: string }> = [
  tool('continue-line', 'continueLine'),
  tool('split-line', 'split'),
  tool('rotate', 'rotate'),
  tool('scale', 'scale'),
  tool('cut-polygon', 'cut'),
  tool('extend-line', 'extend'),
  tool('trim-line', 'trim'),
  tool('fillet', 'fillet'),
  tool('mirror', 'mirror'),
  tool('draw-rectangle', 'rectangle'),
  tool('draw-circle', 'circle'),
  tool('segment', 'segment'),
];

const COMMAND_ICON: Record<CommandId, keyof typeof icons> = {
  'reverse-line': 'reverse',
  merge: 'merge',
};

/**
 * Menú «Geometría»: acciones inmediatas sobre la selección (invertir, unir…) y herramientas de
 * operación (dividir, cortar…). Muestra por qué no se puede usar cada una en este momento.
 */
export class MeGeometryMenu extends EditorConsumer {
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
      h4 {
        margin: 8px 12px 4px;
        font-size: 11px;
        font-weight: 600;
        color: var(--me-fg-muted);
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
      .item[aria-pressed='true'] {
        background: color-mix(in srgb, var(--me-primary) 14%, transparent);
      }
      /* Las no disponibles se ven atenuadas pero se lee el motivo */
      .item:disabled {
        opacity: 1;
      }
      .item:disabled strong,
      .item:disabled svg {
        opacity: 0.45;
      }
    `,
  ];

  constructor() {
    super();
    this.watch = ['clipboard-changed', 'commands-changed', 'selection-changed', 'tool-changed', 'available-tools-changed', 'active-layer-changed', 'layers-changed'];
  }

  override render() {
    const ed = this.editor;
    if (!ed) return nothing;
    const commands = ed.getCommands();
    const tool = ed.getTool();
    return html`<div class="menu" role="menu" aria-label=${t('toolbar.geometry')} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.fire('me-close-geometry-menu')}>
      <header>
        <h3>${t('geometry.title')}</h3>
        <button class="icon" aria-label=${t('geometry.close')} @click=${() => this.fire('me-close-geometry-menu')}>${icons.close}</button>
      </header>
      ${GEOMETRY_TOOLS.length
        ? html`<h4>${t('geometry.tools')}</h4>
            <ul>
              ${GEOMETRY_TOOLS.map((g) => {
                const ok = ed.isToolAvailable(g.id);
                return html`<li>
                  <button
                    class="item"
                    role="menuitem"
                    data-tool=${g.id}
                    aria-pressed=${tool === g.id}
                    ?disabled=${!ok}
                    @click=${() => {
                      ed.setTool(g.id);
                      this.fire('me-close-geometry-menu');
                    }}
                  >
                    ${icons[g.icon]}<span><strong>${g.label}</strong><small>${ok ? g.help : this.toolReason(g.id)}</small></span>
                  </button>
                </li>`;
              })}
            </ul>`
        : nothing}
      ${this.renderClipboard()}
      <h4>${t('geometry.onSelection')}</h4>
      <ul>
        ${commands.map(
          (c) => html`<li>
            <button
              class="item"
              role="menuitem"
              data-command=${c.id}
              ?disabled=${!c.available}
              @click=${() => {
                if (ed.runCommand(c.id)) this.fire('me-close-geometry-menu');
              }}
            >
              ${icons[COMMAND_ICON[c.id]]}<span><strong>${c.label}</strong><small>${c.available ? c.description : c.reason}</small></span>
            </button>
          </li>`,
        )}
        ${this.distanceItem('offset', 'offset', t('geometry.offset'), ed.getOffsetAvailability(), t('geometry.offset.help'))}
        ${this.distanceItem('buffer', 'buffer', t('geometry.buffer'), ed.getBufferAvailability(), t('geometry.buffer.help'))}
        ${this.distanceItem('centerline', 'centerline', t('geometry.centerline'), ed.getCenterlineAvailability(), t('geometry.centerline.help'))}
      </ul>
      <h4>${t('geometry.cad')}</h4>
      <ul>
        <li>
          <button
            class="item"
            role="menuitem"
            data-action="orthogonalize"
            ?disabled=${!!ed.getOrthogonalizeAvailability()}
            @click=${() => {
              if (ed.orthogonalizeSelection().length) this.fire('me-close-geometry-menu');
            }}
          >
            ${icons.orthogonalize}<span><strong>${t('geometry.orthogonalize')}</strong><small>${ed.getOrthogonalizeAvailability() ?? t('geometry.orthogonalize.help')}</small></span>
          </button>
        </li>
        ${this.distanceItem('move-by', 'moveBy', t('geometry.moveBy'), ed.getMoveByAvailability(), t('geometry.moveBy.help'))}
        ${this.distanceItem('points-along', 'pointsAlong', t('geometry.pointsAlong'), ed.getPointsAlongAvailability(), t('geometry.pointsAlong.help'))}
        ${this.distanceItem('simplify', 'simplify', t('geometry.simplify'), ed.getSimplifyAvailability(), t('geometry.simplify.help'))}
        ${this.distanceItem('densify', 'densify', t('geometry.densify'), ed.getSimplifyAvailability(), t('geometry.densify.help'))}
      </ul>
    </div>`;
  }

  /** Opción que pide una distancia en un diálogo (paralela, zona de influencia). */
  private distanceItem(kind: 'offset' | 'buffer' | 'centerline' | CadDialogKind, icon: keyof typeof icons, label: string, reason: string | null, help: string) {
    return html`<li>
      <button
        class="item"
        role="menuitem"
        data-action=${kind}
        ?disabled=${!!reason}
        @click=${() => {
          this.fire('me-close-geometry-menu');
          this.fire('me-open-distance-dialog', { kind });
        }}
      >
        ${icons[icon]}<span><strong>${label}</strong><small>${reason ?? help}</small></span>
      </button>
    </li>`;
  }

  /** Copiar la selección y pegar en la capa activa (con emparejamiento de atributos si hace falta). */
  private renderClipboard() {
    const ed = this.editor!;
    const sel = ed.getSelection().length;
    const plan = ed.getPastePlan();
    const clip = ed.getClipboardInfo();
    return html`<h4>${t('clipboard.title')}</h4>
      <ul>
        <li>
          <button
            class="item"
            role="menuitem"
            data-action="copy"
            ?disabled=${!sel}
            @click=${() => {
              if (ed.copySelection()) this.fire('me-close-geometry-menu');
            }}
          >
            ${icons.copy}<span><strong>${t('clipboard.copy')}</strong><small>${sel ? t('clipboard.copy.help', { count: sel }) : t('clipboard.copy.empty')}</small></span>
          </button>
        </li>
        <li>
          <button
            class="item"
            role="menuitem"
            data-action="paste"
            ?disabled=${!!plan.reason}
            @click=${() => {
              ed.requestPaste();
              this.fire('me-close-geometry-menu');
            }}
          >
            ${icons.paste}<span
              ><strong>${plan.targetLayerName ? t('clipboard.pasteInto', { layer: plan.targetLayerName }) : t('clipboard.paste')}</strong
              ><small
                >${plan.reason ??
                `${t('clipboard.paste.help', { count: plan.count, layer: clip?.layerName ?? '' })}${plan.rejected ? t('clipboard.paste.rejected', { count: plan.rejected }) : ''}${plan.needsMapping ? t('clipboard.paste.mapping') : '.'}`}</small
              ></span
            >
          </button>
        </li>
      </ul>`;
  }

  private toolReason(id: ToolId): string {
    return this.editor?.getToolUnavailableReason(id) || t('geometry.unavailable');
  }
}
