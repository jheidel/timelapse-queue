import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/text-button.js';
import '@material/web/iconbutton/icon-button.js';
import './tq-icon.js';
import { STACKING_EFFECTS } from '../effects.js';

export class TqEffectsGuide extends LitElement {
  static properties = {
    open: { type: Boolean },
    selectedId: { type: String },
    filter: { type: String },
  };

  constructor() {
    super();
    this.open = false;
    this.selectedId = 'lighten';
    this.filter = 'all';
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._unlockScroll();
  }

  updated(changed) {
    if (changed.has('open')) {
      this._syncDialog();
    }
  }

  _lockScroll() {
    document.documentElement.style.overflow = 'hidden';
  }

  _unlockScroll() {
    document.documentElement.style.overflow = '';
  }

  _syncDialog() {
    const dlg = this.renderRoot.querySelector('dialog');
    if (!dlg) {
      return;
    }
    if (this.open) {
      if (!dlg.open) {
        this._lockScroll();
        dlg.showModal();
      }
    } else if (dlg.open) {
      dlg.close();
      this._unlockScroll();
    }
  }

  show() {
    this.open = true;
  }

  close() {
    this.open = false;
  }

  _onNativeClose() {
    this._unlockScroll();
    if (this.open) {
      this.open = false;
    }
    this.dispatchEvent(new CustomEvent('closed', { bubbles: true, composed: true }));
  }

  _onBackdropClick(e) {
    const dlg = this.renderRoot.querySelector('dialog');
    if (e.target === dlg) {
      this.close();
    }
  }

  _setFilter(next) {
    this.filter = next;
    const body = this.renderRoot.querySelector('.guide-body');
    if (body) {
      body.scrollTop = 0;
    }
  }

