import { LitElement, html, css } from 'lit';
import './tq-icon.js';

const STATE_META = {
  pending: { label: 'Pending', icon: 'hourglass' },
  active: { label: 'Processing', icon: 'play_circle' },
  cancel: { label: 'Cancelling', icon: 'cancel' },
  done: { label: 'Done', icon: 'check_circle' },
  interrupted: { label: 'Interrupted', icon: 'warning' },
  failed: { label: 'Failed', icon: 'error' },
};

export class TqStatusBadge extends LitElement {
  static properties = {
    state: { type: String, reflect: true },
  };

  static styles = css`
    :host {
      display: inline-flex;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px 4px 8px;
      border-radius: var(--tq-radius-pill);
      font-size: 12px;
      font-weight: 500;
      line-height: 16px;
      white-space: nowrap;
      background-color: var(--tq-status-pending-bg);
      color: var(--tq-status-pending-fg);
    }

    .badge tq-icon {
      --tq-icon-size: 16px;
    }

    .badge.done {
      background-color: var(--tq-status-done-bg);
      color: var(--tq-status-done-fg);
    }

    .badge.active,
    .badge.cancel {
      background-color: var(--tq-status-active-bg);
      color: var(--tq-status-active-fg);
    }

    .badge.interrupted {
      background-color: var(--tq-status-interrupted-bg);
      color: var(--tq-status-interrupted-fg);
    }

    .badge.failed {
      background-color: var(--tq-status-failed-bg);
      color: var(--tq-status-failed-fg);
    }
  `;

  render() {
    const meta = STATE_META[this.state] || { label: this.state || 'Unknown', icon: 'hourglass' };
    return html`
      <span class="badge ${this.state || 'pending'}">
        <tq-icon name="${meta.icon}"></tq-icon>
        <span>${meta.label}</span>
      </span>
    `;
  }
}

customElements.define('tq-status-badge', TqStatusBadge);
