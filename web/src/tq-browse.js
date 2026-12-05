import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/text-button.js';
import '@material/web/divider/divider.js';
import '@material/web/iconbutton/icon-button.js';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import './components/tq-dir-browser.js';
import { fetchTimelapse, imageUrl } from './api.js';
import { formatDuration, formatProfileName, formatTimestamp } from './format.js';
import { getEffectById } from './effects.js';
import { getRecentCommonDirectory, getLastJobConfig, normalizeDirPath } from './recent.js';
import { rootDisplayLabel, isVideoItem } from './browser-utils.js';
import { navigate } from './router.js';

export class Browse extends LitElement {
  static properties = {
    path: { type: String },
    response: { type: Object },
    parts: { type: Array },
    timelapseSummary: { type: Object },
    recentCommon: { type: Object },
    lastJob: { type: Object },
  };

  constructor() {
    super();
    this.path = '';
    this.response = null;
    this.parts = [];
    this.timelapseSummary = null;
    this.recentCommon = { dir: '', count: 0 };
    this.lastJob = null;
  }

  connectedCallback() {
    super.connectedCallback();
    this.recentCommon = getRecentCommonDirectory();
    this.lastJob = getLastJobConfig();
  }

  async _refreshSummary() {
    if (!this.parts.length) {
      this.timelapseSummary = null;
      return;
    }
    try {
      const joined = this.parts.map((p) => p.Path).join(',');
      this.timelapseSummary = await fetchTimelapse(joined);
    } catch {
      this.timelapseSummary = null;
    }
  }

  _onPathChanged(e) {
    this.path = e.detail?.path || '';
    this.response = e.detail?.response || null;
  }

  _onJumpRecent() {
    if (!this.recentCommon?.dir) {
      return;
    }
    const browser = this.renderRoot.querySelector('tq-dir-browser');
    if (browser) {
      browser.loadDirectory(this.recentCommon.dir, { isQuickJump: true });
    }
  }

  _onRepeatLast() {
    if (!this.lastJob?.Path) {
      return;
    }
    navigate('setup', { path: this.lastJob.Path, preset: 'last' });
  }

  _onAddPart(timelapse) {
    if (!timelapse) {
      return;
    }
    this.parts = [...this.parts, timelapse];
    this._refreshSummary();
  }

  _onRemovePart(index) {
    this.parts = this.parts.filter((_, i) => i !== index);
    this._refreshSummary();
  }

  _onClearParts() {
    this.parts = [];
    this.timelapseSummary = null;
  }

  _onFinalize() {
    if (!this.parts.length) {
      return;
    }
    const joined = this.parts.map((p) => p.Path).join(',');
    this.parts = [];
    this.timelapseSummary = null;
    navigate('setup', { path: joined });
  }

  _partFolderLabel(item) {
    const cleaned = (item?.ParentPath || '').replace(/^\.?\/+|\/+$/g, '');
    if (!cleaned || cleaned === '.') {
      return '';
    }
    const segs = cleaned.split('/').filter(Boolean);
    return segs[segs.length - 1] || '';
  }

  _selectedItemMeta(item) {
    if (!isVideoItem(item)) {
      return `${item.Count} ${item.Count === 1 ? 'image' : 'images'}`;
    }
    if (item.Probed && item.DurationSec > 0) {
      const fpsStr = item.SourceFPS > 0 ? ` · ${Math.round(item.SourceFPS)} fps` : '';
      return `${formatTimestamp(item.DurationSec)}${fpsStr}`;
    }
    return 'Video';
  }

