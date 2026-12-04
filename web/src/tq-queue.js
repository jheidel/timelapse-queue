import { LitElement, html, css } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/divider/divider.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/menu/menu.js';
import '@material/web/menu/menu-item.js';
import '@material/web/progress/linear-progress.js';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import './components/tq-status-badge.js';
import {
  fetchQueue,
  postQueueOp,
  deleteJobFiles,
  removeFinishedJobs,
  openerScriptUrl,
  imageUrl,
  logUrl,
} from './api.js';
import { formatProfileName, formatRelativeTime, formatDateTime, formatInterval } from './format.js';
import { saveSetupPreset } from './recent.js';
import { navigate } from './router.js';

const SORT_STORAGE_KEY = 'tq-queue-sort-order';
const OPENER_READY_KEY = 'tq-opener-ready';

function detectClientOS() {
  const hint = `${navigator.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent || ''}`;
  if (/Win/i.test(hint)) {
    return 'windows';
  }
  if (/Mac|Macintosh/i.test(hint)) {
    return 'mac';
  }
  return 'linux';
}

export class Queue extends LitElement {
  static properties = {
    jobs: { type: Array },
    openPathPrefix: { type: String },
    loading: { type: Boolean },
    busyOp: { type: Boolean },
    sortOrder: { type: String },
    deleteTarget: { type: Object },
    deleting: { type: Boolean },
    openSetupTarget: { type: Object },
    setupOS: { type: String },
    setupDownloaded: { type: Boolean },
    _nowMs: { type: Number },
  };

