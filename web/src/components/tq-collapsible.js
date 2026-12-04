import { LitElement, html, css } from 'lit';
import './tq-icon.js';

export class TqCollapsible extends LitElement {
  static properties = {
    label: { type: String },
    supportingText: { type: String, attribute: 'supporting-text' },
    icon: { type: String },
    open: { type: Boolean, reflect: true },
  };

  constructor() {
    super();
    this.label = '';
    this.supportingText = '';
    this.icon = '';
    this.open = false;
  }

  static styles = css`
    :host {
      display: block;
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--tq-radius-md);
      background-color: var(--md-sys-color-surface-container-lowest);
      overflow: hidden;
    }

    .header {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border: none;
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 140ms ease;
    }

    .header:hover {
      background-color: var(--md-sys-color-surface-container-low);
    }

    .header:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: -2px;
    }

    .leading {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    .leading tq-icon {
      --tq-icon-size: 20px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .title {
      font-size: 14px;
      font-weight: 500;
      line-height: 20px;
      color: var(--md-sys-color-on-surface);
    }

    .supporting {
      font-size: 12px;
      line-height: 16px;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 2px;
    }

    .chevron {
      --tq-icon-size: 22px;
      color: var(--md-sys-color-on-surface-variant);
      transition: transform 200ms cubic-bezier(0.2, 0, 0, 1);
    }

    :host([open]) .chevron {
      transform: rotate(180deg);
    }

    .body-wrapper {
      display: grid;
      grid-template-rows: 0fr;
      transition: grid-template-rows 200ms cubic-bezier(0.2, 0, 0, 1);
    }

    :host([open]) .body-wrapper {
      grid-template-rows: 1fr;
    }

    .body-inner {
      overflow: hidden;
    }

    .content {
      padding: 4px 16px 16px 16px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
      background-color: var(--md-sys-color-surface-container-lowest);
    }
  `;

  _toggle() {
    this.open = !this.open;
    this.dispatchEvent(new CustomEvent('toggle', { detail: { open: this.open } }));
  }

  render() {
    return html`
      <button
        type="button"
        class="header"
        aria-expanded="${this.open}"
        @click="${this._toggle}"
      >
        <div class="leading">
          ${this.icon ? html`<tq-icon name="${this.icon}"></tq-icon>` : ''}
          <div>
            <div class="title">${this.label}</div>
            ${this.supportingText ? html`<div class="supporting">${this.supportingText}</div>` : ''}
          </div>
        </div>
        <tq-icon class="chevron" name="expand_more"></tq-icon>
      </button>
      <div class="body-wrapper" ?inert="${!this.open}">
        <div class="body-inner">
          <div class="content">
            <slot></slot>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define('tq-collapsible', TqCollapsible);
