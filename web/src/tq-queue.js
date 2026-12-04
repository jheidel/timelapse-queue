import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/progress/linear-progress.js';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import './components/tq-status-badge.js';
import { fetchQueue, postQueueOp, removeFinishedJobs, imageUrl, logUrl } from './api.js';
import { formatProfileName, formatRelativeTime, formatDateTime } from './format.js';
import { navigate } from './router.js';

const SORT_STORAGE_KEY = 'tq-queue-sort-order';

export class Queue extends LitElement {
  static properties = {
    jobs: { type: Array },
    loading: { type: Boolean },
    busyOp: { type: Boolean },
    sortOrder: { type: String },
    _nowMs: { type: Number },
  };

  constructor() {
    super();
    this.jobs = [];
    this.loading = true;
    this.busyOp = false;
    this.sortOrder = this._loadSortOrder();
    this._nowMs = Date.now();
    this._pollTimer = null;
  }

  _loadSortOrder() {
    try {
      const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
      return saved === 'oldest' ? 'oldest' : 'newest';
    } catch {
      return 'newest';
    }
  }

  _toggleSortOrder() {
    this.sortOrder = this.sortOrder === 'newest' ? 'oldest' : 'newest';
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, this.sortOrder);
    } catch {
      // Ignore storage failures in restricted browser modes.
    }
  }

  connectedCallback() {
    super.connectedCallback();
    this._refresh();
    this._pollTimer = setInterval(() => this._refresh(), 1500);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  async _refresh() {
    try {
      const data = await fetchQueue();
      this.jobs = data?.Queue || [];
      this._nowMs = Date.now();
      this.loading = false;
      const activeCount = this.jobs.filter(
        (j) => j.State === 'active' || j.State === 'pending' || j.State === 'cancel'
      ).length;
      this.dispatchEvent(
        new CustomEvent('tq-queue-updated', {
          detail: { activeCount },
          bubbles: true,
          composed: true,
        })
      );
    } catch {
      this.loading = false;
    }
  }

  _toast(msg) {
    this.dispatchEvent(
      new CustomEvent('toast', {
        detail: msg,
        bubbles: true,
        composed: true,
      })
    );
  }

  async _runOp(endpoint, opName, id) {
    try {
      await postQueueOp(endpoint, id);
      this._toast(`Job ${opName} succeeded.`);
      await this._refresh();
    } catch (err) {
      this._toast(`Failed to ${opName} job: ${err.message}`);
    }
  }

  async _onRemoveFinished() {
    this.busyOp = true;
    try {
      await removeFinishedJobs();
      this._toast('Removed all finished jobs.');
      await this._refresh();
    } catch (err) {
      this._toast(`Failed to remove finished jobs: ${err.message}`);
    } finally {
      this.busyOp = false;
    }
  }

  _sortedJobs() {
    const dir = this.sortOrder === 'oldest' ? 1 : -1;
    return [...this.jobs].sort((a, b) => {
      const ta = Date.parse(a.CreatedAt || '') || 0;
      const tb = Date.parse(b.CreatedAt || '') || 0;
      if (ta !== tb) {
        return (ta - tb) * dir;
      }
      return (a.ID - b.ID) * dir;
    });
  }

  _timestampDisplay(item) {
    const addedAt = formatDateTime(item.CreatedAt);
    const startedAt = formatDateTime(item.StartedAt);
    const completedAt = formatDateTime(item.CompletedAt);

    let primaryLabel = '';
    if (item.CompletedAt && (item.State === 'done' || item.State === 'failed' || item.State === 'interrupted')) {
      primaryLabel = formatRelativeTime(item.CompletedAt, this._nowMs);
    } else if (item.StartedAt && (item.State === 'active' || item.State === 'cancel')) {
      primaryLabel = formatRelativeTime(item.StartedAt, this._nowMs);
    } else if (item.CreatedAt) {
      primaryLabel = formatRelativeTime(item.CreatedAt, this._nowMs);
    }

    const tooltipLines = [];
    if (addedAt) tooltipLines.push(`Added: ${addedAt}`);
    if (startedAt && startedAt !== addedAt) tooltipLines.push(`Started: ${startedAt}`);
    if (completedAt) {
      const endLabel =
        item.State === 'done'
          ? 'Completed'
          : item.State === 'failed'
            ? 'Failed'
            : item.State === 'interrupted'
              ? 'Interrupted'
              : 'Stopped';
      tooltipLines.push(`${endLabel}: ${completedAt}`);
    }

    return { primaryLabel, tooltipLines };
  }

  _summaryTokens() {
    if (!this.jobs.length) {
      return [];
    }
    const counts = {};
    for (const j of this.jobs) {
      counts[j.State] = (counts[j.State] || 0) + 1;
    }
    const parts = [];
    if (counts.active) parts.push(`${counts.active} processing`);
    if (counts.cancel) parts.push(`${counts.cancel} cancelling`);
    if (counts.pending) parts.push(`${counts.pending} pending`);
    if (counts.done) parts.push(`${counts.done} done`);
    if (counts.interrupted) parts.push(`${counts.interrupted} interrupted`);
    if (counts.failed) parts.push(`${counts.failed} failed`);
    return parts;
  }

  static styles = [
    sharedStyles,
    css`
      .page {
        max-width: 1240px;
      }

      .header-actions {
        position: relative;
        z-index: 25;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }

      .tooltip-wrap {
        position: relative;
        display: inline-flex;
      }

      .action-tooltip {
        display: none;
        position: absolute;
        right: 0;
        top: calc(100% + 8px);
        z-index: 40;
        width: max-content;
        max-width: 260px;
        padding: 8px 12px;
        border-radius: var(--tq-radius-sm);
        background-color: var(--md-sys-color-inverse-surface);
        color: var(--md-sys-color-inverse-on-surface);
        font-size: 12px;
        line-height: 17px;
        font-weight: 400;
        text-align: left;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
        pointer-events: none;
      }

      .tooltip-wrap:hover .action-tooltip,
      .tooltip-wrap:focus-within .action-tooltip {
        display: block;
      }

      .summary-tokens {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 4px;
        margin: 2px 0 0 0;
        font-size: 13px;
        line-height: 18px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .summary-token {
        white-space: nowrap;
      }

      .summary-dot {
        opacity: 0.6;
      }

      .queue-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
        container-type: inline-size;
        container-name: queue;
      }

      .queue-item {
        position: relative;
        z-index: 1;
        display: grid;
        grid-template-columns: minmax(300px, 1.55fr) minmax(130px, 0.8fr) 196px 296px;
        align-items: center;
        gap: 16px;
        padding: 14px 16px 14px 20px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-lowest);
      }

      .queue-item:hover,
      .queue-item:focus-within {
        z-index: 20;
      }

      .queue-accent {
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        overflow: hidden;
        pointer-events: none;
      }

      .queue-accent::before {
        content: '';
        position: absolute;
        inset: 0 auto 0 0;
        width: 4px;
        background-color: var(--tq-status-pending-accent);
      }

      .queue-item.queue-done .queue-accent::before {
        background-color: var(--tq-status-done-accent);
      }

      .queue-item.queue-active .queue-accent::before,
      .queue-item.queue-cancel .queue-accent::before {
        background-color: var(--tq-status-active-accent);
      }

      .queue-item.queue-interrupted .queue-accent::before {
        background-color: var(--tq-status-interrupted-accent);
      }

      .queue-item.queue-failed .queue-accent::before {
        background-color: var(--tq-status-failed-accent);
      }

      .job-identity {
        display: flex;
        align-items: center;
        gap: 14px;
        min-width: 0;
      }

      .thumb {
        width: 108px;
        height: 70px;
        border-radius: var(--tq-radius-sm);
        overflow: hidden;
        background-color: #16181c;
        flex-shrink: 0;
      }

      .thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      .job-info {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .job-name {
        font-size: 15px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        word-break: break-word;
      }

      .job-meta {
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
      }

      /* Timestamp with M3 plain hover/focus tooltip */
      .time-trigger {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        width: fit-content;
        white-space: nowrap;
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
        cursor: default;
        border-bottom: 1px dotted var(--md-sys-color-outline-variant);
      }

      .time-trigger tq-icon {
        --tq-icon-size: 14px;
        opacity: 0.85;
      }

      .time-trigger:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 2px;
        border-radius: 3px;
      }

      .time-tooltip {
        display: none;
        position: absolute;
        left: 50%;
        top: calc(100% + 8px);
        z-index: 40;
        min-width: 210px;
        padding: 8px 12px;
        border-radius: var(--tq-radius-sm);
        background-color: var(--md-sys-color-inverse-surface);
        color: var(--md-sys-color-inverse-on-surface);
        font-size: 12px;
        line-height: 18px;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
        pointer-events: none;
        transform: translateX(-50%);
      }

      .time-trigger:hover .time-tooltip,
      .time-trigger:focus .time-tooltip {
        display: block;
      }

      .progress-col {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-top: 22px;
        min-width: 0;
      }

      .progress-col md-linear-progress {
        width: 100%;
        --md-linear-progress-track-height: 6px;
        --md-linear-progress-active-indicator-height: 6px;
        --md-linear-progress-track-shape: 9999px;
      }

      .queue-done .progress-col md-linear-progress {
        --md-linear-progress-active-indicator-color: var(--tq-status-done-accent);
      }

      .queue-interrupted .progress-col md-linear-progress {
        --md-linear-progress-active-indicator-color: var(--tq-status-interrupted-accent);
      }

      .queue-failed .progress-col md-linear-progress {
        --md-linear-progress-active-indicator-color: var(--tq-status-failed-accent);
      }

      .progress-meta {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .status-col {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 8px;
        white-space: nowrap;
      }

      .actions-col {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 86px;
        align-items: center;
        gap: 8px;
      }

      .primary-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
      }

      .cancel-button,
      .remove-button {
        min-width: 96px;
      }

      .log-slot {
        width: 86px;
        flex-shrink: 0;
        display: flex;
        justify-content: flex-end;
      }

      @container queue (max-width: 1005px) {
        .queue-item {
          grid-template-columns: minmax(0, 1fr) 84px 196px;
          grid-template-rows: auto auto;
          gap: 12px 20px;
          padding: 14px 16px 14px 20px;
        }

        .job-identity {
          grid-column: 1 / 3;
          grid-row: 1;
        }

        .status-col {
          grid-column: 3;
          grid-row: 1;
          justify-self: end;
          align-self: center;
        }

        .progress-col {
          grid-column: 1;
          grid-row: 2;
          padding-top: 12px;
          align-self: center;
        }

        .actions-col {
          grid-column: 2 / 4;
          grid-row: 2;
        }

        .time-tooltip {
          left: auto;
          right: 0;
          top: calc(100% + 8px);
          transform: none;
        }
      }

      @container queue (max-width: 580px) {
        .queue-item {
          grid-template-columns: 1fr;
          grid-template-rows: auto;
          gap: 12px;
          padding: 14px 14px 14px 18px;
        }

        .job-identity,
        .status-col,
        .progress-col,
        .actions-col {
          grid-column: auto;
          grid-row: auto;
        }

        .thumb {
          width: 84px;
          height: 58px;
        }

        .progress-col {
          padding-top: 0;
        }

        .status-col {
          justify-self: start;
          gap: 10px;
        }

        .time-tooltip {
          left: 0;
          right: auto;
          top: calc(100% + 6px);
          transform: none;
        }

        .actions-col {
          display: flex;
          justify-content: space-between;
          flex-wrap: wrap;
        }

        .primary-actions {
          justify-content: flex-start;
          flex-wrap: wrap;
        }

        .primary-actions .action-tooltip {
          left: 0;
          right: auto;
          max-width: min(240px, calc(100vw - 48px));
        }

        .log-slot {
          width: auto;
        }
      }
    `,
  ];

  render() {
    const sortedJobs = this._sortedJobs();
    const doneCount = this.jobs.filter((j) => j.State === 'done').length;
    const summaryTokens = this._summaryTokens();

    return html`
      <div class="page">
        <section class="card">
          <div class="card-header">
            <div>
              <h1>Timelapse Process Queue</h1>
              ${summaryTokens.length > 0
                ? html`
                    <div class="summary-tokens">
                      ${summaryTokens.map(
                        (tok, i) => html`
                          ${i > 0 ? html`<span class="summary-dot" aria-hidden="true">·</span>` : ''}
                          <span class="summary-token">${tok}</span>
                        `
                      )}
                    </div>
                  `
                : html`<p class="subtitle">Jobs run sequentially using FFmpeg.</p>`}
            </div>

            ${this.jobs.length > 0
              ? html`
                  <div class="header-actions">
                    <md-outlined-button
                      id="sort-toggle-button"
                      @click="${this._toggleSortOrder}"
                      title="Toggle queue sort order"
                    >
                      <tq-icon slot="icon" name="swap_vert"></tq-icon>
                      ${this.sortOrder === 'newest' ? 'Newest first' : 'Oldest first'}
                    </md-outlined-button>

                    ${doneCount > 0
                      ? html`
                          <span class="tooltip-wrap">
                            <md-outlined-button
                              id="remove-finished-button"
                              aria-describedby="remove-finished-tip"
                              ?disabled="${this.busyOp}"
                              @click="${this._onRemoveFinished}"
                            >
                              <tq-icon slot="icon" name="delete_sweep"></tq-icon>
                              Remove Finished (${doneCount})
                            </md-outlined-button>
                            <span id="remove-finished-tip" class="action-tooltip" role="tooltip">
                              Removes finished jobs from the queue only — does not delete any files.
                            </span>
                          </span>
                        `
                      : ''}
                  </div>
                `
              : ''}
          </div>

          ${sortedJobs.length > 0
            ? html`
                <div class="queue-list">
                  ${sortedJobs.map((item) => {
                    const isRename = Boolean(item.Config?.RenameOnly);
                    const isActive = item.State === 'active';
                    const isCancel = item.State === 'cancel';
                    const canRetry = item.State === 'interrupted' || item.State === 'failed';
                    const canRemove = !isActive && !isCancel;
                    const progress = Math.max(0, Math.min(100, item.Progress || 0));
                    const ts = this._timestampDisplay(item);

                    return html`
                      <div class="queue-item queue-${item.State}">
                        <div class="queue-accent" aria-hidden="true"></div>
                        <div class="job-identity">
                          ${!isRename
                            ? html`
                                <div class="thumb">
                                  <img
                                    src="${imageUrl(item.ImagePath, { thumb: true })}"
                                    alt="${item.TimelapseName}"
                                  >
                                </div>
                              `
                            : ''}

                          <div class="job-info">
                            <div class="job-name">
                              ${isRename
                                ? `${item.Config?.OutputName}000000.jpg (Rename)`
                                : `${item.Config?.OutputName}.mp4`}
                            </div>
                            ${!isRename && item.Config?.OutputProfileName
                              ? html`<div class="job-meta">${formatProfileName(item.Config.OutputProfileName)}</div>`
                              : ''}
                            <div class="job-meta">
                              ${item.TimelapseName} · ${item.ExpectedFrames} images
                            </div>
                          </div>
                        </div>

                        <div class="progress-col">
                          <md-linear-progress .value="${progress / 100}"></md-linear-progress>
                          <div class="progress-meta">
                            <span>${progress}%</span>
                            <span>${item.ElapsedString || ''}</span>
                          </div>
                        </div>

                        <div class="status-col">
                          <tq-status-badge .state="${item.State}"></tq-status-badge>
                          ${ts.primaryLabel
                            ? html`
                                <div
                                  class="time-trigger"
                                  tabindex="0"
                                  aria-label="${ts.primaryLabel}. ${ts.tooltipLines.join('. ')}"
                                >
                                  <tq-icon name="schedule"></tq-icon>
                                  <span>${ts.primaryLabel}</span>
                                  ${ts.tooltipLines.length > 0
                                    ? html`
                                        <div class="time-tooltip" role="tooltip">
                                          ${ts.tooltipLines.map((line) => html`<div>${line}</div>`)}
                                        </div>
                                      `
                                    : ''}
                                </div>
                              `
                            : ''}
                        </div>

                        <div class="actions-col">
                          <div class="primary-actions">
                            ${isActive
                              ? html`
                                  <md-outlined-button
                                    class="cancel-button"
                                    @click="${() => this._runOp('/queue-cancel', 'cancel', item.ID)}"
                                  >
                                    Cancel
                                  </md-outlined-button>
                                `
                              : ''}

                            ${canRetry
                              ? html`
                                  <md-filled-tonal-button
                                    class="retry-button"
                                    @click="${() => this._runOp('/queue-retry', 'retry', item.ID)}"
                                  >
                                    <tq-icon slot="icon" name="refresh"></tq-icon>
                                    Retry
                                  </md-filled-tonal-button>
                                `
                              : ''}

                            ${canRemove
                              ? html`
                                  <span class="tooltip-wrap">
                                    <md-outlined-button
                                      class="remove-button"
                                      aria-describedby="remove-tip-${item.ID}"
                                      @click="${() => this._runOp('/queue-remove', 'remove', item.ID)}"
                                    >
                                      Remove
                                    </md-outlined-button>
                                    <span id="remove-tip-${item.ID}" class="action-tooltip" role="tooltip">
                                      Removes from the queue only — does not delete any files.
                                    </span>
                                  </span>
                                `
                              : ''}
                          </div>

                          <div class="log-slot">
                            ${item.LogPath
                              ? html`
                                  <md-text-button
                                    class="log-button"
                                    href="${logUrl(item.ImagePath, item.LogPath)}"
                                    target="_blank"
                                  >
                                    <tq-icon slot="icon" name="description"></tq-icon>
                                    Log
                                  </md-text-button>
                                `
                              : ''}
                          </div>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              `
            : html`
                <div class="empty-state">
                  <tq-icon name="view_list"></tq-icon>
                  <div class="empty-state-title">No timelapse jobs queued</div>
                  <p class="supporting-text">Select a timelapse image sequence to add your first job.</p>
                  <md-filled-button @click="${() => navigate('browse')}">
                    <tq-icon slot="icon" name="add"></tq-icon>
                    Browse Timelapses
                  </md-filled-button>
                </div>
              `}
        </section>
      </div>
    `;
  }
}

customElements.define('tq-queue', Queue);
