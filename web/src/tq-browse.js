import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/divider/divider.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/progress/circular-progress.js';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import { fetchDirectory, fetchTimelapse, imageUrl } from './api.js';
import {
  formatDuration,
  formatProfileName,
  formatTimestamp,
  formatVideoResolution,
  formatFileSize,
} from './format.js';
import { getEffectById } from './effects.js';
import { getRecentCommonDirectory, getLastJobConfig, normalizeDirPath } from './recent.js';
import { navigate } from './router.js';

export class Browse extends LitElement {
  static properties = {
    path: { type: String },
    response: { type: Object },
    parts: { type: Array },
    timelapseSummary: { type: Object },
    recentCommon: { type: Object },
    lastJob: { type: Object },
    showRenderedOutputs: { type: Boolean },
    loading: { type: Boolean },
    error: { type: String },
  };

  constructor() {
    super();
    this.path = '';
    this.response = null;
    this.parts = [];
    this.timelapseSummary = null;
    this.recentCommon = { dir: '', count: 0 };
    this.lastJob = null;
    this.showRenderedOutputs = false;
    this.loading = false;
    this.error = '';
  }

  connectedCallback() {
    super.connectedCallback();
    this.recentCommon = getRecentCommonDirectory();
    this.lastJob = getLastJobConfig();
    const initialPath = this.path || window.tqDesktop?.initialPath || '';
    this._loadDirectory(initialPath, { fallbackToRoot: Boolean(!this.path && window.tqDesktop?.initialPath) });
  }

  async _loadDirectory(path, { isQuickJump = false, fallbackToRoot = false } = {}) {
    const prevPath = this.path;
    this.loading = true;
    this.error = '';
    try {
      const resp = await fetchDirectory(path);
      this.path = path;
      this.response = resp;
      this.showRenderedOutputs = false;
    } catch (err) {
      if (fallbackToRoot && path) {
        await this._loadDirectory('');
        return;
      }
      if (isQuickJump) {
        this.path = prevPath;
        this.dispatchEvent(
          new CustomEvent('toast', {
            detail: `Recent folder "${path}" is no longer available.`,
            bubbles: true,
            composed: true,
          })
        );
      } else {
        this.error = err.message || 'Failed to load directory';
      }
    } finally {
      this.loading = false;
    }
  }

