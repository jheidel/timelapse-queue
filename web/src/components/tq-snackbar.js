import { LitElement, html, css } from 'lit';
import './tq-icon.js';

export class TqSnackbar extends LitElement {
  static properties = {
    message: { type: String },
    actionLabel: { type: String },
    dismissible: { type: Boolean },
    open: { type: Boolean, reflect: true },
  };

  constructor() {
    super();
    this.message = '';
    this.actionLabel = '';
    this.dismissible = false;
    this.open = false;
    this._onAction = null;
    this._timer = null;
    this._remainingMs = 0;
    this._startedAt = 0;
    this._pauseWhenUnfocused = false;
    this._hovering = false;

    this._handleBlur = () => {
      if (this._pauseWhenUnfocused && this.open) {
        this._pauseTimer(3500);
      }
    };
    this._handleFocus = () => {
      if (this._pauseWhenUnfocused && this.open && !this._hovering && !document.hidden) {
        this._startTimer();
      }
    };
    this._handleVisibility = () => {
      if (!this._pauseWhenUnfocused || !this.open) {
        return;
      }
      if (document.hidden) {
        this._pauseTimer(3500);
      } else if (!this._hovering && document.hasFocus()) {
        this._startTimer();
      }
    };
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('blur', this._handleBlur);
    window.addEventListener('focus', this._handleFocus);
    document.addEventListener('visibilitychange', this._handleVisibility);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('blur', this._handleBlur);
    window.removeEventListener('focus', this._handleFocus);
    document.removeEventListener('visibilitychange', this._handleVisibility);
    this._clearTimer();
  }

  _clearTimer() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _startTimer() {
    this._clearTimer();
    if (this._remainingMs <= 0) {
      return;
    }
    this._startedAt = Date.now();
    this._timer = setTimeout(() => {
      this.close();
    }, this._remainingMs);
  }

  _pauseTimer(minRemainingMs = 1500) {
    if (!this._timer) {
      return;
    }
    const elapsed = Date.now() - this._startedAt;
    this._remainingMs = Math.max(minRemainingMs, this._remainingMs - elapsed);
    this._clearTimer();
  }

  show(message, optionsOrDuration = 4000) {
    this._clearTimer();
    const opts =
      typeof optionsOrDuration === 'number'
        ? { durationMs: optionsOrDuration }
        : optionsOrDuration || {};
    this.message = String(message || '');
    this.actionLabel = opts.actionLabel || '';
    this.dismissible = Boolean(opts.dismissible);
    this._onAction = typeof opts.onAction === 'function' ? opts.onAction : null;
    this._pauseWhenUnfocused = Boolean(opts.pauseWhenUnfocused);
    this._remainingMs = typeof opts.durationMs === 'number' ? opts.durationMs : 4000;
    this._hovering = false;
    this.open = true;

    if (!this._pauseWhenUnfocused || (!document.hidden && document.hasFocus())) {
      this._startTimer();
    }
  }

  close() {
    this._clearTimer();
    this.open = false;
    this._onAction = null;
  }

  _triggerAction() {
    const fn = this._onAction;
    this.close();
    if (fn) {
      fn();
    }
  }

  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    :host {
      position: fixed;
      left: 288px;
      bottom: 24px;
      z-index: 1000;
      pointer-events: none;
    }

    @media (max-width: 840px) {
      :host {
        left: 24px;
      }
    }

    .snackbar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 12px;
      min-width: 240px;
      max-width: min(560px, calc(100vw - 312px));
      padding: 10px 12px 10px 16px;
      border-radius: var(--tq-radius-sm);
      background-color: var(--md-sys-color-inverse-surface);
      color: var(--md-sys-color-inverse-on-surface);
      font-size: 14px;
      line-height: 20px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
      opacity: 0;
      transform: translateY(12px);
      transition: opacity 180ms ease, transform 180ms ease;
    }

    @media (max-width: 840px) {
      .snackbar {
        max-width: min(560px, calc(100vw - 48px));
      }
    }

    :host([open]) .snackbar {
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
    }

    .snackbar-message {
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .snackbar-controls {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
      flex-shrink: 0;
    }

    .snackbar-action {
      border: none;
      background: transparent;
      color: var(--md-sys-color-inverse-primary);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 6px 10px;
      border-radius: var(--tq-radius-pill);
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms ease;
    }

    .snackbar-action:hover {
      background-color: rgba(169, 199, 255, 0.14);
    }

    .snackbar-action:focus-visible {
      outline: 2px solid var(--md-sys-color-inverse-primary);
      outline-offset: 2px;
    }

    .snackbar-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      padding: 0;
      border: none;
      border-radius: var(--tq-radius-pill);
      background: transparent;
      color: var(--md-sys-color-inverse-on-surface);
      opacity: 0.82;
      cursor: pointer;
      transition: background-color 140ms ease, opacity 140ms ease;
    }

    .snackbar-close:hover {
      opacity: 1;
      background-color: rgba(255, 255, 255, 0.12);
    }

    .snackbar-close:focus-visible {
      outline: 2px solid var(--md-sys-color-inverse-primary);
      outline-offset: 2px;
    }

    .snackbar-close tq-icon {
      --tq-icon-size: 18px;
    }

    @media (max-width: 600px) {
      :host {
        left: 12px;
        right: 12px;
        bottom: 12px;
      }

      .snackbar {
        width: 100%;
        max-width: none;
      }
    }
  `;

  render() {
    return html`
      <div
        class="snackbar"
        role="status"
        aria-live="polite"
        @mouseenter="${() => {
          this._hovering = true;
          this._pauseTimer(2500);
        }}"
        @mouseleave="${() => {
          this._hovering = false;
          if (this.open && (!this._pauseWhenUnfocused || (!document.hidden && document.hasFocus()))) {
            this._startTimer();
          }
        }}"
      >
        <span class="snackbar-message">${this.message}</span>
        ${this.actionLabel || this.dismissible
          ? html`
              <span class="snackbar-controls">
                ${this.actionLabel
                  ? html`
                      <button
                        type="button"
                        id="snackbar-action-button"
                        class="snackbar-action"
                        @click="${this._triggerAction}"
                      >
                        ${this.actionLabel}
                      </button>
                    `
                  : ''}
                ${this.dismissible
                  ? html`
                      <button
                        type="button"
                        class="snackbar-close"
                        aria-label="Dismiss notification"
                        @click="${this.close}"
                      >
                        <tq-icon name="close"></tq-icon>
                      </button>
                    `
                  : ''}
              </span>
            `
          : ''}
      </div>
    `;
  }
}

customElements.define('tq-snackbar', TqSnackbar);
