import { LitElement, html, css } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/text-button.js';
import '@material/web/iconbutton/icon-button.js';
import { sharedStyles } from '../styles/shared-styles.js';
import './tq-icon.js';
import './tq-dir-browser.js';
import { normalizeApiDir, formatDisplayDir } from '../browser-utils.js';

export class TqFolderPicker extends LitElement {
  static properties = {
    open: { type: Boolean },
    initialPath: { type: String },
    sourcePath: { type: String },
    isCustom: { type: Boolean },
    _currentPath: { type: String },
    _currentResp: { type: Object },
  };

  constructor() {
    super();
    this.open = false;
    this.initialPath = '';
    this.sourcePath = '';
    this.isCustom = false;
    this._currentPath = '';
    this._currentResp = null;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.documentElement.style.overflow = '';
  }

  updated(changed) {
    if (changed.has('open')) {
      this._syncDialog(this.open);
    }
  }

  async _syncDialog(shouldOpen) {
    const dlg = this.renderRoot.querySelector('#folder-picker-dialog');
    if (!dlg) {
      return;
    }
    if (shouldOpen) {
      if (!dlg.open) {
        document.documentElement.style.overflow = 'hidden';
        dlg.showModal();
      }
      await this.updateComplete;
      const browser = this.renderRoot.querySelector('tq-dir-browser');
      if (browser) {
        const startPath = normalizeApiDir(this.initialPath || this.sourcePath || '');
        this._currentPath = startPath;
        await browser.loadDirectory(startPath, { fallbackToRoot: Boolean(startPath) });
      }
    } else if (dlg.open) {
      dlg.close();
      document.documentElement.style.overflow = '';
    }
  }

  _close() {
    document.documentElement.style.overflow = '';
    this.dispatchEvent(new CustomEvent('closed', { bubbles: true, composed: true }));
  }

  _onPathChanged(e) {
    this._currentPath = normalizeApiDir(e.detail?.path || '');
    this._currentResp = e.detail?.response || null;
  }

  _onJumpSource() {
    const browser = this.renderRoot.querySelector('tq-dir-browser');
    if (browser) {
      browser.loadDirectory(normalizeApiDir(this.sourcePath), { fallbackToRoot: true });
    }
  }

  _onUseSource() {
    document.documentElement.style.overflow = '';
    this.dispatchEvent(new CustomEvent('tq-select-source', { bubbles: true, composed: true }));
  }

  _onConfirm() {
    if (this._isVirtualRoot) {
      return;
    }
    document.documentElement.style.overflow = '';
    this.dispatchEvent(
      new CustomEvent('tq-select-folder', {
        detail: {
          path: this._currentPath,
          existingFiles: this._currentResp?.ExistingFiles || [],
          response: this._currentResp,
        },
        bubbles: true,
        composed: true,
      })
    );
  }

  get _isVirtualRoot() {
    return Boolean(this._currentResp?.MultiDrive) && !normalizeApiDir(this._currentPath);
  }

  static styles = [
    sharedStyles,
    css`
      dialog.folder-picker-dialog {
        margin: auto;
        padding: 0;
        border: none;
        border-radius: 28px;
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        width: min(760px, calc(100vw - 32px));
        height: min(640px, calc(100dvh - 48px));
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.24);
        overflow: hidden;
      }

      dialog.folder-picker-dialog[open] {
        display: flex;
        flex-direction: column;
      }

      dialog.folder-picker-dialog::backdrop {
        background-color: rgba(15, 23, 42, 0.42);
      }

      .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 16px 14px 24px;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        flex-shrink: 0;
      }

      .dialog-title-group {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      .dialog-title-group tq-icon {
        --tq-icon-size: 22px;
        color: var(--md-sys-color-primary);
      }

      .dialog-title {
        margin: 0;
        font-size: 20px;
        font-weight: 500;
        line-height: 26px;
        color: var(--md-sys-color-on-surface);
      }

      .dialog-body {
        flex: 1;
        overflow-y: auto;
        padding: 16px 24px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .quick-chips {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
      }

      .quick-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 12px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 120ms ease, border-color 120ms ease;
      }

      .quick-chip:hover {
        background-color: var(--md-sys-color-primary-container);
        border-color: var(--md-sys-color-primary);
        color: var(--md-sys-color-on-primary-container);
      }

      .quick-chip tq-icon {
        --tq-icon-size: 15px;
        color: var(--md-sys-color-primary);
      }

      .dialog-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px;
        padding: 14px 20px 14px 24px;
        border-top: 1px solid var(--md-sys-color-outline-variant);
        background-color: var(--md-sys-color-surface-container-low);
        flex-shrink: 0;
      }

      .dest-preview {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }

      .dest-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .dest-path {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        color: var(--md-sys-color-on-surface);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .footer-actions {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }

      @media (max-width: 600px) {
        dialog.folder-picker-dialog {
          width: calc(100vw - 24px);
          height: calc(100dvh - 32px);
          border-radius: 22px;
        }

        .dialog-header {
          padding: 14px 12px 12px 18px;
        }

        .dialog-title {
          font-size: 18px;
          line-height: 24px;
        }

        .dialog-body {
          padding: 14px 16px;
        }

        .dialog-footer {
          flex-direction: column;
          align-items: stretch;
          gap: 10px;
          padding: 12px 16px;
        }

        .footer-actions {
          justify-content: flex-end;
          width: 100%;
        }
      }
    `,
  ];