  constructor() {
    super();
    this.jobs = [];
    this.openPathPrefix = '';
    this.loading = true;
    this.busyOp = false;
    this.sortOrder = this._loadSortOrder();
    this.deleteTarget = null;
    this.deleting = false;
    this.openSetupTarget = null;
    this.setupOS = detectClientOS();
    this.setupDownloaded = false;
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

  _isOpenerReady() {
    try {
      return window.localStorage.getItem(OPENER_READY_KEY) === '1';
    } catch {
      return false;
    }
  }

  _markOpenerReady() {
    try {
      window.localStorage.setItem(OPENER_READY_KEY, '1');
    } catch {
      // Ignore storage failures in restricted browser modes.
    }
  }

  _clearOpenerReady() {
    try {
      window.localStorage.removeItem(OPENER_READY_KEY);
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
    this._unlockScroll();
  }

  updated(changed) {
    if (changed.has('deleteTarget')) {
      this._syncDialog('#delete-dialog', Boolean(this.deleteTarget));
    }
    if (changed.has('openSetupTarget')) {
      this._syncDialog('#open-setup-dialog', Boolean(this.openSetupTarget));
    }
  }

  _lockScroll() {
    document.documentElement.style.overflow = 'hidden';
  }

  _unlockScroll() {
    if (!this.deleteTarget && !this.openSetupTarget) {
      document.documentElement.style.overflow = '';
    }
  }

  _syncDialog(selector, shouldOpen) {
    const dlg = this.renderRoot.querySelector(selector);
    if (!dlg) {
      return;
    }
    if (shouldOpen) {
      if (!dlg.open) {
        this._lockScroll();
        dlg.showModal();
      }
    } else if (dlg.open) {
      dlg.close();
      this._unlockScroll();
    }
  }

  async _refresh() {
    try {
      const data = await fetchQueue();
      this.jobs = data?.Queue || [];
      this.openPathPrefix = data?.OpenPathPrefix || '';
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

  _toggleRowMenu(id) {
    const menu = this.renderRoot.querySelector(`#menu-${id}`);
    if (menu) {
      menu.open = !menu.open;
    }
  }

  _reuseJobSettings(item) {
    const cfg = item?.Config;
    if (!cfg?.Path) {
      return;
    }
    const presetKey = `job-${item.ID}`;
    saveSetupPreset(presetKey, cfg);
    navigate('setup', { path: cfg.Path, preset: presetKey });
  }

  _launchProtocol(target) {
    const systemPath = target?.OutputSystemPath || target?.path || '';
    if (!systemPath) {
      return;
    }
    const label = target?.name || (target?.Config?.OutputName ? `${target.Config.OutputName}.mp4` : 'video');
    const uri = `tqopen://open?path=${encodeURIComponent(systemPath)}`;
    window.location.assign(uri);

    this._toast({
      message: `Opening ${label}...`,
      actionLabel: 'Didn’t open? Run setup',
      durationMs: 10000,
      pauseWhenUnfocused: true,
      dismissible: true,
      onAction: () => {
        this._clearOpenerReady();
        this._openSetupDialog({ path: systemPath, name: label });
      },
    });
  }

  async _onOpenClick(item) {
    if (!item?.OutputSystemPath) {
      return;
    }
    if (window.tqDesktop?.openPath) {
      const label = item?.Config?.OutputName ? `${item.Config.OutputName}.mp4` : 'video';
      try {
        const err = await window.tqDesktop.openPath(item.OutputSystemPath);
        if (err) {
          this._toast(`Could not open ${label}: ${err}`);
        } else {
          this._toast(`Opening ${label}...`);
        }
      } catch (e) {
        this._toast(`Could not open ${label}: ${e.message || e}`);
      }
      return;
    }
    if (this._isOpenerReady()) {
      this._launchProtocol(item);
      return;
    }
    this._openSetupDialog(item);
  }

  async _onShowInFolder(item) {
    if (!item?.OutputSystemPath || !window.tqDesktop?.showItemInFolder) {
      return;
    }
    try {
      const err = await window.tqDesktop.showItemInFolder(item.OutputSystemPath);
      if (err) {
        this._toast(`Could not reveal file: ${err}`);
      }
    } catch (e) {
      this._toast(`Could not reveal file: ${e.message || e}`);
    }
  }

  _openSetupDialog(item) {
    this.setupOS = detectClientOS();
    this.setupDownloaded = false;
    this.openSetupTarget = {
      path: item?.OutputSystemPath || item?.path || '',
      name: item?.name || (item?.Config?.OutputName ? `${item.Config.OutputName}.mp4` : ''),
    };
  }

  _closeSetupDialog() {
    this.openSetupTarget = null;
    this.setupDownloaded = false;
    this._unlockScroll();
  }

  _onSetupConfirmOpen() {
    const target = this.openSetupTarget ? { ...this.openSetupTarget } : null;
    this._markOpenerReady();
    this._closeSetupDialog();
    if (target?.path) {
      // Launch synchronously inside the click handler so browsers preserve user activation.
      this._launchProtocol(target);
    } else {
      this._toast('Open helper marked as ready.');
    }
  }

  _openDeleteDialog(item) {
    this.deleteTarget = item;
  }

  _closeDeleteDialog() {
    if (this.deleting) {
      return;
    }
    this.deleteTarget = null;
    this._unlockScroll();
  }

  async _confirmDeleteFiles() {
    if (!this.deleteTarget || this.deleting) {
      return;
    }
    const target = this.deleteTarget;
    this.deleting = true;
    try {
      await deleteJobFiles(target.ID);
      this.deleteTarget = null;
      this._unlockScroll();
      this._toast(`Deleted ${target.Config?.OutputName || 'output'}.mp4 and log file.`);
      await this._refresh();
    } catch (err) {
      this._toast(`Failed to delete files: ${err.message}`);
    } finally {
      this.deleting = false;
    }
  }

  async _copyText(text, successMsg) {
    if (!text) {
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      this._toast(successMsg);
    } catch {
      this._toast('Unable to copy to clipboard.');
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
        grid-template-columns: minmax(290px, 1.55fr) minmax(130px, 0.85fr) 190px 278px;
        align-items: center;
        gap: 16px;
        padding: 14px 14px 14px 20px;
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

      .thumb.thumb-placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        background-color: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface-variant);
      }

      .thumb.thumb-placeholder tq-icon {
        --tq-icon-size: 28px;
        opacity: 0.78;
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

      /* Layout A: Primary CTA + Remove + fixed 44px overflow rail */
      .actions-col {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 44px;
        align-items: center;
        gap: 6px;
      }

      .primary-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
      }

      .open-button,
      .retry-button {
        min-width: 92px;
      }

      .cancel-button,
      .remove-button,
      .delete-button {
        min-width: 112px;
      }

      .delete-button {
        --md-outlined-button-label-text-color: var(--md-sys-color-error);
        --md-outlined-button-hover-label-text-color: var(--md-sys-color-error);
        --md-outlined-button-focus-label-text-color: var(--md-sys-color-error);
        --md-outlined-button-pressed-label-text-color: var(--md-sys-color-error);
        --md-outlined-button-icon-color: var(--md-sys-color-error);
        --md-outlined-button-hover-icon-color: var(--md-sys-color-error);
        --md-outlined-button-focus-icon-color: var(--md-sys-color-error);
        --md-outlined-button-pressed-icon-color: var(--md-sys-color-error);
        --md-outlined-button-outline-color: color-mix(in srgb, var(--md-sys-color-error) 45%, var(--md-sys-color-outline));
        --md-outlined-button-hover-state-layer-color: var(--md-sys-color-error);
        --md-outlined-button-pressed-state-layer-color: var(--md-sys-color-error);
      }

      .menu-slot {
        position: relative;
        width: 44px;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      .row-menu {
        min-width: 244px;
      }

      .row-menu tq-icon {
        --tq-icon-size: 18px;
      }

      .row-menu md-divider {
        margin: 4px 0;
      }

      /* Top-layer native dialogs (Delete confirmation & Open one-time setup) */
      dialog.tq-dialog {
        margin: auto;
        padding: 0;
        border: none;
        border-radius: 28px;
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        width: min(540px, calc(100vw - 32px));
        max-height: min(760px, calc(100dvh - 48px));
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.24);
        overflow: hidden;
      }

      dialog.tq-dialog.setup-dialog {
        width: min(620px, calc(100vw - 32px));
      }

      dialog.tq-dialog[open] {
        display: flex;
        flex-direction: column;
      }

      dialog.tq-dialog::backdrop {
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

      .dialog-title-group.danger tq-icon {
        color: var(--md-sys-color-error);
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
        padding: 18px 24px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .dialog-lead {
        margin: 0;
        font-size: 14px;
        line-height: 20px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .file-list-box {
        padding: 12px 14px;
        border-radius: var(--tq-radius-md);
        border: 1px solid var(--md-sys-color-outline-variant);
        background-color: var(--md-sys-color-surface-container-low);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .file-list-item {
        display: flex;
        align-items: center;
        gap: 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 13px;
        line-height: 18px;
        color: var(--md-sys-color-on-surface);
        word-break: break-all;
      }

      .file-list-item tq-icon {
        --tq-icon-size: 16px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .file-list-dir {
        display: flex;
        align-items: center;
        gap: 8px;
        padding-bottom: 8px;
        margin-bottom: 2px;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
        word-break: break-all;
      }

      .file-list-dir tq-icon {
        --tq-icon-size: 16px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .reassure-note {
        margin: 0;
        font-size: 13px;
        line-height: 19px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .os-tabs {
        display: inline-flex;
        align-items: stretch;
        align-self: flex-start;
        flex-shrink: 0;
        height: 38px;
        border: 1px solid var(--md-sys-color-outline);
        border-radius: 9999px;
        overflow: hidden;
        background-color: var(--md-sys-color-surface-container-lowest);
      }

      .os-tab {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border: none;
        background: transparent;
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        padding: 0 18px;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease;
      }

      .os-tab tq-icon {
        --tq-icon-size: 15px;
      }

      .os-tab + .os-tab {
        border-left: 1px solid var(--md-sys-color-outline);
      }

      .os-tab:hover {
        background-color: var(--md-sys-color-surface-container-low);
      }

      .os-tab.active {
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-weight: 600;
      }

      .setup-steps {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .setup-step {
        display: flex;
        align-items: flex-start;
        gap: 12px;
      }

      .step-num {
        width: 24px;
        height: 24px;
        border-radius: 9999px;
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        font-size: 12px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }

      .step-content {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .step-title {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        line-height: 20px;
      }

      .step-desc {
        margin: 0;
        font-size: 13px;
        line-height: 19px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .step-desc code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        padding: 1px 5px;
        border-radius: 4px;
        background-color: var(--md-sys-color-surface-container);
        color: var(--md-sys-color-on-surface);
      }

      .step-action {
        margin-top: 2px;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }

      .code-copy-box {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px 8px 12px;
        border-radius: var(--tq-radius-sm);
        border: 1px solid var(--md-sys-color-outline-variant);
        background-color: var(--md-sys-color-surface-container-low);
      }

      .code-copy-box md-text-button {
        flex-shrink: 0;
      }

      .code-copy-text {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface);
        overflow-wrap: anywhere;
        min-width: 0;
      }

      .dialog-footer {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: 10px;
        padding: 14px 20px;
        border-top: 1px solid var(--md-sys-color-outline-variant);
        flex-shrink: 0;
      }

      .danger-filled-btn {
        --md-filled-button-container-color: var(--md-sys-color-error);
        --md-filled-button-label-text-color: var(--md-sys-color-on-error);
        --md-filled-button-hover-label-text-color: var(--md-sys-color-on-error);
        --md-filled-button-focus-label-text-color: var(--md-sys-color-on-error);
        --md-filled-button-pressed-label-text-color: var(--md-sys-color-on-error);
        --md-filled-button-icon-color: var(--md-sys-color-on-error);
        --md-filled-button-hover-icon-color: var(--md-sys-color-on-error);
        --md-filled-button-focus-icon-color: var(--md-sys-color-on-error);
      }

      @container queue (max-width: 1005px) {
        .queue-item {
          grid-template-columns: minmax(0, 1fr) 84px 206px;
          grid-template-rows: auto auto;
          gap: 12px 20px;
          padding: 14px 14px 14px 20px;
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
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .primary-actions {
          flex: 1;
          justify-content: flex-start;
          flex-wrap: wrap;
        }

        .primary-actions .log-button {
          order: 10;
          margin-left: auto;
        }

        .primary-actions .action-tooltip {
          left: 0;
          right: auto;
          max-width: min(240px, calc(100vw - 48px));
        }

        .menu-slot {
          width: auto;
        }

        .menu-slot:empty {
          display: none;
        }
      }

      @media (max-width: 600px) {
        dialog.tq-dialog,
        dialog.tq-dialog.setup-dialog {
          width: calc(100vw - 24px);
          max-height: calc(100dvh - 32px);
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
          padding: 14px 18px;
        }

        .dialog-footer {
          padding: 12px 16px;
        }
      }
    `,
  ];

  _deleteFolderDisplay(target) {
    if (!target) {
      return '';
    }
    const sysPath = target.OutputSystemPath || '';
    if (sysPath) {
      const idx = Math.max(sysPath.lastIndexOf('\\'), sysPath.lastIndexOf('/'));
      if (idx >= 0) {
        return sysPath.slice(0, idx + 1);
      }
    }
    const imgPath = (target.ImagePath || '').replace(/\\/g, '/');
    const slash = imgPath.lastIndexOf('/');
    const relDir = slash >= 0 ? imgPath.slice(0, slash + 1) : '';
    const prefix = this.openPathPrefix || '';
    if (prefix) {
      const isWin = prefix.includes('\\') || /^[A-Za-z]:/.test(prefix);
      return isWin ? `${prefix}${relDir.replace(/\//g, '\\')}` : `${prefix}${relDir}`;
    }
    return relDir;
  }

  _renderDeleteDialog() {
    const target = this.deleteTarget;
    const baseName = target?.Config?.OutputName || '';
    const mp4Name = baseName ? `${baseName}.mp4` : 'output.mp4';
    const logName = `${mp4Name}.log`;
    const folderPath = this._deleteFolderDisplay(target);

    return html`
      <dialog
        id="delete-dialog"
        class="tq-dialog"
        aria-labelledby="delete-dialog-title"
        @close="${() => {
          this.deleteTarget = null;
          this._unlockScroll();
        }}"
        @click="${(e) => {
          if (e.target === e.currentTarget) {
            this._closeDeleteDialog();
          }
        }}"
      >
        <div class="dialog-header">
          <div class="dialog-title-group danger">
            <tq-icon name="delete"></tq-icon>
            <h2 id="delete-dialog-title" class="dialog-title">Delete output files?</h2>
          </div>
          <md-icon-button
            aria-label="Close dialog"
            ?disabled="${this.deleting}"
            @click="${this._closeDeleteDialog}"
          >
            <tq-icon name="close"></tq-icon>
          </md-icon-button>
        </div>

        <div class="dialog-body">
          <p class="dialog-lead">
            This permanently deletes the generated video and log file from disk and removes this job from the queue:
          </p>

          <div class="file-list-box">
            ${folderPath
              ? html`
                  <div class="file-list-dir">
                    <tq-icon name="folder"></tq-icon>
                    <span>${folderPath}</span>
                  </div>
                `
              : ''}
            <div class="file-list-item">
              <tq-icon name="movie"></tq-icon>
              <span>${mp4Name}</span>
            </div>
            <div class="file-list-item">
              <tq-icon name="description"></tq-icon>
              <span>${logName}</span>
            </div>
          </div>

          <p class="reassure-note">
            Your original source photos will not be deleted.
          </p>
        </div>

        <div class="dialog-footer">
          <md-outlined-button
            ?disabled="${this.deleting}"
            @click="${this._closeDeleteDialog}"
          >
            Cancel
          </md-outlined-button>
          <md-filled-button
            id="confirm-delete-button"
            class="danger-filled-btn"
            ?disabled="${this.deleting}"
            @click="${this._confirmDeleteFiles}"
          >
            <tq-icon slot="icon" name="delete"></tq-icon>
            ${this.deleting ? 'Deleting…' : 'Delete Files'}
          </md-filled-button>
        </div>
      </dialog>
    `;
  }

  _renderOpenSetupDialog() {
    const info = this.openSetupTarget;
    const targetPath = info?.path || '';
    const os = this.setupOS || 'windows';
    const isWin = os === 'windows';
    const isMac = os === 'mac';
    const isLinux = os === 'linux';
    const prefix = this.openPathPrefix;
    const prefixIsWindows = Boolean(prefix) && (prefix.includes('\\') || /^[A-Za-z]:/.test(prefix));
    const matchingPrefix = prefix && isWin === prefixIsWindows ? prefix : '';
    const macCmd = 'bash ~/Downloads/install-timelapse-opener-mac.sh';
    const linuxCmd = 'bash ~/Downloads/install-timelapse-opener.sh';

    return html`
      <dialog
        id="open-setup-dialog"
        class="tq-dialog setup-dialog"
        aria-labelledby="open-setup-title"
        @close="${() => {
          this.openSetupTarget = null;
          this.setupDownloaded = false;
          this._unlockScroll();
        }}"
        @click="${(e) => {
          if (e.target === e.currentTarget) {
            this._closeSetupDialog();
          }
        }}"
      >
        <div class="dialog-header">
          <div class="dialog-title-group">
            <tq-icon name="play_circle"></tq-icon>
            <h2 id="open-setup-title" class="dialog-title">Set Up Video Opener</h2>
          </div>
          <md-icon-button aria-label="Close dialog" @click="${this._closeSetupDialog}">
            <tq-icon name="close"></tq-icon>
          </md-icon-button>
        </div>

        <div class="dialog-body">
          <p class="dialog-lead">
            To open finished videos directly in your default media player, install this small one-time helper.
          </p>

          <div class="os-tabs" role="tablist" aria-label="Choose your operating system">
            <button
              type="button"
              role="tab"
              aria-selected="${isWin ? 'true' : 'false'}"
              class="os-tab ${isWin ? 'active' : ''}"
              @click="${() => { this.setupOS = 'windows'; }}"
            >
              ${isWin ? html`<tq-icon name="check"></tq-icon>` : ''}
              Windows
            </button>
            <button
              type="button"
              role="tab"
              aria-selected="${isMac ? 'true' : 'false'}"
              class="os-tab ${isMac ? 'active' : ''}"
              @click="${() => { this.setupOS = 'mac'; }}"
            >
              ${isMac ? html`<tq-icon name="check"></tq-icon>` : ''}
              Mac
            </button>
            <button
              type="button"
              role="tab"
              aria-selected="${isLinux ? 'true' : 'false'}"
              class="os-tab ${isLinux ? 'active' : ''}"
              @click="${() => { this.setupOS = 'linux'; }}"
            >
              ${isLinux ? html`<tq-icon name="check"></tq-icon>` : ''}
              Linux
            </button>
          </div>

          ${isWin
            ? html`
                <div class="setup-steps">
                  <div class="setup-step">
                    <span class="step-num">1</span>
                    <div class="step-content">
                      <div class="step-title">Download the Windows installer</div>
                      <p class="step-desc">
                        No administrator password needed. Installs only for your account and only allows opening
                        <code>.mp4</code> videos${matchingPrefix ? html` inside <code>${matchingPrefix}</code>` : ''}.
                      </p>
                      <div class="step-action">
                        <md-filled-tonal-button
                          id="download-opener-button"
                          href="${openerScriptUrl('windows')}"
                          download="Install-Timelapse-Opener.cmd"
                          @click="${() => { this.setupDownloaded = true; }}"
                        >
                          <tq-icon slot="icon" name="download"></tq-icon>
                          Download Windows Installer
                        </md-filled-tonal-button>
                      </div>
                    </div>
                  </div>

                  <div class="setup-step">
                    <span class="step-num">2</span>
                    <div class="step-content">
                      <div class="step-title">Double-click the downloaded file to run it</div>
                      <p class="step-desc">
                        If your browser asks about the download, click <strong>Keep</strong>, then open
                        <strong>Install-Timelapse-Opener.cmd</strong> from your Downloads folder. If Windows shows
                        a blue <strong>“Windows protected your PC”</strong> message, click <strong>More info</strong>,
                        then <strong>Run anyway</strong>. Close the window once it says <strong>All set!</strong>
                      </p>
                    </div>
                  </div>

                  <div class="setup-step">
                    <span class="step-num">3</span>
                    <div class="step-content">
                      <div class="step-title">
                        ${targetPath
                          ? 'Click Open Video Now below and check “Always allow” once'
                          : 'Click Done below, then click Open on any finished video'}
                      </div>
                      <p class="step-desc">
                        ${targetPath
                          ? html`
                              Once installed, click <strong>Open Video Now</strong> below. Your browser will ask once whether
                              to allow <strong>Timelapse Queue Video Opener</strong>. Check <strong>Always allow</strong>
                              and click <strong>Open</strong>. Every future click plays immediately.
                            `
                          : html`
                              Once installed, click <strong>Done</strong> below and click <strong>Open</strong> on any finished
                              video. Check <strong>Always allow</strong> in your browser’s one-time prompt so future clicks play immediately.
                            `}
                      </p>
                    </div>
                  </div>
                </div>
              `
            : isMac
              ? html`
                  <div class="setup-steps">
                    <div class="setup-step">
                      <span class="step-num">1</span>
                      <div class="step-content">
                        <div class="step-title">Download the Mac installer</div>
                        <p class="step-desc">
                          No administrator password needed. Installs a small helper in <code>~/Applications</code> and
                          only allows opening <code>.mp4</code> videos${matchingPrefix ? html` inside <code>${matchingPrefix}</code>` : ''}.
                        </p>
                        <div class="step-action">
                          <md-filled-tonal-button
                            id="download-opener-button"
                            href="${openerScriptUrl('mac')}"
                            download="install-timelapse-opener-mac.sh"
                            @click="${() => { this.setupDownloaded = true; }}"
                          >
                            <tq-icon slot="icon" name="download"></tq-icon>
                            Download Mac Installer
                          </md-filled-tonal-button>
                        </div>
                      </div>
                    </div>

                    <div class="setup-step">
                      <span class="step-num">2</span>
                      <div class="step-content">
                        <div class="step-title">Run it once in Terminal</div>
                        <div class="code-copy-box">
                          <span class="code-copy-text">${macCmd}</span>
                          <md-text-button @click="${() => this._copyText(macCmd, 'Install command copied.')}">
                            <tq-icon slot="icon" name="content_copy"></tq-icon>
                            Copy
                          </md-text-button>
                        </div>
                      </div>
                    </div>

                    <div class="setup-step">
                      <span class="step-num">3</span>
                      <div class="step-content">
                        <div class="step-title">
                          ${targetPath
                            ? 'Click Open Video Now below and check “Always allow” once'
                            : 'Click Done below, then click Open on any finished video'}
                        </div>
                        <p class="step-desc">
                          ${targetPath
                            ? html`
                                Once installed, click <strong>Open Video Now</strong> below and check <strong>Always allow</strong>
                                in your browser’s one-time prompt. Every future click opens your default video player immediately.
                              `
                            : html`
                                Once installed, click <strong>Done</strong> below and click <strong>Open</strong> on any finished
                                video. Check <strong>Always allow</strong> in your browser’s one-time prompt so future clicks open immediately.
                              `}
                        </p>
                      </div>
                    </div>
                  </div>
                `
              : html`
                  <div class="setup-steps">
                    <div class="setup-step">
                      <span class="step-num">1</span>
                      <div class="step-content">
                        <div class="step-title">Download the Linux installer</div>
                        <p class="step-desc">
                          No <code>sudo</code> needed. Installs into <code>~/.local/</code> and only allows opening
                          <code>.mp4</code> videos${matchingPrefix ? html` inside <code>${matchingPrefix}</code>` : ''}.
                        </p>
                        <div class="step-action">
                          <md-filled-tonal-button
                            id="download-opener-button"
                            href="${openerScriptUrl('linux')}"
                            download="install-timelapse-opener.sh"
                            @click="${() => { this.setupDownloaded = true; }}"
                          >
                            <tq-icon slot="icon" name="download"></tq-icon>
                            Download Linux Installer
                          </md-filled-tonal-button>
                        </div>
                      </div>
                    </div>

                    <div class="setup-step">
                      <span class="step-num">2</span>
                      <div class="step-content">
                        <div class="step-title">Run it once in your terminal</div>
                        <div class="code-copy-box">
                          <span class="code-copy-text">${linuxCmd}</span>
                          <md-text-button @click="${() => this._copyText(linuxCmd, 'Install command copied.')}">
                            <tq-icon slot="icon" name="content_copy"></tq-icon>
                            Copy
                          </md-text-button>
                        </div>
                      </div>
                    </div>

                    <div class="setup-step">
                      <span class="step-num">3</span>
                      <div class="step-content">
                        <div class="step-title">
                          ${targetPath
                            ? 'Click Open Video Now below and check “Always allow” once'
                            : 'Click Done below, then click Open on any finished video'}
                        </div>
                        <p class="step-desc">
                          ${targetPath
                            ? html`
                                Once installed, click <strong>Open Video Now</strong> below and check <strong>Always allow</strong>
                                in your browser’s one-time prompt. Every future click launches your default video player immediately.
                              `
                            : html`
                                Once installed, click <strong>Done</strong> below and click <strong>Open</strong> on any finished
                                video. Check <strong>Always allow</strong> in your browser’s one-time prompt so future clicks launch immediately.
                              `}
                        </p>
                      </div>
                    </div>
                  </div>
                `}
        </div>

        <div class="dialog-footer">
          <md-text-button @click="${this._closeSetupDialog}">Close</md-text-button>
          <md-filled-button
            id="confirm-open-now-button"
            ?disabled="${!this.setupDownloaded}"
            @click="${this._onSetupConfirmOpen}"
          >
            <tq-icon slot="icon" name="${targetPath ? 'play_arrow' : 'check'}"></tq-icon>
            ${targetPath ? 'Open Video Now' : 'Done'}
          </md-filled-button>
        </div>
      </dialog>
    `;
  }

  _renderQueueItem(item) {
    const isRename = Boolean(item.Config?.RenameOnly);
    const isDone = item.State === 'done';
    const isActive = item.State === 'active';
    const isCancel = item.State === 'cancel';
    const canRetry = item.State === 'interrupted' || item.State === 'failed';
    const canRemove = !isActive && !isCancel;
    const canOpen = isDone && !isRename && Boolean(item.OutputSystemPath);
    const canDelete = !isRename && (isDone || item.State === 'failed' || item.State === 'interrupted');
    const canReuse = Boolean(item.Config?.Path);
    const removeInMenu = canDelete && canRemove;
    const hasMenu = canDelete || canOpen || canReuse;
    const showInlineLog = Boolean(item.LogPath) && !hasMenu;
    const showTopRemove = canRemove && !removeInMenu;
    const progress = Math.max(0, Math.min(100, item.Progress || 0));
    const ts = this._timestampDisplay(item);
    const outputLabel = isRename
      ? `${item.Config?.OutputName}000000.jpg (Rename)`
      : `${item.Config?.OutputName}.mp4`;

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
            : html`
                <div class="thumb thumb-placeholder" aria-hidden="true">
                  <tq-icon name="photo_library"></tq-icon>
                </div>
              `}

          <div class="job-info">
            <div class="job-name">${outputLabel}</div>
            ${!isRename && item.Config?.OutputProfileName
              ? html`<div class="job-meta">${formatProfileName(item.Config.OutputProfileName)}</div>`
              : ''}
            <div class="job-meta">
              ${(() => {
                const isVideoJob =
                  item.Timelapse?.Kind === 'video' || Number(item.Config?.ExtractIntervalSec) > 0;
                const unit = isVideoJob ? 'frames' : 'images';
                const intervalNote =
                  Number(item.Config?.ExtractIntervalSec) > 0
                    ? ` · every ${formatInterval(item.Config.ExtractIntervalSec)}`
                    : '';
                return `${item.TimelapseName} · ${item.ExpectedFrames} ${unit}${intervalNote}`;
              })()}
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
            ${showInlineLog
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

            ${canOpen
              ? html`
                  <md-filled-tonal-button
                    class="open-button"
                    title="${item.OutputSystemPath}"
                    @click="${() => this._onOpenClick(item)}"
                  >
                    <tq-icon slot="icon" name="play_arrow"></tq-icon>
                    Open
                  </md-filled-tonal-button>
                `
              : ''}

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

            ${canDelete
              ? html`
                  <md-outlined-button
                    class="delete-button"
                    @click="${() => this._openDeleteDialog(item)}"
                  >
                    <tq-icon slot="icon" name="delete"></tq-icon>
                    Delete
                  </md-outlined-button>
                `
              : ''}

            ${showTopRemove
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
                      Removes from the queue only (does not delete any files).
                    </span>
                  </span>
                `
              : ''}
          </div>

          <div class="menu-slot">
            ${hasMenu
              ? html`
                  <md-icon-button
                    id="menu-btn-${item.ID}"
                    class="more-button"
                    aria-label="More actions for ${outputLabel}"
                    aria-haspopup="menu"
                    @click="${() => this._toggleRowMenu(item.ID)}"
                  >
                    <tq-icon name="more_vert"></tq-icon>
                  </md-icon-button>

                  <md-menu
                    id="menu-${item.ID}"
                    class="row-menu"
                    anchor="menu-btn-${item.ID}"
                    positioning="popover"
                    menu-corner="start-end"
                    anchor-corner="end-end"
                    y-offset="10"
                  >
                    ${canReuse
                      ? html`
                          <md-menu-item
                            class="reuse-settings-item"
                            @click="${() => this._reuseJobSettings(item)}"
                          >
                            <tq-icon slot="start" name="library_add"></tq-icon>
                            <div slot="headline">New with Same Settings</div>
                          </md-menu-item>
                        `
                      : ''}

                    ${canOpen && window.tqDesktop?.showItemInFolder
                      ? html`
                          <md-menu-item
                            class="show-in-folder-item"
                            @click="${() => this._onShowInFolder(item)}"
                          >
                            <tq-icon slot="start" name="folder_open"></tq-icon>
                            <div slot="headline">Show in Folder</div>
                          </md-menu-item>
                        `
                      : ''}

                    ${canOpen
                      ? html`
                          <md-menu-item
                            @click="${() => this._copyText(item.OutputSystemPath, 'Copied file path to clipboard.')}"
                          >
                            <tq-icon slot="start" name="content_copy"></tq-icon>
                            <div slot="headline">Copy File Path</div>
                          </md-menu-item>
                        `
                      : ''}

                    ${item.LogPath
                      ? html`
                          <md-menu-item
                            href="${logUrl(item.ImagePath, item.LogPath)}"
                            target="_blank"
                          >
                            <tq-icon slot="start" name="description"></tq-icon>
                            <div slot="headline">View Log</div>
                          </md-menu-item>
                        `
                      : ''}

                    ${removeInMenu && (canReuse || canOpen || item.LogPath)
                      ? html`<md-divider role="separator"></md-divider>`
                      : ''}

                    ${removeInMenu
                      ? html`
                          <md-menu-item
                            class="remove-button"
                            @click="${() => this._runOp('/queue-remove', 'remove', item.ID)}"
                          >
                            <tq-icon slot="start" name="close"></tq-icon>
                            <div slot="headline">Remove from Queue</div>
                            <div slot="supporting-text">Keeps files on disk</div>
                          </md-menu-item>
                        `
                      : ''}
                  </md-menu>
                `
              : ''}
          </div>
        </div>
      </div>
    `;
  }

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
                              Removes finished jobs from the queue only (does not delete any files).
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
                  ${repeat(sortedJobs, (item) => item.ID, (item) => this._renderQueueItem(item))}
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

      ${this._renderDeleteDialog()}
      ${this._renderOpenSetupDialog()}
    `;
  }
}

customElements.define('tq-queue', Queue);
