import { LitElement, html, css } from 'lit';

export class TqSnackbar extends LitElement {
  static properties = {
    message: { type: String },
    open: { type: Boolean, reflect: true },
  };

  constructor() {
    super();
    this.message = '';
    this.open = false;
    this._timer = null;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._timer) {
      clearTimeout(this._timer);
    }
  }

  show(message, durationMs = 4000) {
    if (this._timer) {
      clearTimeout(this._timer);
    }
    this.message = message;
    this.open = true;
    this._timer = setTimeout(() => {
      this.open = false;
      this._timer = null;
    }, durationMs);
  }

  static styles = css`
    :host {
      position: fixed;
      left: 24px;
      bottom: 24px;
      z-index: 1000;
      pointer-events: none;
    }

    .snackbar {
      display: flex;
      align-items: center;
      min-width: 240px;
      max-width: 440px;
      padding: 12px 16px;
      border-radius: var(--tq-radius-sm);
      background-color: var(--md-sys-color-inverse-surface);
      color: var(--md-sys-color-inverse-on-surface);
      font-size: 14px;
      line-height: 20px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
      opacity: 0;
      transform: translateY(12px);
      transition: opacity 180ms ease, transform 180ms ease;
    }

    :host([open]) .snackbar {
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
    }
  `;

  render() {
    return html`
      <div class="snackbar" role="status" aria-live="polite">
        ${this.message}
      </div>
    `;
  }
}

customElements.define('tq-snackbar', TqSnackbar);