  render() {
    const normSource = normalizeApiDir(this.sourcePath);
    const normCurrent = normalizeApiDir(this._currentPath);
    const showJumpSource =
      normSource !== normCurrent && (!this._currentResp?.MultiDrive || Boolean(normSource));
    const displayDest = this._isVirtualRoot
      ? 'Open a drive above to select a folder'
      : formatDisplayDir(this._currentPath, {
          openPathPrefix: this._currentResp?.OpenPathPrefix || '',
          multiDrive: Boolean(this._currentResp?.MultiDrive),
        });

    return html`
      <dialog
        id="folder-picker-dialog"
        class="folder-picker-dialog"
        aria-labelledby="folder-picker-title"
        @close="${() => {
          document.documentElement.style.overflow = '';
          if (this.open) {
            this._close();
          }
        }}"
        @click="${(e) => {
          if (e.target === e.currentTarget) {
            this._close();
          }
        }}"
      >
        <div class="dialog-header">
          <div class="dialog-title-group">
            <tq-icon name="folder_open"></tq-icon>
            <h2 id="folder-picker-title" class="dialog-title">Choose Output Folder</h2>
          </div>
          <md-icon-button aria-label="Close dialog" @click="${this._close}">
            <tq-icon name="close"></tq-icon>
          </md-icon-button>
        </div>

        <div class="dialog-body">
          ${this.isCustom || showJumpSource
            ? html`
                <div class="quick-chips">
                  ${this.isCustom
                    ? html`
                        <button
                          type="button"
                          id="picker-use-source-btn"
                          class="quick-chip"
                          @click="${this._onUseSource}"
                        >
                          <tq-icon name="refresh"></tq-icon>
                          <span>Use Same Folder as Source</span>
                        </button>
                      `
                    : ''}
                  ${showJumpSource
                    ? html`
                        <button
                          type="button"
                          id="picker-jump-source-btn"
                          class="quick-chip"
                          @click="${this._onJumpSource}"
                        >
                          <tq-icon name="folder"></tq-icon>
                          <span>Go to Source Folder</span>
                        </button>
                      `
                    : ''}
                </div>
              `
            : ''}

          <tq-dir-browser
            mode="folders"
            allow-create-folder
            .autoLoad="${false}"
            @tq-path-changed="${this._onPathChanged}"
          ></tq-dir-browser>
        </div>

        <div class="dialog-footer">
          <div class="dest-preview">
            <span class="dest-label">Save Location</span>
            <span class="dest-path" title="${displayDest}">${displayDest}</span>
          </div>
          <div class="footer-actions">
            <md-text-button @click="${this._close}">Cancel</md-text-button>
            <md-filled-button
              id="picker-confirm-btn"
              ?disabled="${this._isVirtualRoot || !this._currentResp}"
              @click="${this._onConfirm}"
            >
              Select This Folder
            </md-filled-button>
          </div>
        </div>
      </dialog>
    `;
  }
}

customElements.define('tq-folder-picker', TqFolderPicker);