  _selectEffect(id) {
    this.dispatchEvent(
      new CustomEvent('tq-select-effect', {
        detail: { id },
        bubbles: true,
        composed: true,
      })
    );
    this.open = false;
  }

  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    /* Native top-layer <dialog> bypasses ancestor container-type containment so
       the backdrop dims 100% of the viewport including Top App Bar & Drawer. */
    dialog {
      margin: auto;
      padding: 0;
      border: none;
      border-radius: 28px;
      background-color: var(--md-sys-color-surface-container-lowest);
      color: var(--md-sys-color-on-surface);
      width: min(1120px, calc(100vw - 32px));
      max-width: 1120px;
      max-height: min(1160px, calc(100dvh - 32px));
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.24);
      overflow: hidden;
    }

    dialog[open] {
      display: flex;
      flex-direction: column;
    }

    dialog::backdrop {
      background-color: rgba(15, 23, 42, 0.42);
    }

    .dialog-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 18px 16px 14px 24px;
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
      flex-shrink: 0;
    }

    .headline-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .headline-left tq-icon {
      --tq-icon-size: 22px;
      color: var(--md-sys-color-primary);
    }

    .headline-title {
      margin: 0;
      font-size: 20px;
      font-weight: 500;
      line-height: 26px;
      color: var(--md-sys-color-on-surface);
    }

    .guide-body {
      flex: 1;
      overflow-y: auto;
      padding: 18px 24px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .guide-intro {
      margin: 0;
      font-size: 13px;
      line-height: 19px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .guide-filters {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 2px 0 4px;
    }

    .filter-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 32px;
      padding: 0 14px;
      border-radius: 9999px;
      border: 1px solid var(--md-sys-color-outline);
      background-color: var(--md-sys-color-surface-container-lowest);
      color: var(--md-sys-color-on-surface-variant);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .filter-chip tq-icon {
      --tq-icon-size: 15px;
    }

    .filter-chip:hover {
      background-color: var(--md-sys-color-surface-container-low);
    }

    .filter-chip.active {
      border-color: transparent;
      background-color: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-weight: 600;
    }

    .guide-section {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .guide-section + .guide-section {
      margin-top: 8px;
    }

    .guide-section-label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      color: var(--md-sys-color-primary);
      margin: 2px 0 0 0;
    }

    .effect-cards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }

    @media (max-width: 740px) {
      .effect-cards {
        grid-template-columns: 1fr;
      }
    }

    .effect-card {
      padding: 14px 16px;
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--tq-radius-md);
      background-color: var(--md-sys-color-surface-container-lowest);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .effect-card.active {
      border-color: var(--md-sys-color-primary);
      background-color: #f6f9ff;
    }

    .effect-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .effect-name {
      font-size: 15px;
      font-weight: 500;
      color: var(--md-sys-color-on-surface);
    }

    .effect-desc {
      margin: 0;
      font-size: 13px;
      line-height: 19px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .effect-best {
      margin-top: auto;
      font-size: 12px;
      line-height: 17px;
      color: var(--md-sys-color-on-surface);
    }

    .effect-best strong {
      font-weight: 600;
      color: var(--md-sys-color-primary);
    }

    .active-tag {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 13px;
      font-weight: 600;
      color: var(--md-sys-color-primary);
      padding: 6px 10px;
    }

    .active-tag tq-icon {
      --tq-icon-size: 16px;
    }

    .dialog-footer {
      display: flex;
      justify-content: flex-end;
      padding: 12px 20px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
      flex-shrink: 0;
    }

    @media (max-width: 600px) {
      dialog {
        width: calc(100vw - 24px);
        max-height: calc(100dvh - 32px);
        border-radius: 22px;
      }

      .dialog-header {
        padding: 14px 12px 12px 18px;
      }

      .headline-title {
        font-size: 18px;
        line-height: 24px;
      }

      .guide-body {
        padding: 14px 18px;
      }

      .dialog-footer {
        padding: 10px 16px;
      }
    }
  `;

  _renderEffectCard(eff) {
    const isSelected = eff.id === this.selectedId;
    return html`
      <div class="effect-card ${isSelected ? 'active' : ''}">
        <div class="effect-top">
          <span class="effect-name">${eff.label}</span>

          ${isSelected
            ? html`
                <span class="active-tag">
                  <tq-icon name="check"></tq-icon>
                  Selected
                </span>
              `
            : html`
                <md-filled-tonal-button @click="${() => this._selectEffect(eff.id)}">
                  Use Effect
                </md-filled-tonal-button>
              `}
        </div>

        <p class="effect-desc">${eff.guideDesc}</p>
        <div class="effect-best"><strong>Best for:</strong> ${eff.bestFor}</div>
      </div>
    `;
  }

  render() {
    const standardEffects = STACKING_EFFECTS.filter((e) => e.category !== 'creative');
    const creativeEffects = STACKING_EFFECTS.filter((e) => e.category === 'creative');

    return html`
      <dialog
        aria-labelledby="guide-dialog-title"
        @close="${this._onNativeClose}"
        @click="${this._onBackdropClick}"
      >
        <div class="dialog-header">
          <div class="headline-left">
            <tq-icon name="layers"></tq-icon>
            <h2 id="guide-dialog-title" class="headline-title">Photo Stacking Effects Guide</h2>
          </div>
          <md-icon-button aria-label="Close guide" @click="${this.close}">
            <tq-icon name="close"></tq-icon>
          </md-icon-button>
        </div>

        <div class="guide-body">
          <p class="guide-intro">
            Photo stacking combines multiple consecutive frames into every output frame of your MP4 timelapse.
            All effects below output standard MP4 video. Use <strong>Preview Effect</strong> in Configure to test
            any mode on your sequence in under a second before queueing.
          </p>

          <div class="guide-filters" role="group" aria-label="Filter effects by category">
            <button
              type="button"
              class="filter-chip ${this.filter === 'all' ? 'active' : ''}"
              @click="${() => this._setFilter('all')}"
            >
              ${this.filter === 'all' ? html`<tq-icon name="check"></tq-icon>` : ''}
              All (${STACKING_EFFECTS.length})
            </button>
            <button
              type="button"
              class="filter-chip ${this.filter === 'standard' ? 'active' : ''}"
              @click="${() => this._setFilter('standard')}"
            >
              ${this.filter === 'standard' ? html`<tq-icon name="check"></tq-icon>` : ''}
              Standard (${standardEffects.length})
            </button>
            <button
              type="button"
              class="filter-chip ${this.filter === 'creative' ? 'active' : ''}"
              @click="${() => this._setFilter('creative')}"
            >
              ${this.filter === 'creative' ? html`<tq-icon name="check"></tq-icon>` : ''}
              Creative (${creativeEffects.length})
            </button>
          </div>

          ${this.filter !== 'creative'
            ? html`
                <div class="guide-section">
                  <div class="guide-section-label">Standard Photography Effects</div>
                  <div class="effect-cards">
                    ${standardEffects.map((eff) => this._renderEffectCard(eff))}
                  </div>
                </div>
              `
            : ''}

          ${this.filter !== 'standard'
            ? html`
                <div class="guide-section">
                  <div class="guide-section-label">Creative &amp; Artistic Effects</div>
                  <div class="effect-cards">
                    ${creativeEffects.map((eff) => this._renderEffectCard(eff))}
                  </div>
                </div>
              `
            : ''}
        </div>

        <div class="dialog-footer">
          <md-text-button @click="${this.close}">Close</md-text-button>
        </div>
      </dialog>
    `;
  }
}

customElements.define('tq-effects-guide', TqEffectsGuide);
