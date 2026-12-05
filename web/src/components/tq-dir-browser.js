import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/text-button.js';
import '@material/web/divider/divider.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/progress/circular-progress.js';
import { sharedStyles } from '../styles/shared-styles.js';
import './tq-icon.js';
import { fetchDirectory, createDirectory, imageUrl } from '../api.js';
import { formatDateTime, formatShortDate } from '../format.js';
import {
  loadBrowserPrefs,
  saveBrowserPrefs,
  normalizeApiDir,
  rootDisplayLabel,
  isVideoItem,
  isPreviewDir,
  itemSubtitle,
  itemSizeDisplay,
  folderBadgeInfo,
  sortBrowserEntries,
  matchesFilter,
} from '../browser-utils.js';

export class TqDirBrowser extends LitElement {
  static properties = {
    path: { type: String },
    mode: { type: String }, // 'media' | 'folders'
    prefsScope: { type: String, attribute: 'prefs-scope' },
    selectedCounts: { type: Object },
    allowCreateFolder: { type: Boolean, attribute: 'allow-create-folder' },
    autoLoad: { type: Boolean },
    response: { type: Object },
    loading: { type: Boolean },
    error: { type: String },
    viewMode: { type: String },
    sortBy: { type: String },
    sortDir: { type: String },
    filterText: { type: String },
    showRenderedOutputs: { type: Boolean },
    creatingFolder: { type: Boolean },
    newFolderName: { type: String },
    newFolderBusy: { type: Boolean },
    newFolderError: { type: String },
  };

  constructor() {
    super();
    this.path = '';
    this.mode = 'media';
    this.prefsScope = '';
    this.selectedCounts = {};
    this.allowCreateFolder = false;
    this.autoLoad = true;
    this.response = null;
    this.loading = false;
    this.error = '';
    this.viewMode = 'grid';
    this.sortBy = 'name';
    this.sortDir = 'asc';
    this.filterText = '';
    this.showRenderedOutputs = false;
    this.creatingFolder = false;
    this.newFolderName = '';
    this.newFolderBusy = false;
    this.newFolderError = '';
    this._loadSeq = 0;
  }

  get _scope() {
    return this.prefsScope || (this.mode === 'folders' ? 'folders' : 'media');
  }

  get _isFoldersOnly() {
    return this.mode === 'folders';
  }

  get _isVirtualRoot() {
    return Boolean(this.response?.MultiDrive) && !normalizeApiDir(this.path);
  }

  connectedCallback() {
    super.connectedCallback();
    const prefs = loadBrowserPrefs(this._scope);
    this.viewMode = prefs.viewMode;
    this.sortBy = this._isFoldersOnly && !['name', 'modified'].includes(prefs.sortBy) ? 'name' : prefs.sortBy;
    this.sortDir = prefs.sortDir;

    if (this.autoLoad) {
      const initialPath = this.path || (this.mode === 'media' ? window.tqDesktop?.initialPath || '' : '');
      this.loadDirectory(initialPath, {
        fallbackToRoot: Boolean(!this.path && this.mode === 'media' && window.tqDesktop?.initialPath),
      });
    }
  }

  _persistPrefs() {
    saveBrowserPrefs(
      {
        viewMode: this.viewMode,
        sortBy: this.sortBy,
        sortDir: this.sortDir,
      },
      this._scope
    );
  }

  _setViewMode(mode) {
    if (this.viewMode === mode) {
      return;
    }
    this.viewMode = mode;
    this._persistPrefs();
  }

  _setSortBy(field) {
    if (!field || this.sortBy === field) {
      return;
    }
    this.sortBy = field;
    this.sortDir = ['modified', 'size', 'length'].includes(field) ? 'desc' : 'asc';
    this._persistPrefs();
  }

  _toggleSortDir() {
    this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    this._persistPrefs();
  }

  _onColumnHeaderClick(field) {
    if (this.sortBy === field) {
      this._toggleSortDir();
      return;
    }
    this._setSortBy(field);
  }

  _toast(detail) {
    this.dispatchEvent(
      new CustomEvent('toast', {
        detail,
        bubbles: true,
        composed: true,
      })
    );
  }