  static styles = [
    sharedStyles,
    css`
      /* Sticky Right Sidebar Stack (Selected Parts + Quick Access) */
      .sidebar-stack {
        position: sticky;
        top: 84px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .sidebar-stack > .sidebar-card {
        position: static;
      }

      .sidebar-card md-divider {
        margin: 0;
      }

      .quick-access-list {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .quick-access-list md-divider {
        margin: 0;
      }

      .quick-item {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .quick-item-header {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        min-width: 0;
      }

      .quick-icon-badge {
        width: 34px;
        height: 34px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }

      .quick-icon-badge tq-icon {
        --tq-icon-size: 18px;
      }

      .quick-item-meta {
        min-width: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .quick-overline {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--md-sys-color-primary);
        line-height: 15px;
      }

      .quick-value {
        font-size: 13px;
        font-weight: 500;
        line-height: 19px;
        color: var(--md-sys-color-on-surface);
        overflow-wrap: break-word;
      }

      .quick-sub {
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
        overflow-wrap: break-word;
      }

      .quick-sep {
        margin: 0 4px;
        color: var(--md-sys-color-outline);
      }

      .quick-item md-filled-tonal-button {
        width: 100%;
      }

      .selected-folder {
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
      }

      .sidebar-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .count-pill {
        min-width: 24px;
        height: 24px;
        padding: 0 8px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        font-size: 12px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      .sidebar-empty {
        padding: 18px 14px;
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-low);
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
      }

      .sidebar-empty tq-icon {
        --tq-icon-size: 28px;
        color: var(--md-sys-color-outline);
      }

      .selected-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 360px;
        overflow-y: auto;
      }

      .selected-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 8px 8px 10px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-low);
      }

      .selected-thumb {
        width: 56px;
        height: 42px;
        border-radius: 6px;
        overflow: hidden;
        background-color: #16181c;
        flex-shrink: 0;
        display: block;
      }

      .selected-thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      .selected-meta {
        flex: 1;
        min-width: 0;
      }

      .timelapse-name {
        font-size: 13px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .timelapse-count {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .selected-item md-icon-button {
        --md-icon-button-icon-size: 18px;
        --md-icon-button-state-layer-width: 34px;
        --md-icon-button-state-layer-height: 34px;
        flex-shrink: 0;
      }

      .sidebar-actions {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .sidebar-actions md-filled-button,
      .sidebar-actions md-text-button {
        width: 100%;
      }

      @container page (max-width: 900px) {
        .sidebar-stack {
          position: static;
        }

        .sidebar-stack.has-selection {
          order: -1;
        }

        .sidebar-stack.mobile-empty {
          display: none;
        }

        .selected-parts.is-empty {
          display: none;
        }
      }
    `,
  ];