  async _onPickFolder() {
    if (!window.tqDesktop?.pickFolder) {
      return;
    }
    try {
      const result = await window.tqDesktop.pickFolder(this.path);
      if (!result || result.canceled) {
        return;
      }
      if (result.error) {
        this.dispatchEvent(
          new CustomEvent('toast', {
            detail: result.error,
            bubbles: true,
            composed: true,
          })
        );
        return;
      }
      if (typeof result.path === 'string') {
        await this._loadDirectory(result.path);
      }
    } catch (err) {
      this.dispatchEvent(
        new CustomEvent('toast', {
          detail: `Could not choose folder: ${err.message || err}`,
          bubbles: true,
          composed: true,
        })
      );
    }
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

  _selectedCountFor(path) {
    return this.parts.filter((p) => p.Path === path).length;
  }

  _onSelectDir(path) {
    this._loadDirectory(path);
  }

  _onJumpRecent() {
    if (!this.recentCommon?.dir) {
      return;
    }
    this._loadDirectory(this.recentCommon.dir, { isQuickJump: true });
  }

  _onRepeatLast() {
    if (!this.lastJob?.Path) {
      return;
    }
    navigate('setup', { path: this.lastJob.Path, preset: 'last' });
  }

  _onAddPart(timelapse) {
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

  static styles = [
    sharedStyles,
    css`
      .breadcrumbs {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px 12px;
        padding: 8px 12px;
        background-color: var(--md-sys-color-surface-container-low);
        border-radius: var(--tq-radius-md);
        margin-bottom: 16px;
      }

      .breadcrumb-trail {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px;
        min-width: 0;
        flex: 1;
      }

      .pick-folder-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-primary);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 120ms ease, border-color 120ms ease;
      }

      .pick-folder-btn:hover {
        background-color: var(--md-sys-color-primary-container);
        border-color: var(--md-sys-color-primary);
      }

      .pick-folder-btn:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 1px;
      }

      .pick-folder-btn tq-icon {
        --tq-icon-size: 16px;
      }

      .crumb {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border: none;
        border-radius: var(--tq-radius-sm);
        background: transparent;
        color: var(--md-sys-color-primary);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 120ms ease;
      }

      .crumb:hover {
        background-color: var(--md-sys-color-surface-container-high);
      }

      .crumb.current {
        color: var(--md-sys-color-on-surface);
        font-weight: 600;
      }

      .crumb.current tq-icon {
        color: var(--md-sys-color-on-surface-variant);
      }

      .crumb tq-icon {
        --tq-icon-size: 17px;
      }

      .crumb-sep {
        --tq-icon-size: 18px;
        color: var(--md-sys-color-outline);
      }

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

      .section-block {
        margin-bottom: 20px;
      }

      .section-block:last-child {
        margin-bottom: 0;
      }

      .section-hint {
        margin: -6px 0 12px 0;
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .files.dirs {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
      }

      .dir-button {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease;
      }

      .dir-button:hover {
        background-color: var(--md-sys-color-surface-container-low);
        border-color: var(--md-sys-color-primary);
      }

      .dir-button:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 1px;
      }

      .dir-button tq-icon {
        --tq-icon-size: 20px;
        color: var(--md-sys-color-primary);
      }

      .dir-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface-variant);
        font-size: 11px;
        font-weight: 500;
        line-height: 16px;
        white-space: nowrap;
      }

      .dir-badge.is-multi {
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        font-weight: 600;
      }

      .folder-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        padding: 9px 10px 9px 12px;
        border: none;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        text-align: left;
        cursor: pointer;
        transition: background-color 140ms ease, color 140ms ease;
      }

      .folder-card-header:hover {
        background-color: color-mix(
          in srgb,
          var(--md-sys-color-primary-container) 48%,
          var(--md-sys-color-surface-container-low)
        );
      }

      .folder-card-header:hover .folder-card-name,
      .folder-card-header:hover .folder-card-chevron {
        color: var(--md-sys-color-primary);
      }

      .folder-card-header:hover .folder-card-chevron {
        transform: translateX(2px);
      }

      .folder-card-header:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -2px;
      }

      .timelapse.is-selected .folder-card-header {
        background-color: color-mix(
          in srgb,
          var(--md-sys-color-primary-container) 55%,
          var(--md-sys-color-surface-container-low)
        );
        border-bottom-color: color-mix(
          in srgb,
          var(--md-sys-color-primary) 26%,
          var(--md-sys-color-outline-variant)
        );
      }

      .folder-card-title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }

      .folder-card-title tq-icon {
        --tq-icon-size: 18px;
        color: var(--md-sys-color-primary);
      }

      .folder-card-name {
        font-size: 14px;
        font-weight: 600;
        line-height: 20px;
        color: var(--md-sys-color-on-surface);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        transition: color 140ms ease;
      }

      .folder-card-nav {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .folder-sub-badge {
        padding: 2px 7px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface-variant);
        font-size: 11px;
        font-weight: 500;
        line-height: 16px;
        white-space: nowrap;
      }

      .folder-card-chevron {
        --tq-icon-size: 18px;
        color: var(--md-sys-color-on-surface-variant);
        transition: transform 140ms ease, color 140ms ease;
      }

      .selected-folder {
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
      }

      md-divider {
        margin: 20px 0;
      }

      .sidebar-card md-divider {
        margin: 0;
      }

      .files.timelapses {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(215px, 1fr));
        gap: 16px;
      }

      .timelapse {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-lowest);
        overflow: hidden;
        transition: border-color 140ms ease;
      }

      .timelapse:hover {
        border-color: var(--md-sys-color-outline);
      }

      .timelapse.is-selected {
        border-color: var(--md-sys-color-primary);
      }

      .thumb-wrapper {
        position: relative;
      }

      .thumb-link {
        display: block;
        aspect-ratio: 4 / 3;
        background-color: #16181c;
        overflow: hidden;
      }

      .thumb-link img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
        transition: transform 200ms ease;
      }

      .thumb-link:hover img {
        transform: scale(1.02);
      }

      .added-chip {
        position: absolute;
        top: 10px;
        right: 10px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 9px 3px 7px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-primary);
        color: var(--md-sys-color-on-primary);
        font-size: 11px;
        font-weight: 600;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.24);
      }

      .added-chip tq-icon {
        --tq-icon-size: 14px;
      }

      .media-type-chip {
        position: absolute;
        top: 10px;
        left: 10px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 8px 3px 6px;
        border-radius: var(--tq-radius-pill);
        background-color: rgba(20, 22, 26, 0.78);
        color: #ffffff;
        font-size: 11px;
        font-weight: 600;
        backdrop-filter: blur(4px);
      }

      .media-type-chip tq-icon {
        --tq-icon-size: 14px;
      }

      .rendered-toggle-row {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        margin-top: 16px;
      }

      .rendered-toggle-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background: transparent;
        color: var(--md-sys-color-on-surface-variant);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease;
      }

      .rendered-toggle-btn:hover {
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface);
      }

      .rendered-toggle-btn tq-icon {
        --tq-icon-size: 15px;
      }

      .timelapse-body {
        padding: 12px 14px 14px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex: 1;
      }

      .timelapse-meta {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .timelapse-name {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        word-break: break-word;
      }

      .timelapse-count {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .timelapse-action {
        margin-top: auto;
      }

      .timelapse-action md-filled-tonal-button {
        width: 100%;
      }

      /* Sticky Right Confirmation Sidebar */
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

      .selected-meta .timelapse-name {
        font-size: 13px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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

      .loading-row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 16px 0;
        color: var(--md-sys-color-on-surface-variant);
      }

      md-circular-progress {
        --md-circular-progress-size: 28px;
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

  _rootLabel() {
    if (this.response?.MultiDrive) {
      return 'This PC';
    }
    const raw = (this.response?.OpenPathPrefix || '').trim();
    if (!raw) {
      return 'Home';
    }
    // Keep bare Windows drive root ("Z:\") or POSIX root ("/") intact;
    // trim trailing slash on longer paths (e.g. "/media/timelapses/" -> "/media/timelapses").
    if (/^[A-Za-z]:\\$/.test(raw) || raw === '/') {
      return raw;
    }
    return raw.replace(/[\\/]+$/, '');
  }

  _partFolderLabel(item) {
    const cleaned = (item?.ParentPath || '').replace(/^\.?\/+|\/+$/g, '');
    if (!cleaned || cleaned === '.') {
      return '';
    }
    const segs = cleaned.split('/').filter(Boolean);
    return segs[segs.length - 1] || '';
  }

  _isVideoItem(item) {
    return item?.Kind === 'video';
  }

  _itemSubtitle(item) {
    if (!this._isVideoItem(item)) {
      return `${item.Count} ${item.Count === 1 ? 'image' : 'images'} · ${formatDuration(item.Count, 60)} at 60 fps`;
    }
    if (item.Probed && item.DurationSec > 0) {
      const parts = [formatTimestamp(item.DurationSec)];
      if (item.SourceFPS > 0) {
        parts.push(`${Math.round(item.SourceFPS)} fps`);
      }
      const res = formatVideoResolution(item.Width, item.Height);
      if (res) {
        parts.push(res);
      }
      return parts.join(' · ');
    }
    const sz = formatFileSize(item.FileSize);
    return sz ? `Video · ${sz}` : 'Video';
  }

  _selectedItemMeta(item) {
    if (!this._isVideoItem(item)) {
      return `${item.Count} ${item.Count === 1 ? 'image' : 'images'}`;
    }
    if (item.Probed && item.DurationSec > 0) {
      const fpsStr = item.SourceFPS > 0 ? ` · ${Math.round(item.SourceFPS)} fps` : '';
      return `${formatTimestamp(item.DurationSec)}${fpsStr}`;
    }
    return 'Video';
  }

  _renderTimelapseCard(item, { dir = null } = {}) {
    const selectedCount = this._selectedCountFor(item.Path);
    const subdirCount = dir?.SubdirCount || 0;
    const isVideo = this._isVideoItem(item);
    return html`
      <div class="timelapse ${dir ? 'is-folder-card' : ''} ${isVideo ? 'is-video-card' : ''} ${selectedCount > 0 ? 'is-selected' : ''}">
        ${dir
          ? html`
              <button
                type="button"
                class="folder-card-header"
                title="Open folder ${dir.Name}"
                @click="${() => this._onSelectDir(dir.Path)}"
              >
                <span class="folder-card-title">
                  <tq-icon name="folder"></tq-icon>
                  <span class="folder-card-name">${dir.Name}</span>
                </span>
                <span class="folder-card-nav">
                  ${subdirCount > 0
                    ? html`
                        <span class="folder-sub-badge">
                          +${subdirCount} ${subdirCount === 1 ? 'folder' : 'folders'}
                        </span>
                      `
                    : ''}
                  <tq-icon class="folder-card-chevron" name="chevron_right"></tq-icon>
                </span>
              </button>
            `
          : ''}
        <div class="thumb-wrapper">
          <a
            class="thumb-link"
            href="${imageUrl(item.Path)}"
            target="_blank"
            title="Open full-resolution preview"
          >
            <img
              src="${imageUrl(item.Path, { thumb: true })}"
              alt="${dir ? `${dir.Name}: ${item.Name}` : item.Name}"
              loading="lazy"
            >
          </a>
          ${isVideo
            ? html`
                <span class="media-type-chip">
                  <tq-icon name="videocam"></tq-icon>
                  ${item.IsRenderedOutput ? 'Rendered' : 'Video'}
                </span>
              `
            : ''}
          ${selectedCount > 0
            ? html`
                <span class="added-chip">
                  <tq-icon name="check"></tq-icon>
                  ${selectedCount > 1 ? `Added ×${selectedCount}` : 'Added'}
                </span>
              `
            : ''}
        </div>
        <div class="timelapse-body">
          <div class="timelapse-meta">
            <div class="timelapse-name">${item.Name}</div>
            <div class="timelapse-count">${this._itemSubtitle(item)}</div>
          </div>
          <div class="timelapse-action">
            <md-filled-tonal-button
              class="add-button"
              @click="${() => this._onAddPart(item)}"
            >
              <tq-icon slot="icon" name="add"></tq-icon>
              ${selectedCount > 0 ? 'Add Again' : 'Add'}
            </md-filled-tonal-button>
          </div>
        </div>
      </div>
    `;
  }

  render() {
    const parents = this.response?.Parents || [];
    const dirs = this.response?.Dirs || [];
    const timelapses = this.response?.Timelapses || [];
    const allVideos = this.response?.Videos || [];
    const sourceVideos = allVideos.filter((v) => !v.IsRenderedOutput);
    const renderedVideos = allVideos.filter((v) => v.IsRenderedOutput);
    const visibleVideos = this.showRenderedOutputs ? allVideos : sourceVideos;

    const isPreviewDir = (d) =>
      (d.TimelapseCount === 1 && !d.VideoCount && d.Timelapse) ||
      (!d.TimelapseCount && d.VideoCount === 1 && d.Video);
    const previewDirs = dirs.filter(isPreviewDir);
    const navDirs = dirs.filter((d) => !isPreviewDir(d));
    const hasSubfolderVideos = previewDirs.some((d) => Boolean(d.Video));

    const hasSelectedVideo = this.parts.some((p) => this._isVideoItem(p));
    const totalCount = this.timelapseSummary?.Count ?? this.parts.reduce((s, p) => s + (p.Count || 0), 0);
    const totalVideoDur =
      this.timelapseSummary?.DurationSec ??
      this.parts.reduce((s, p) => s + (Number(p.DurationSec) || 0), 0);
    const rootLabel = this._rootLabel();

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

          ${this.error
            ? html`
                <div class="error-banner" style="margin-bottom: 16px;">
                  <tq-icon name="error"></tq-icon>
                  <span>${this.error}</span>
                </div>
              `
            : ''}

          ${parents.length > 0
            ? html`
                <nav class="files parents breadcrumbs" aria-label="Current directory">
                  <div class="breadcrumb-trail">
                    ${parents.map((item, idx) => {
                      const isHome = item.Name === '[top]';
                      const isCurrent = idx === parents.length - 1;
                      return html`
                        ${idx > 0 ? html`<tq-icon class="crumb-sep" name="chevron_right"></tq-icon>` : ''}
                        <button
                          type="button"
                          class="crumb ${isCurrent ? 'current' : ''}"
                          aria-current="${isCurrent ? 'location' : 'false'}"
                          @click="${() => this._onSelectDir(item.Path)}"
                        >
                          <tq-icon name="${isHome ? 'home' : 'folder'}"></tq-icon>
                          <span>${isHome ? rootLabel : item.Name}</span>
                        </button>
                      `;
                    })}
                  </div>
                  ${window.tqDesktop?.pickFolder
                    ? html`
                        <button
                          type="button"
                          class="pick-folder-btn"
                          title="Choose a folder from your computer"
                          @click="${this._onPickFolder}"
                        >
                          <tq-icon name="folder_open"></tq-icon>
                          <span>Choose Folder…</span>
                        </button>
                      `
                    : ''}
                </nav>
              `
            : ''}

          ${this.loading && !this.response
            ? html`
                <div class="loading-row">
                  <md-circular-progress indeterminate></md-circular-progress>
                  <span>Loading directory…</span>
                </div>
              `
            : html`
                ${navDirs.length > 0
                  ? html`
                      <div class="section-block">
                        <div class="section-label">Folders</div>
                        <div class="files dirs">
                          ${navDirs.map((item) => {
                            const seqCount = item.TimelapseCount || 0;
                            const videoCount = item.VideoCount || 0;
                            const mediaCount = seqCount + videoCount;
                            const subCount = item.SubdirCount || 0;
                            const badgeText =
                              seqCount > 0 && videoCount > 0
                                ? `${mediaCount} items`
                                : seqCount > 1
                                  ? `${seqCount} sequences`
                                  : videoCount > 1
                                    ? `${videoCount} videos`
                                    : subCount > 0
                                      ? `${subCount} ${subCount === 1 ? 'folder' : 'folders'}`
                                      : '';
                            const titleParts = [];
                            if (seqCount > 0) {
                              titleParts.push(`${seqCount} ${seqCount === 1 ? 'image sequence' : 'image sequences'}`);
                            }
                            if (videoCount > 0) {
                              titleParts.push(`${videoCount} ${videoCount === 1 ? 'video' : 'videos'}`);
                            }
                            if (subCount > 0) {
                              titleParts.push(`${subCount} ${subCount === 1 ? 'subfolder' : 'subfolders'}`);
                            }
                            const dirTitle = titleParts.length
                              ? `${item.Name} (${titleParts.join(', ')})`
                              : item.Name;
                            return html`
                              <div>
                                <button
                                  type="button"
                                  class="dir-button"
                                  title="${dirTitle}"
                                  @click="${() => this._onSelectDir(item.Path)}"
                                >
                                  <tq-icon name="folder"></tq-icon>
                                  <span>${item.Name}</span>
                                  ${badgeText
                                    ? html`<span class="dir-badge ${mediaCount > 1 ? 'is-multi' : ''}">${badgeText}</span>`
                                    : ''}
                                </button>
                              </div>
                            `;
                          })}
                        </div>
                      </div>
                    `
                  : ''}

                ${timelapses.length > 0
                  ? html`
                      ${navDirs.length > 0 ? html`<md-divider></md-divider>` : ''}
                      <div class="section-block">
                        <div class="section-label">Image Sequences</div>
                        <div class="files timelapses">
                          ${timelapses.map((item) => this._renderTimelapseCard(item))}
                        </div>
                      </div>
                    `
                  : ''}

                ${visibleVideos.length > 0
                  ? html`
                      ${navDirs.length > 0 || timelapses.length > 0 ? html`<md-divider></md-divider>` : ''}
                      <div class="section-block">
                        <div class="section-label">Videos</div>
                        <div class="files timelapses video-list">
                          ${visibleVideos.map((item) => this._renderTimelapseCard(item))}
                        </div>
                      </div>
                    `
                  : ''}

                ${previewDirs.length > 0
                  ? html`
                      ${navDirs.length > 0 || timelapses.length > 0 || visibleVideos.length > 0 ? html`<md-divider></md-divider>` : ''}
                      <div class="section-block">
                        <div class="section-label">${hasSubfolderVideos ? 'Subfolder Media' : 'Subfolder Sequences'}</div>
                        <p class="section-hint">
                          ${hasSubfolderVideos
                            ? 'Folders with one image sequence or video. Preview and add directly, or click a folder header to open it.'
                            : 'Folders with one image sequence. Preview and add directly, or click a folder header to open it.'}
                        </p>
                        <div class="files timelapses subfolder-timelapses">
                          ${previewDirs.map((dir) => this._renderTimelapseCard(dir.Timelapse || dir.Video, { dir }))}
                        </div>
                      </div>
                    `
                  : ''}

                ${timelapses.length === 0 && visibleVideos.length === 0 && previewDirs.length === 0
                  ? html`
                      ${navDirs.length > 0 ? html`<md-divider></md-divider>` : ''}
                      <div class="section-block">
                        <div class="section-label">Media</div>
                        <div class="empty-state">
                          <tq-icon name="photo_library"></tq-icon>
                          <div class="empty-state-title">No timelapses in this directory</div>
                          <p class="supporting-text">
                            ${navDirs.length > 0
                              ? 'Open a folder above to locate an image sequence or video.'
                              : 'No folders, image sequences, or videos were found here.'}
                          </p>
                        </div>
                      </div>
                    `
                  : ''}

                ${renderedVideos.length > 0
                  ? html`
                      <div class="rendered-toggle-row">
                        <button
                          type="button"
                          class="rendered-toggle-btn"
                          @click="${() => { this.showRenderedOutputs = !this.showRenderedOutputs; }}"
                        >
                          <tq-icon name="${this.showRenderedOutputs ? 'visibility_off' : 'visibility'}"></tq-icon>
                          <span>
                            ${this.showRenderedOutputs
                              ? `Hide ${renderedVideos.length} rendered ${renderedVideos.length === 1 ? 'video' : 'videos'}`
                              : `Show ${renderedVideos.length} rendered ${renderedVideos.length === 1 ? 'video' : 'videos'}`}
                          </span>
                        </button>
                      </div>
                    `
                  : ''}
              `}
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