  async loadDirectory(path, { isQuickJump = false, fallbackToRoot = false, emit = true } = {}) {
    const seq = ++this._loadSeq;
    const prevPath = this.path;
    const targetPath = path || '';
    this.loading = true;
    this.error = '';
    try {
      const resp = await fetchDirectory(targetPath, { dirsOnly: this._isFoldersOnly });
      if (seq !== this._loadSeq) {
        return null;
      }
      this.path = targetPath;
      this.response = resp;
      this.filterText = '';
      this.showRenderedOutputs = false;
      this.creatingFolder = false;
      this.newFolderName = '';
      this.newFolderError = '';
      if (emit) {
        this.dispatchEvent(
          new CustomEvent('tq-path-changed', {
            detail: { path: targetPath, response: resp },
            bubbles: true,
            composed: true,
          })
        );
      }
      return resp;
    } catch (err) {
      if (seq !== this._loadSeq) {
        return null;
      }
      if (fallbackToRoot && targetPath) {
        return this.loadDirectory('', { emit });
      }
      if (isQuickJump) {
        this.path = prevPath;
        this._toast(`Recent folder "${targetPath}" is no longer available.`);
      } else {
        this.error = err.message || 'Failed to load directory';
      }
      return null;
    } finally {
      if (seq === this._loadSeq) {
        this.loading = false;
      }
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
        this._toast(result.error);
        return;
      }
      if (typeof result.path === 'string') {
        await this.loadDirectory(result.path);
      }
    } catch (err) {
      this._toast(`Could not choose folder: ${err.message || err}`);
    }
  }

  _openCreateFolder() {
    this.creatingFolder = true;
    this.newFolderName = '';
    this.newFolderError = '';
    this.updateComplete.then(() => {
      const input = this.renderRoot.querySelector('#new-folder-input');
      input?.focus();
    });
  }

  _cancelCreateFolder() {
    this.creatingFolder = false;
    this.newFolderName = '';
    this.newFolderError = '';
  }

  async _submitCreateFolder(e) {
    e?.preventDefault();
    if (this.newFolderBusy) {
      return;
    }
    const name = this.newFolderName.trim();
    if (!name) {
      this.newFolderError = 'Enter a folder name.';
      return;
    }
    this.newFolderBusy = true;
    this.newFolderError = '';
    try {
      const created = await createDirectory(this.path, name);
      this.creatingFolder = false;
      this.newFolderName = '';
      this._toast(`Created folder "${created.Name}".`);
      await this.loadDirectory(created.Path);
    } catch (err) {
      this.newFolderError = err.message || 'Could not create folder.';
    } finally {
      this.newFolderBusy = false;
    }
  }

  _selectedCountFor(itemPath) {
    return (this.selectedCounts && this.selectedCounts[itemPath]) || 0;
  }

  _onAddPart(item) {
    this.dispatchEvent(
      new CustomEvent('tq-add-part', {
        detail: { item },
        bubbles: true,
        composed: true,
      })
    );
  }

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        container-type: inline-size;
        container-name: browser;
      }

      .breadcrumbs {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px 12px;
        padding: 8px 12px;
        background-color: var(--md-sys-color-surface-container-low);
        border-radius: var(--tq-radius-md);
        margin-bottom: 12px;
      }

      .breadcrumb-trail {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px;
        min-width: 0;
        flex: 1;
      }

      .breadcrumb-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      .crumb-action-btn {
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

      .crumb-action-btn:hover {
        background-color: var(--md-sys-color-primary-container);
        border-color: var(--md-sys-color-primary);
      }

      .crumb-action-btn:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 1px;
      }

      .crumb-action-btn tq-icon {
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

      /* Inline New Folder bar */
      .new-folder-bar {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px 12px;
        margin-bottom: 12px;
        border: 1px solid color-mix(in srgb, var(--md-sys-color-primary) 35%, var(--md-sys-color-outline-variant));
        border-radius: var(--tq-radius-md);
        background-color: color-mix(in srgb, var(--md-sys-color-primary-container) 24%, var(--md-sys-color-surface-container-lowest));
      }

      .new-folder-form {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
      }

      .new-folder-input {
        flex: 1;
        min-width: 180px;
        height: 36px;
        padding: 0 12px;
        border: 1px solid var(--md-sys-color-outline);
        border-radius: var(--tq-radius-sm);
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 13px;
      }

      .new-folder-input:focus {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -1px;
        border-color: var(--md-sys-color-primary);
      }

      .new-folder-error {
        font-size: 12px;
        color: var(--md-sys-color-error);
      }

      /* Compact File Browser Toolbar */
      .browser-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px 12px;
        margin-bottom: 12px;
      }

      .dir-summary {
        font-size: 12px;
        line-height: 18px;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dir-summary-row {
        margin: -4px 0 12px 2px;
      }

      .dir-summary.inline-summary {
        flex: 1 1 140px;
        min-width: 0;
      }

      .filter-box {
        position: relative;
        display: inline-flex;
        align-items: center;
        flex: 1 1 170px;
        min-width: 140px;
        max-width: 240px;
      }

      .filter-box tq-icon.filter-icon {
        position: absolute;
        left: 11px;
        --tq-icon-size: 16px;
        color: var(--md-sys-color-on-surface-variant);
        pointer-events: none;
      }

      .filter-input {
        width: 100%;
        height: 36px;
        padding: 0 30px 0 34px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 13px;
        transition: border-color 120ms ease, background-color 120ms ease;
      }

      .filter-input:focus {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -1px;
        border-color: var(--md-sys-color-primary);
      }

      .filter-clear {
        position: absolute;
        right: 5px;
        width: 24px;
        height: 24px;
        padding: 0;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: var(--md-sys-color-on-surface-variant);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }

      .filter-clear:hover {
        background-color: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface);
      }

      .filter-clear tq-icon {
        --tq-icon-size: 14px;
      }

      .toolbar-right {
        display: inline-flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 8px;
        flex-shrink: 0;
        margin-left: auto;
      }

      .sort-group {
        display: inline-flex;
        align-items: stretch;
        height: 36px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-lowest);
        overflow: hidden;
      }

      .sort-select-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
      }

      .sort-select-wrap tq-icon.sort-leading {
        position: absolute;
        left: 11px;
        --tq-icon-size: 15px;
        color: var(--md-sys-color-on-surface-variant);
        pointer-events: none;
      }

      .sort-select-wrap tq-icon.sort-chevron {
        position: absolute;
        right: 6px;
        --tq-icon-size: 18px;
        color: var(--md-sys-color-on-surface-variant);
        pointer-events: none;
      }

      .sort-select {
        appearance: none;
        -webkit-appearance: none;
        height: 100%;
        border: none;
        background: transparent;
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        padding: 0 26px 0 32px;
        cursor: pointer;
      }

      .sort-select:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -2px;
      }

      .sort-dir-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        border: none;
        border-left: 1px solid var(--md-sys-color-outline-variant);
        background: transparent;
        color: var(--md-sys-color-on-surface-variant);
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease;
      }

      .sort-dir-btn:hover {
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface);
      }

      .sort-dir-btn tq-icon {
        --tq-icon-size: 16px;
      }

      .view-segment {
        display: inline-flex;
        align-items: stretch;
        height: 36px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        overflow: hidden;
        background-color: var(--md-sys-color-surface-container-lowest);
      }

      .view-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        border: none;
        background: transparent;
        color: var(--md-sys-color-on-surface-variant);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        padding: 0 11px;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease;
      }

      .view-btn + .view-btn {
        border-left: 1px solid var(--md-sys-color-outline-variant);
      }

      .view-btn:hover {
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface);
      }

      .view-btn.active {
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-weight: 600;
      }

      .view-btn:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -2px;
      }

      .view-btn tq-icon {
        --tq-icon-size: 16px;
      }

      /* Grid View (default, familiar layout) */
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

      md-divider {
        margin: 20px 0;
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

      /* Compact List View */
      .list-view {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-lowest);
        overflow: hidden;
      }

      .list-row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        transition: background-color 120ms ease;
      }

      .list-row:last-child {
        border-bottom: none;
      }

      .list-row:hover {
        background-color: var(--md-sys-color-surface-container-low);
      }

      .list-row.is-selected {
        background-color: color-mix(in srgb, var(--md-sys-color-primary-container) 32%, transparent);
      }

      .list-row-main {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        flex: 1;
      }

      .list-row-nav {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        flex: 1;
        padding: 2px 0;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }

      .list-row-nav:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 2px;
        border-radius: 6px;
      }

      .list-folder-icon {
        width: 56px;
        height: 40px;
        border-radius: 6px;
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-primary);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .list-folder-icon.compact {
        width: 34px;
        height: 34px;
      }

      .list-folder-icon tq-icon {
        --tq-icon-size: 20px;
      }

      .list-thumb {
        width: 56px;
        height: 40px;
        border-radius: 6px;
        overflow: hidden;
        background-color: #16181c;
        flex-shrink: 0;
        display: block;
      }

      .list-thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      .list-text {
        min-width: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .list-title-line {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }

      .list-name {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .list-sub {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .list-meta-right {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        flex-shrink: 0;
      }

      .list-date {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .inline-type-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 7px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface-variant);
        font-size: 11px;
        font-weight: 500;
        white-space: nowrap;
        flex-shrink: 0;
      }

      .inline-type-pill.is-video {
        background-color: color-mix(in srgb, var(--md-sys-color-primary-container) 70%, transparent);
        color: var(--md-sys-color-on-primary-container);
      }

      .inline-type-pill.is-added {
        background-color: var(--md-sys-color-primary);
        color: var(--md-sys-color-on-primary);
        font-weight: 600;
      }

      .compact-add-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 30px;
        padding: 0 11px 0 8px;
        border: 1px solid transparent;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background-color 120ms ease, border-color 120ms ease;
      }

      .compact-add-btn:hover {
        background-color: color-mix(in srgb, var(--md-sys-color-primary) 18%, var(--md-sys-color-secondary-container));
      }

      .compact-add-btn.is-selected {
        background-color: var(--md-sys-color-primary);
        color: var(--md-sys-color-on-primary);
      }

      .compact-add-btn:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 1px;
      }

      .compact-add-btn tq-icon {
        --tq-icon-size: 15px;
      }

      /* Details Table View */
      .details-table-wrap {
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-lowest);
        overflow: hidden;
      }

      .details-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
      }

      .details-table thead th {
        padding: 0;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        background-color: var(--md-sys-color-surface-container-low);
        text-align: left;
        font-size: 12px;
        font-weight: 600;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
      }

      .col-sort-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        width: 100%;
        padding: 9px 10px;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
        transition: color 120ms ease, background-color 120ms ease;
      }

      .col-sort-btn:hover {
        color: var(--md-sys-color-on-surface);
        background-color: var(--md-sys-color-surface-container);
      }

      .col-sort-btn.is-active {
        color: var(--md-sys-color-primary);
      }

      .col-sort-btn.align-right {
        justify-content: flex-end;
      }

      .col-sort-btn tq-icon {
        --tq-icon-size: 14px;
      }

      .details-table tbody tr {
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        transition: background-color 110ms ease;
      }

      .details-table tbody tr:last-child {
        border-bottom: none;
      }

      .details-table tbody tr:hover {
        background-color: var(--md-sys-color-surface-container-low);
      }

      .details-table tbody tr.is-selected {
        background-color: color-mix(in srgb, var(--md-sys-color-primary-container) 32%, transparent);
      }

      .details-table tbody tr.is-folder-row {
        cursor: pointer;
      }

      .details-table td {
        padding: 7px 10px;
        font-size: 13px;
        color: var(--md-sys-color-on-surface);
        vertical-align: middle;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .details-table td.col-muted {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        font-variant-numeric: tabular-nums;
      }

      .details-table td.col-size,
      .details-table td.col-modified {
        text-align: right;
      }

      .details-table td.col-action {
        text-align: right;
        overflow: visible;
      }

      .details-name-cell {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      .details-thumb {
        width: 38px;
        height: 28px;
        border-radius: 4px;
        overflow: hidden;
        background-color: #16181c;
        flex-shrink: 0;
        display: block;
      }

      .details-thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      .details-folder-icon {
        --tq-icon-size: 20px;
        color: var(--md-sys-color-primary);
        flex-shrink: 0;
      }

      .details-name-btn {
        border: none;
        background: transparent;
        padding: 0;
        margin: 0;
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-weight: 500;
        text-align: left;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: pointer;
        min-width: 0;
        flex: 1;
      }

      .details-name-btn:hover {
        color: var(--md-sys-color-primary);
        text-decoration: underline;
      }

      .details-name-text {
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }

      .details-name-stack {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }

      .details-mobile-sub {
        display: none;
        font-size: 11px;
        line-height: 15px;
        color: var(--md-sys-color-on-surface-variant);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      /* Column width budgets: keep Size & Modified unclipped at desktop/tablet */
      .col-name-th {
        width: auto;
      }
      .col-type-th {
        width: 92px;
      }
      .col-details-th {
        width: 24%;
      }
      .col-size-th {
        width: 84px;
      }
      .col-modified-th {
        width: 124px;
      }
      .col-action-th {
        width: 82px;
      }

      .details-table.folders-only .col-name-th {
        width: auto;
      }
      .details-table.folders-only .col-modified-th {
        width: 150px;
      }
      .details-table.folders-only .col-action-th {
        width: 36px;
      }

      .row-chevron {
        --tq-icon-size: 18px;
        color: var(--md-sys-color-on-surface-variant);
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

      .folders-empty-note {
        padding: 20px 16px;
        border: 1px dashed var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface-variant);
        font-size: 13px;
        line-height: 19px;
        text-align: center;
      }

      @container browser (max-width: 760px) {
        .col-type-th,
        .details-table td.col-type {
          display: none;
        }
        .col-details-th {
          width: 29%;
        }
      }

      @container browser (max-width: 540px) {
        .col-details-th,
        .details-table td.col-details,
        .col-size-th,
        .details-table td.col-size,
        .col-modified-th,
        .details-table td.col-modified,
        .list-date {
          display: none;
        }
        .details-mobile-sub {
          display: block;
        }
        .filter-box {
          flex: 1 1 100%;
          max-width: none;
          width: 100%;
        }
        .dir-summary.inline-summary {
          flex: 1 1 100%;
        }
        .toolbar-right {
          width: 100%;
          justify-content: space-between;
          margin-left: 0;
        }
        .view-btn {
          padding: 0 10px;
        }
        .view-btn-label {
          display: none;
        }
      }
    `,
  ];

  _buildEntries() {
    const dirs = this.response?.Dirs || [];
    const timelapses = this._isFoldersOnly ? [] : this.response?.Timelapses || [];
    const allVideos = this._isFoldersOnly ? [] : this.response?.Videos || [];
    const sourceVideos = allVideos.filter((v) => !v.IsRenderedOutput);
    const renderedVideos = allVideos.filter((v) => v.IsRenderedOutput);
    const visibleVideos = this.showRenderedOutputs ? allVideos : sourceVideos;

    const query = this.filterText.trim();

    const dirEntries = dirs
      .map((dir) => {
        const preview = !this._isFoldersOnly && isPreviewDir(dir);
        const media = preview ? dir.Timelapse || dir.Video : null;
        return {
          kind: 'folder',
          name: dir.Name,
          dir,
          media,
          isPreview: preview,
        };
      })
      .filter((e) => matchesFilter(query, e.name, e.media?.Name));

    const seqEntries = timelapses
      .map((item) => ({
        kind: 'sequence',
        name: item.Name,
        item,
      }))
      .filter((e) => matchesFilter(query, e.name));

    const videoEntries = visibleVideos
      .map((item) => ({
        kind: 'video',
        name: item.Name,
        item,
      }))
      .filter((e) => matchesFilter(query, e.name));

    const totalRaw = dirs.length + timelapses.length + visibleVideos.length;
    const totalFiltered = dirEntries.length + seqEntries.length + videoEntries.length;

    return {
      dirs,
      timelapses,
      visibleVideos,
      renderedVideos,
      dirEntries,
      seqEntries,
      videoEntries,
      totalRaw,
      totalFiltered,
      query,
    };
  }

  _summaryText(data) {
    if (data.query) {
      return `${data.totalFiltered} of ${data.totalRaw} ${data.totalRaw === 1 ? 'item' : 'items'}`;
    }
    const parts = [];
    if (data.dirs.length > 0) {
      parts.push(`${data.dirs.length} ${data.dirs.length === 1 ? 'folder' : 'folders'}`);
    }
    if (!this._isFoldersOnly) {
      if (data.timelapses.length > 0) {
        parts.push(`${data.timelapses.length} ${data.timelapses.length === 1 ? 'sequence' : 'sequences'}`);
      }
      if (data.visibleVideos.length > 0) {
        parts.push(`${data.visibleVideos.length} ${data.visibleVideos.length === 1 ? 'video' : 'videos'}`);
      }
    }
    return parts.length ? parts.join(' · ') : 'Empty folder';
  }

  _renderFolderChip(dir) {
    const info = folderBadgeInfo(dir);
    return html`
      <div>
        <button
          type="button"
          class="dir-button"
          title="${info.title}"
          @click="${() => this.loadDirectory(dir.Path)}"
        >
          <tq-icon name="folder"></tq-icon>
          <span>${dir.Name}</span>
          ${info.badgeText
            ? html`<span class="dir-badge ${info.isMulti ? 'is-multi' : ''}">${info.badgeText}</span>`
            : ''}
        </button>
      </div>
    `;
  }

  _renderTimelapseCard(item, { dir = null } = {}) {
    const selectedCount = this._selectedCountFor(item.Path);
    const subdirCount = dir?.SubdirCount || 0;
    const isVideo = isVideoItem(item);
    return html`
      <div class="timelapse ${dir ? 'is-folder-card' : ''} ${isVideo ? 'is-video-card' : ''} ${selectedCount > 0 ? 'is-selected' : ''}">
        ${dir
          ? html`
              <button
                type="button"
                class="folder-card-header"
                title="Open folder ${dir.Name}"
                @click="${() => this.loadDirectory(dir.Path)}"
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
            <div class="timelapse-count">${itemSubtitle(item)}</div>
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

  _renderGridView(data) {
    const sortedDirs = sortBrowserEntries(data.dirEntries, this.sortBy, this.sortDir, { foldersFirst: false });
    if (this._isFoldersOnly) {
      if (sortedDirs.length === 0) {
        return this._renderEmptyState(data);
      }
      return html`
        <div class="files dirs">
          ${sortedDirs.map((e) => this._renderFolderChip(e.dir))}
        </div>
      `;
    }

    const navDirs = sortedDirs.filter((e) => !e.isPreview);
    const previewDirs = sortedDirs.filter((e) => e.isPreview);
    const sortedSeqs = sortBrowserEntries(data.seqEntries, this.sortBy, this.sortDir, { foldersFirst: false });
    const sortedVideos = sortBrowserEntries(data.videoEntries, this.sortBy, this.sortDir, { foldersFirst: false });
    const hasSubfolderVideos = previewDirs.some((e) => Boolean(e.dir.Video));

    return html`
      ${navDirs.length > 0
        ? html`
            <div class="section-block">
              <div class="section-label">Folders</div>
              <div class="files dirs">
                ${navDirs.map((e) => this._renderFolderChip(e.dir))}
              </div>
            </div>
          `
        : ''}

      ${sortedSeqs.length > 0
        ? html`
            ${navDirs.length > 0 ? html`<md-divider></md-divider>` : ''}
            <div class="section-block">
              <div class="section-label">Image Sequences</div>
              <div class="files timelapses">
                ${sortedSeqs.map((e) => this._renderTimelapseCard(e.item))}
              </div>
            </div>
          `
        : ''}

      ${sortedVideos.length > 0
        ? html`
            ${navDirs.length > 0 || sortedSeqs.length > 0 ? html`<md-divider></md-divider>` : ''}
            <div class="section-block">
              <div class="section-label">Videos</div>
              <div class="files timelapses video-list">
                ${sortedVideos.map((e) => this._renderTimelapseCard(e.item))}
              </div>
            </div>
          `
        : ''}

      ${previewDirs.length > 0
        ? html`
            ${navDirs.length > 0 || sortedSeqs.length > 0 || sortedVideos.length > 0 ? html`<md-divider></md-divider>` : ''}
            <div class="section-block">
              <div class="section-label">${hasSubfolderVideos ? 'Subfolder Media' : 'Subfolder Sequences'}</div>
              <p class="section-hint">
                ${hasSubfolderVideos
                  ? 'Folders with one image sequence or video. Preview and add directly, or click a folder header to open it.'
                  : 'Folders with one image sequence. Preview and add directly, or click a folder header to open it.'}
              </p>
              <div class="files timelapses subfolder-timelapses">
                ${previewDirs.map((e) => this._renderTimelapseCard(e.media, { dir: e.dir }))}
              </div>
            </div>
          `
        : ''}

      ${sortedSeqs.length === 0 && sortedVideos.length === 0 && previewDirs.length === 0
        ? html`
            ${navDirs.length > 0 ? html`<md-divider></md-divider>` : ''}
            ${this._renderEmptyState(data)}
          `
        : ''}
    `;
  }

  _renderListView(data) {
    const unified = sortBrowserEntries(
      [...data.dirEntries, ...data.seqEntries, ...data.videoEntries],
      this.sortBy,
      this.sortDir,
      { foldersFirst: true }
    );
    if (unified.length === 0) {
      return this._renderEmptyState(data);
    }

    return html`
      <div class="list-view" role="list">
        ${unified.map((entry) => {
          if (entry.kind === 'folder') {
            const dir = entry.dir;
            const media = entry.media;
            const info = folderBadgeInfo(dir);
            const selectedCount = media ? this._selectedCountFor(media.Path) : 0;
            const modIso = dir.ModTime || media?.ModTime;
            const modShort = formatShortDate(modIso);
            const modFull = formatDateTime(modIso);
            return html`
              <div class="list-row ${selectedCount > 0 ? 'is-selected' : ''}" role="listitem">
                <button
                  type="button"
                  class="list-row-nav"
                  title="${info.title}"
                  @click="${() => this.loadDirectory(dir.Path)}"
                >
                  ${media
                    ? html`
                        <span class="list-thumb">
                          <img src="${imageUrl(media.Path, { thumb: true })}" alt="${dir.Name}" loading="lazy">
                        </span>
                      `
                    : html`
                        <span class="list-folder-icon ${this._isFoldersOnly ? 'compact' : ''}">
                          <tq-icon name="folder"></tq-icon>
                        </span>
                      `}
                  <div class="list-text">
                    <div class="list-title-line">
                      <span class="list-name">${dir.Name}</span>
                      ${media
                        ? html`<span class="inline-type-pill ${isVideoItem(media) ? 'is-video' : ''}">Folder · ${isVideoItem(media) ? '1 video' : '1 sequence'}</span>`
                        : info.badgeText
                          ? html`<span class="inline-type-pill">${info.badgeText}</span>`
                          : ''}
                      ${selectedCount > 0
                        ? html`<span class="inline-type-pill is-added">${selectedCount > 1 ? `Added ×${selectedCount}` : 'Added'}</span>`
                        : ''}
                    </div>
                    ${media
                      ? html`<div class="list-sub">${media.Name} · ${itemSubtitle(media)}</div>`
                      : info.summaryText
                        ? html`<div class="list-sub">${info.summaryText}</div>`
                        : ''}
                  </div>
                </button>
                <div class="list-meta-right">
                  ${modShort ? html`<span class="list-date" title="${modFull}">${modShort}</span>` : ''}
                  ${media
                    ? html`
                        <button
                          type="button"
                          class="compact-add-btn add-button ${selectedCount > 0 ? 'is-selected' : ''}"
                          @click="${() => this._onAddPart(media)}"
                        >
                          <tq-icon name="${selectedCount > 0 ? 'check' : 'add'}"></tq-icon>
                          ${selectedCount > 0 ? 'Add Again' : 'Add'}
                        </button>
                      `
                    : html`<tq-icon class="row-chevron" name="chevron_right"></tq-icon>`}
                </div>
              </div>
            `;
          }

          const item = entry.item;
          const isVideo = isVideoItem(item);
          const selectedCount = this._selectedCountFor(item.Path);
          const modShort = formatShortDate(item.ModTime);
          const modFull = formatDateTime(item.ModTime);
          const sizeStr = itemSizeDisplay(item);
          return html`
            <div class="list-row ${selectedCount > 0 ? 'is-selected' : ''}" role="listitem">
              <div class="list-row-main">
                <a
                  class="list-thumb"
                  href="${imageUrl(item.Path)}"
                  target="_blank"
                  title="Open full-resolution preview"
                >
                  <img src="${imageUrl(item.Path, { thumb: true })}" alt="${item.Name}" loading="lazy">
                </a>
                <div class="list-text">
                  <div class="list-title-line">
                    <span class="list-name">${item.Name}</span>
                    ${isVideo
                      ? html`<span class="inline-type-pill is-video">${item.IsRenderedOutput ? 'Rendered' : 'Video'}</span>`
                      : html`<span class="inline-type-pill">Sequence</span>`}
                    ${selectedCount > 0
                      ? html`<span class="inline-type-pill is-added">${selectedCount > 1 ? `Added ×${selectedCount}` : 'Added'}</span>`
                      : ''}
                  </div>
                  <div class="list-sub">
                    ${itemSubtitle(item)}${sizeStr ? ` · ${sizeStr}` : ''}
                  </div>
                </div>
              </div>
              <div class="list-meta-right">
                ${modShort ? html`<span class="list-date" title="${modFull}">${modShort}</span>` : ''}
                <button
                  type="button"
                  class="compact-add-btn add-button ${selectedCount > 0 ? 'is-selected' : ''}"
                  @click="${() => this._onAddPart(item)}"
                >
                  <tq-icon name="${selectedCount > 0 ? 'check' : 'add'}"></tq-icon>
                  ${selectedCount > 0 ? 'Add Again' : 'Add'}
                </button>
              </div>
            </div>
          `;
        })}
      </div>
    `;
  }

  _renderSortHeader(field, label, alignRight = false) {
    const active = this.sortBy === field;
    return html`
      <button
        type="button"
        class="col-sort-btn ${active ? 'is-active' : ''} ${alignRight ? 'align-right' : ''}"
        aria-sort="${active ? (this.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}"
        @click="${() => this._onColumnHeaderClick(field)}"
      >
        <span>${label}</span>
        ${active
          ? html`<tq-icon name="${this.sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward'}"></tq-icon>`
          : ''}
      </button>
    `;
  }

  _renderDetailsView(data) {
    const unified = sortBrowserEntries(
      [...data.dirEntries, ...data.seqEntries, ...data.videoEntries],
      this.sortBy,
      this.sortDir,
      { foldersFirst: true }
    );
    if (unified.length === 0) {
      return this._renderEmptyState(data);
    }

    if (this._isFoldersOnly) {
      return html`
        <div class="details-table-wrap">
          <table class="details-table folders-only">
            <thead>
              <tr>
                <th class="col-name-th">${this._renderSortHeader('name', 'Name')}</th>
                <th class="col-modified-th">${this._renderSortHeader('modified', 'Modified', true)}</th>
                <th class="col-action-th" aria-label="Open"></th>
              </tr>
            </thead>
            <tbody>
              ${unified.map((entry) => {
                const dir = entry.dir;
                const modShort = formatShortDate(dir.ModTime);
                const modFull = formatDateTime(dir.ModTime);
                return html`
                  <tr class="is-folder-row" @click="${() => this.loadDirectory(dir.Path)}">
                    <td>
                      <div class="details-name-cell">
                        <tq-icon class="details-folder-icon" name="folder"></tq-icon>
                        <button
                          type="button"
                          class="details-name-btn"
                          @click="${(e) => {
                            e.stopPropagation();
                            this.loadDirectory(dir.Path);
                          }}"
                        >
                          ${dir.Name}
                        </button>
                      </div>
                    </td>
                    <td class="col-muted col-modified" title="${modFull}">${modShort || '-'}</td>
                    <td class="col-action">
                      <tq-icon class="row-chevron" name="chevron_right"></tq-icon>
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        </div>
      `;
    }

    return html`
      <div class="details-table-wrap">
        <table class="details-table">
          <thead>
            <tr>
              <th class="col-name-th">${this._renderSortHeader('name', 'Name')}</th>
              <th class="col-type-th">${this._renderSortHeader('type', 'Type')}</th>
              <th class="col-details-th">${this._renderSortHeader('length', 'Details')}</th>
              <th class="col-size-th">${this._renderSortHeader('size', 'Size', true)}</th>
              <th class="col-modified-th">${this._renderSortHeader('modified', 'Modified', true)}</th>
              <th class="col-action-th" aria-label="Actions"></th>
            </tr>
          </thead>
          <tbody>
            ${unified.map((entry) => {
              if (entry.kind === 'folder') {
                const dir = entry.dir;
                const media = entry.media;
                const info = folderBadgeInfo(dir);
                const selectedCount = media ? this._selectedCountFor(media.Path) : 0;
                const modIso = dir.ModTime || media?.ModTime;
                const modShort = formatShortDate(modIso);
                const modFull = formatDateTime(modIso);
                const sizeStr = media ? itemSizeDisplay(media) : '';
                const detailsFull = media ? itemSubtitle(media) : info.summaryText || '-';
                const detailsCompact = detailsFull.replace(/ at 60 fps$/, '');
                const typeText = media ? (isVideoItem(media) ? 'Folder (Video)' : 'Folder (Seq)') : 'Folder';
                return html`
                  <tr
                    class="is-folder-row ${selectedCount > 0 ? 'is-selected' : ''}"
                    @click="${() => this.loadDirectory(dir.Path)}"
                  >
                    <td>
                      <div class="details-name-cell">
                        <tq-icon class="details-folder-icon" name="folder"></tq-icon>
                        <div class="details-name-stack">
                          <button
                            type="button"
                            class="details-name-btn"
                            title="${info.title}"
                            @click="${(e) => {
                              e.stopPropagation();
                              this.loadDirectory(dir.Path);
                            }}"
                          >
                            ${dir.Name}
                          </button>
                          ${detailsCompact !== '-'
                            ? html`<span class="details-mobile-sub">${detailsCompact}</span>`
                            : ''}
                        </div>
                      </div>
                    </td>
                    <td class="col-muted col-type">${typeText}</td>
                    <td class="col-muted col-details" title="${detailsFull}">${detailsCompact}</td>
                    <td class="col-muted col-size">${sizeStr || '-'}</td>
                    <td class="col-muted col-modified" title="${modFull}">${modShort || '-'}</td>
                    <td class="col-action" @click="${(e) => e.stopPropagation()}">
                      ${media
                        ? html`
                            <button
                              type="button"
                              class="compact-add-btn add-button ${selectedCount > 0 ? 'is-selected' : ''}"
                              @click="${() => this._onAddPart(media)}"
                            >
                              <tq-icon name="${selectedCount > 0 ? 'check' : 'add'}"></tq-icon>
                              ${selectedCount > 1 ? `×${selectedCount}` : 'Add'}
                            </button>
                          `
                        : html`<tq-icon class="row-chevron" name="chevron_right"></tq-icon>`}
                    </td>
                  </tr>
                `;
              }

              const item = entry.item;
              const isVideo = isVideoItem(item);
              const selectedCount = this._selectedCountFor(item.Path);
              const detailsFull = itemSubtitle(item);
              const detailsCompact = detailsFull.replace(/ at 60 fps$/, '');
              const sizeStr = itemSizeDisplay(item);
              const modShort = formatShortDate(item.ModTime);
              const modFull = formatDateTime(item.ModTime);
              const typeText = isVideo ? (item.IsRenderedOutput ? 'Rendered' : 'Video') : 'Sequence';
              return html`
                <tr class="${selectedCount > 0 ? 'is-selected' : ''}">
                  <td>
                    <div class="details-name-cell">
                      <a
                        class="details-thumb"
                        href="${imageUrl(item.Path)}"
                        target="_blank"
                        title="Open full-resolution preview"
                      >
                        <img src="${imageUrl(item.Path, { thumb: true })}" alt="${item.Name}" loading="lazy">
                      </a>
                      <div class="details-name-stack">
                        <span class="details-name-text" title="${item.Name}">${item.Name}</span>
                        <span class="details-mobile-sub">${detailsCompact}${sizeStr ? ` · ${sizeStr}` : ''}</span>
                      </div>
                    </div>
                  </td>
                  <td class="col-muted col-type">${typeText}</td>
                  <td class="col-muted col-details" title="${detailsFull}">${detailsCompact}</td>
                  <td class="col-muted col-size">${sizeStr || '-'}</td>
                  <td class="col-muted col-modified" title="${modFull}">${modShort || '-'}</td>
                  <td class="col-action">
                    <button
                      type="button"
                      class="compact-add-btn add-button ${selectedCount > 0 ? 'is-selected' : ''}"
                      @click="${() => this._onAddPart(item)}"
                    >
                      <tq-icon name="${selectedCount > 0 ? 'check' : 'add'}"></tq-icon>
                      ${selectedCount > 1 ? `×${selectedCount}` : 'Add'}
                    </button>
                  </td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    `;
  }

  _renderEmptyState(data) {
    if (data.query) {
      return html`
        <div class="empty-state">
          <tq-icon name="search"></tq-icon>
          <div class="empty-state-title">No matching items</div>
          <p class="supporting-text">Nothing in this folder matches "${data.query}".</p>
          <md-text-button @click="${() => { this.filterText = ''; }}">Clear Filter</md-text-button>
        </div>
      `;
    }
    if (this._isFoldersOnly) {
      return html`
        <div class="folders-empty-note">
          No subfolders here. Click <strong>Select This Folder</strong> below to save here, or create a new folder above.
        </div>
      `;
    }
    return html`
      <div class="section-block">
        <div class="section-label">Media</div>
        <div class="empty-state">
          <tq-icon name="photo_library"></tq-icon>
          <div class="empty-state-title">No timelapses in this directory</div>
          <p class="supporting-text">
            ${data.dirs.length > 0
              ? 'Open a folder above to locate an image sequence or video.'
              : 'No folders, image sequences, or videos were found here.'}
          </p>
        </div>
      </div>
    `;
  }

  render() {
    const parents = this.response?.Parents || [];
    const rootLabel = rootDisplayLabel(this.response);
    const data = this._buildEntries();
    const showFilter = data.totalRaw > 0 || Boolean(this.filterText);
    const sortOptions = this._isFoldersOnly
      ? [
          { value: 'name', label: 'Name' },
          { value: 'modified', label: 'Modified' },
        ]
      : [
          { value: 'name', label: 'Name' },
          { value: 'modified', label: 'Modified' },
          { value: 'length', label: 'Length' },
          { value: 'size', label: 'Size' },
          { value: 'type', label: 'Type' },
        ];

    return html`
      ${this.error
        ? html`
            <div class="error-banner" style="margin-bottom: 12px;">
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
                      @click="${() => this.loadDirectory(item.Path)}"
                    >
                      <tq-icon name="${isHome ? 'home' : 'folder'}"></tq-icon>
                      <span>${isHome ? rootLabel : item.Name}</span>
                    </button>
                  `;
                })}
              </div>
              <div class="breadcrumb-actions">
                ${this.allowCreateFolder && !this._isVirtualRoot
                  ? html`
                      <button
                        type="button"
                        id="new-folder-toggle-btn"
                        class="crumb-action-btn"
                        title="Create a new subfolder here"
                        @click="${this._openCreateFolder}"
                      >
                        <tq-icon name="create_new_folder"></tq-icon>
                        <span>New Folder</span>
                      </button>
                    `
                  : ''}
                ${window.tqDesktop?.pickFolder
                  ? html`
                      <button
                        type="button"
                        class="crumb-action-btn pick-folder-btn"
                        title="Choose a folder from your computer"
                        @click="${this._onPickFolder}"
                      >
                        <tq-icon name="folder_open"></tq-icon>
                        <span>Choose Folder…</span>
                      </button>
                    `
                  : ''}
              </div>
            </nav>
          `
        : ''}

      ${this.creatingFolder
        ? html`
            <div class="new-folder-bar">
              <form class="new-folder-form" @submit="${this._submitCreateFolder}">
                <input
                  id="new-folder-input"
                  class="new-folder-input"
                  type="text"
                  placeholder="New folder name"
                  aria-label="New folder name"
                  .value="${this.newFolderName}"
                  ?disabled="${this.newFolderBusy}"
                  @input="${(e) => {
                    this.newFolderName = e.target.value;
                    this.newFolderError = '';
                  }}"
                  @keydown="${(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      this._cancelCreateFolder();
                    }
                  }}"
                >
                <md-filled-button
                  id="create-folder-submit-btn"
                  type="submit"
                  ?disabled="${this.newFolderBusy || !this.newFolderName.trim()}"
                >
                  ${this.newFolderBusy ? 'Creating…' : 'Create'}
                </md-filled-button>
                <md-text-button
                  type="button"
                  ?disabled="${this.newFolderBusy}"
                  @click="${this._cancelCreateFolder}"
                >
                  Cancel
                </md-text-button>
              </form>
              ${this.newFolderError
                ? html`<div class="new-folder-error" role="alert">${this.newFolderError}</div>`
                : ''}
            </div>
          `
        : ''}

      ${this.response
        ? html`
            <div class="browser-toolbar" aria-label="Browser layout and sorting options">
              ${showFilter
                ? html`
                    <div class="filter-box">
                      <tq-icon class="filter-icon" name="search"></tq-icon>
                      <input
                        id="dir-filter-input"
                        class="filter-input"
                        type="text"
                        placeholder="Filter…"
                        aria-label="Filter items in this folder"
                        .value="${this.filterText}"
                        @input="${(e) => { this.filterText = e.target.value; }}"
                      >
                      ${this.filterText
                        ? html`
                            <button
                              type="button"
                              class="filter-clear"
                              aria-label="Clear filter"
                              @click="${() => { this.filterText = ''; }}"
                            >
                              <tq-icon name="close"></tq-icon>
                            </button>
                          `
                        : ''}
                    </div>
                  `
                : html`<span class="dir-summary inline-summary">${this._summaryText(data)}</span>`}

              <div class="toolbar-right">
                <div class="sort-group">
                  <span class="sort-select-wrap">
                    <tq-icon class="sort-leading" name="sort"></tq-icon>
                    <select
                      id="dir-sort-select"
                      class="sort-select"
                      aria-label="Sort by"
                      .value="${this.sortBy}"
                      @change="${(e) => this._setSortBy(e.target.value)}"
                    >
                      ${sortOptions.map(
                        (opt) => html`
                          <option value="${opt.value}" ?selected="${this.sortBy === opt.value}">
                            ${opt.label}
                          </option>
                        `
                      )}
                    </select>
                    <tq-icon class="sort-chevron" name="expand_more"></tq-icon>
                  </span>
                  <button
                    type="button"
                    id="dir-sort-dir-btn"
                    class="sort-dir-btn"
                    title="${this.sortDir === 'asc' ? 'Sorted ascending (click to reverse)' : 'Sorted descending (click to reverse)'}"
                    aria-label="${this.sortDir === 'asc' ? 'Sort ascending' : 'Sort descending'}"
                    @click="${this._toggleSortDir}"
                  >
                    <tq-icon name="${this.sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward'}"></tq-icon>
                  </button>
                </div>

                <div class="view-segment" role="group" aria-label="View layout">
                  <button
                    type="button"
                    class="view-btn ${this.viewMode === 'grid' ? 'active' : ''}"
                    data-view="grid"
                    aria-pressed="${this.viewMode === 'grid' ? 'true' : 'false'}"
                    title="Grid view"
                    @click="${() => this._setViewMode('grid')}"
                  >
                    <tq-icon name="grid_view"></tq-icon>
                    <span class="view-btn-label">Grid</span>
                  </button>
                  <button
                    type="button"
                    class="view-btn ${this.viewMode === 'list' ? 'active' : ''}"
                    data-view="list"
                    aria-pressed="${this.viewMode === 'list' ? 'true' : 'false'}"
                    title="Compact list view"
                    @click="${() => this._setViewMode('list')}"
                  >
                    <tq-icon name="view_list"></tq-icon>
                    <span class="view-btn-label">List</span>
                  </button>
                  <button
                    type="button"
                    class="view-btn ${this.viewMode === 'details' ? 'active' : ''}"
                    data-view="details"
                    aria-pressed="${this.viewMode === 'details' ? 'true' : 'false'}"
                    title="Details table view"
                    @click="${() => this._setViewMode('details')}"
                  >
                    <tq-icon name="table_rows"></tq-icon>
                    <span class="view-btn-label">Details</span>
                  </button>
                </div>
              </div>
            </div>
            ${showFilter
              ? html`<div class="dir-summary dir-summary-row">${this._summaryText(data)}</div>`
              : ''}
          `
        : ''}

      ${this.loading && !this.response
        ? html`
            <div class="loading-row">
              <md-circular-progress indeterminate></md-circular-progress>
              <span>Loading directory…</span>
            </div>
          `
        : this.response
          ? html`
              ${this.viewMode === 'details'
                ? this._renderDetailsView(data)
                : this.viewMode === 'list'
                  ? this._renderListView(data)
                  : this._renderGridView(data)}

              ${!this._isFoldersOnly && data.renderedVideos.length > 0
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
                            ? `Hide ${data.renderedVideos.length} rendered ${data.renderedVideos.length === 1 ? 'video' : 'videos'}`
                            : `Show ${data.renderedVideos.length} rendered ${data.renderedVideos.length === 1 ? 'video' : 'videos'}`}
                        </span>
                      </button>
                    </div>
                  `
                : ''}
            `
          : ''}
    `;
  }
}

customElements.define('tq-dir-browser', TqDirBrowser);