  render() {
    const selectedCounts = {};
    for (const part of this.parts) {
      if (part?.Path) {
        selectedCounts[part.Path] = (selectedCounts[part.Path] || 0) + 1;
      }
    }

    const hasSelectedVideo = this.parts.some((p) => isVideoItem(p));
    const totalCount = this.timelapseSummary?.Count ?? this.parts.reduce((s, p) => s + (p.Count || 0), 0);
    const totalVideoDur =
      this.timelapseSummary?.DurationSec ??
      this.parts.reduce((s, p) => s + (Number(p.DurationSec) || 0), 0);
    const rootLabel = rootDisplayLabel(this.response);

    const commonDir = this.recentCommon?.dir || '';
    const recentCount = this.recentCommon?.count || 0;
    const showRecentShortcut =
      Boolean(commonDir) && normalizeDirPath(this.path) !== normalizeDirPath(commonDir);
    const recentSegments = commonDir ? [rootLabel, ...commonDir.split('/').filter(Boolean)] : [];
    const showRepeatLast = Boolean(this.lastJob?.Path) && this.parts.length === 0;
    const lastJobName = this.lastJob
      ? `${this.lastJob.OutputName || 'Untitled'}${this.lastJob.RenameOnly ? '000000.jpg' : '.mp4'}`
      : '';
    const lastJobSpec = this.lastJob
      ? this.lastJob.RenameOnly
        ? 'Rename Image Sequence'
        : `${formatProfileName(this.lastJob.OutputProfileName || '')}${this.lastJob.FrameRate ? ` · ${this.lastJob.FrameRate} fps` : ''}${this.lastJob.Stack ? ` · ${getEffectById(this.lastJob.StackMode).shortLabel}` : ''}`
      : '';

    return html`
      <div class="page-with-sidebar">
        <section class="card">
          <div class="card-header">
            <div class="card-title-group">
              <span class="step-badge">1</span>
              <div>
                <h1>Select a Timelapse Part</h1>
                <p class="subtitle">Browse directories and choose one or more image sequences or videos.</p>
              </div>
            </div>
          </div>

          <tq-dir-browser
            mode="media"
            .path="${this.path}"
            .selectedCounts="${selectedCounts}"
            @tq-path-changed="${this._onPathChanged}"
            @tq-add-part="${(e) => this._onAddPart(e.detail?.item)}"
          ></tq-dir-browser>
        </section>

        <!-- Sticky Right Sidebar (Selected Parts + Quick Access) -->
        <div
          class="sidebar-stack ${this.parts.length > 0 ? 'has-selection' : ''} ${this.parts.length === 0 && !showRecentShortcut && !showRepeatLast ? 'mobile-empty' : ''}"
        >
          <aside
            class="card sidebar-card selected-parts ${this.parts.length === 0 ? 'is-empty' : ''}"
            aria-label="Selected timelapse parts"
          >
            <div class="sidebar-header">
              <h2>Selected Parts</h2>
              ${this.parts.length > 0
                ? html`<span class="count-pill">${this.parts.length}</span>`
                : ''}
            </div>

            ${this.parts.length === 0
              ? html`
                  <div class="sidebar-empty">
                    <tq-icon name="playlist_add"></tq-icon>
                    <p class="supporting-text">
                      Add one or more image sequences or videos to start a timelapse job. You can combine parts across folders.
                    </p>
                  </div>
                `
              : html`
                  <div class="selected-list">
                    ${this.parts.map((item, idx) => {
                      const folderLabel = this._partFolderLabel(item);
                      return html`
                        <div class="selected-item">
                          <a
                            class="selected-thumb"
                            href="${imageUrl(item.Path)}"
                            target="_blank"
                            title="Open full-resolution preview"
                          >
                            <img src="${imageUrl(item.Path, { thumb: true })}" alt="${item.Name}">
                          </a>
                          <div class="selected-meta">
                            <div
                              class="timelapse-name"
                              title="${folderLabel ? `${folderLabel}/${item.Name}` : item.Name}"
                            >
                              ${item.Name}
                            </div>
                            <div class="timelapse-count">
                              ${folderLabel ? html`<span class="selected-folder">${folderLabel}</span> · ` : ''}${this._selectedItemMeta(item)}
                            </div>
                          </div>
                          <md-icon-button
                            class="remove-part-button"
                            aria-label="Remove ${item.Name}"
                            @click="${() => this._onRemovePart(idx)}"
                          >
                            <tq-icon name="close"></tq-icon>
                          </md-icon-button>
                        </div>
                      `;
                    })}
                  </div>

                  <md-divider></md-divider>

                  ${(() => {
                    if (hasSelectedVideo) {
                      return html`
                        <div class="duration-callout">
                          <div class="duration-callout-top">
                            <span class="duration-callout-label">
                              <tq-icon name="videocam"></tq-icon>
                              Source Video
                            </span>
                            <span class="duration-callout-fps">${this.parts.length} ${this.parts.length === 1 ? 'clip' : 'clips'}</span>
                          </div>
                          <div class="duration-callout-main">
                            <span class="duration-callout-value">
                              ${totalVideoDur > 0 ? formatTimestamp(totalVideoDur) : 'Video'}
                            </span>
                            <span class="duration-callout-frames">
                              ${totalCount > 0 ? `${totalCount.toLocaleString()} source frames` : ''}
                            </span>
                          </div>
                          <div class="duration-callout-note">
                            Choose how often to extract frames on the next screen.
                          </div>
                        </div>
                      `;
                    }
                    const estSecs = totalCount / 60;
                    const isShort = totalCount > 0 && estSecs < 3;
                    return html`
                      <div class="duration-callout ${isShort ? 'is-short' : ''}">
                        <div class="duration-callout-top">
                          <span class="duration-callout-label">
                            <tq-icon name="${isShort ? 'warning' : 'schedule'}"></tq-icon>
                            Output Duration
                          </span>
                          <span class="duration-callout-fps">60 fps</span>
                        </div>
                        <div class="duration-callout-main">
                          <span class="duration-callout-value">${formatDuration(totalCount, 60)}</span>
                          <span class="duration-callout-frames">
                            ${totalCount} ${totalCount === 1 ? 'frame' : 'frames'}${estSecs >= 60 ? ` · ${Math.round(estSecs)}s` : ''}
                          </span>
                        </div>
                        ${isShort
                          ? html`
                              <div class="duration-callout-note">
                                Short clip at 60 fps (you can switch to 30 fps in Configure).
                              </div>
                            `
                          : ''}
                      </div>
                    `;
                  })()}

                  <div class="sidebar-actions">
                    <md-filled-button class="finalize" trailing-icon @click="${this._onFinalize}">
                      New Timelapse Job
                      <tq-icon slot="icon" name="arrow_forward"></tq-icon>
                    </md-filled-button>
                    <md-text-button @click="${this._onClearParts}">
                      Clear Selection
                    </md-text-button>
                  </div>
                `}
          </aside>

          ${showRecentShortcut || showRepeatLast
            ? html`
                <aside class="card sidebar-card quick-access-card" aria-label="Quick access">
                  <div class="sidebar-header">
                    <h2>Quick Access</h2>
                  </div>

                  <div class="quick-access-list">
                    ${showRecentShortcut
                      ? html`
                          <div class="quick-item">
                            <div class="quick-item-header">
                              <span class="quick-icon-badge" aria-hidden="true">
                                <tq-icon name="history"></tq-icon>
                              </span>
                              <div class="quick-item-meta">
                                <span class="quick-overline">
                                  Recent Folder · ${recentCount} ${recentCount === 1 ? 'job' : 'jobs'}
                                </span>
                                <span class="quick-value">
                                  ${recentSegments.map(
                                    (seg, i) =>
                                      html`${i > 0 ? html`<span class="quick-sep">/</span><wbr>` : ''}${seg}`
                                  )}
                                </span>
                              </div>
                            </div>
                            <md-filled-tonal-button
                              id="recent-jump-button"
                              trailing-icon
                              @click="${this._onJumpRecent}"
                            >
                              Jump to folder
                              <tq-icon slot="icon" name="arrow_forward"></tq-icon>
                            </md-filled-tonal-button>
                          </div>
                        `
                      : ''}

                    ${showRecentShortcut && showRepeatLast ? html`<md-divider></md-divider>` : ''}

                    ${showRepeatLast
                      ? html`
                          <div class="quick-item">
                            <div class="quick-item-header">
                              <span class="quick-icon-badge" aria-hidden="true">
                                <tq-icon name="refresh"></tq-icon>
                              </span>
                              <div class="quick-item-meta">
                                <span class="quick-overline">Repeat Last Timelapse</span>
                                <span class="quick-value">${lastJobName}</span>
                                <span class="quick-sub">${lastJobSpec}</span>
                                <span class="quick-sub">${this.lastJob.Path}</span>
                              </div>
                            </div>
                            <md-filled-tonal-button
                              id="repeat-last-button"
                              trailing-icon
                              @click="${this._onRepeatLast}"
                            >
                              Recreate &amp; Edit
                              <tq-icon slot="icon" name="arrow_forward"></tq-icon>
                            </md-filled-tonal-button>
                          </div>
                        `
                      : ''}
                  </div>
                </aside>
              `
            : ''}
        </div>
      </div>
    `;
  }
}

customElements.define('tq-browse', Browse);
