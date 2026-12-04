import { LitElement, html, css } from 'lit';
import '@material/web/iconbutton/icon-button.js';
import './styles/theme.css';
import './components/tq-icon.js';
import './components/tq-snackbar.js';
import './tq-browse.js';
import './tq-setup.js';
import './tq-queue.js';
import './tq-view404.js';
import { fetchBuildTimestamp, fetchQueue } from './api.js';
import { parseLocation, navigate } from './router.js';

const PAGE_TITLES = {
  browse: 'Browse',
  setup: 'Configure',
  queue: 'Queue',
  view404: 'Not Found',
};

export class TimelapseQueueApp extends LitElement {
  static properties = {
    page: { type: String, reflect: true },
    setupPath: { type: String },
    setupPreset: { type: String },
    drawerOpen: { type: Boolean },
    buildTimestamp: { type: String },
    activeJobCount: { type: Number },
  };

  constructor() {
    super();
    this.page = 'browse';
    this.setupPath = '';
    this.setupPreset = '';
    this.drawerOpen = false;
    this.buildTimestamp = '';
    this.activeJobCount = 0;

    this._onRouteChange = this._syncFromLocation.bind(this);
    this._onToast = (e) => {
      const snackbar = this.renderRoot.querySelector('#snackbar');
      if (!snackbar || !e.detail) {
        return;
      }
      if (typeof e.detail === 'object' && e.detail.message) {
        snackbar.show(e.detail.message, e.detail);
      } else {
        snackbar.show(String(e.detail));
      }
    };
    this._onQueueUpdated = (e) => {
      if (typeof e.detail?.activeCount === 'number') {
        this.activeJobCount = e.detail.activeCount;
      }
    };
  }

  connectedCallback() {
    super.connectedCallback();
    this._syncFromLocation();
    window.addEventListener('hashchange', this._onRouteChange);
    window.addEventListener('popstate', this._onRouteChange);
    window.addEventListener('tq-route-changed', this._onRouteChange);
    this.addEventListener('toast', this._onToast);
    this.addEventListener('tq-queue-updated', this._onQueueUpdated);

    this._checkBuild();
    this._buildTimer = setInterval(() => this._checkBuild(), 10000);

    this._refreshQueueBadge();
    this._queueBadgeTimer = setInterval(() => this._refreshQueueBadge(), 5000);

    if (window.tqDesktop?.onNavigate) {
      this._unsubDesktopNav = window.tqDesktop.onNavigate((page) => {
        if (page) {
          this._navTo(page);
        }
      });
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('hashchange', this._onRouteChange);
    window.removeEventListener('popstate', this._onRouteChange);
    window.removeEventListener('tq-route-changed', this._onRouteChange);
    this.removeEventListener('toast', this._onToast);
    this.removeEventListener('tq-queue-updated', this._onQueueUpdated);
    if (this._buildTimer) {
      clearInterval(this._buildTimer);
    }
    if (this._queueBadgeTimer) {
      clearInterval(this._queueBadgeTimer);
    }
    if (this._unsubDesktopNav) {
      this._unsubDesktopNav();
      this._unsubDesktopNav = null;
    }
  }

  _syncFromLocation() {
    const loc = parseLocation();
    if (!loc.hasExplicitHash) {
      window.history.replaceState({}, '', '/#/browse');
    }
    this.page = loc.page;
    this.setupPath = loc.params.path || '';
    this.setupPreset = loc.params.preset || '';
    this.drawerOpen = false;
  }

  async _checkBuild() {
    try {
      const ts = await fetchBuildTimestamp();
      if (!ts) {
        return;
      }
      if (this.buildTimestamp && this.buildTimestamp !== ts) {
        window.location.reload();
        return;
      }
      this.buildTimestamp = ts;
    } catch {
      // Ignore transient network errors during polling.
    }
  }

  async _refreshQueueBadge() {
    try {
      const data = await fetchQueue();
      const jobs = data?.Queue || [];
      this.activeJobCount = jobs.filter(
        (j) => j.State === 'active' || j.State === 'pending' || j.State === 'cancel'
      ).length;
    } catch {
      // Ignore transient polling errors.
    }
  }

  _navTo(page) {
    navigate(page);
    this.drawerOpen = false;
  }

  static styles = css`
    :host {
      display: block;
      min-height: 100vh;
    }

    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    .shell {
      display: flex;
      min-height: 100vh;
    }

    /* Navigation Drawer (M3 Standard / Modal) */
    .drawer {
      width: 264px;
      flex-shrink: 0;
      background-color: var(--md-sys-color-surface-container-low);
      border-right: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      flex-direction: column;
      position: sticky;
      top: 0;
      height: 100vh;
      z-index: 30;
    }

    .brand {
      height: 60px;
      padding: 0 20px;
      display: flex;
      align-items: center;
      gap: 12px;
      cursor: pointer;
      user-select: none;
    }

    .brand tq-icon {
      --tq-icon-size: 28px;
    }

    .brand-title {
      font-size: 17px;
      font-weight: 500;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.01em;
    }

    .nav {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .nav-item {
      width: 100%;
      height: 48px;
      padding: 0 16px;
      border: none;
      border-radius: var(--tq-radius-pill);
      background: transparent;
      color: var(--md-sys-color-on-surface-variant);
      font: inherit;
      font-size: 14px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 12px;
      cursor: pointer;
      text-align: left;
      transition: background-color 140ms ease, color 140ms ease;
    }

    .nav-item:hover {
      background-color: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface);
    }

    .nav-item:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: -2px;
    }

    .nav-item.active {
      background-color: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }

    .nav-item tq-icon {
      --tq-icon-size: 20px;
    }

    .nav-label {
      flex: 1;
    }

    .nav-badge {
      min-width: 22px;
      height: 22px;
      padding: 0 7px;
      border-radius: var(--tq-radius-pill);
      background-color: var(--md-sys-color-primary);
      color: var(--md-sys-color-on-primary);
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .drawer-footer {
      margin-top: auto;
      padding: 14px 20px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
      font-size: 11px;
      line-height: 16px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .drawer-footer-label {
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      font-size: 10px;
      opacity: 0.85;
    }

    .drawer-footer-link {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      margin-top: 8px;
      color: var(--md-sys-color-primary);
      text-decoration: none;
      font-size: 12px;
      font-weight: 500;
      line-height: 16px;
      border-radius: 4px;
    }

    .drawer-footer-link:first-child {
      margin-top: 0;
    }

    .drawer-footer-link:hover {
      text-decoration: underline;
    }

    .drawer-footer-link:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .drawer-footer-link tq-icon {
      --tq-icon-size: 13px;
    }

    /* Main Content Column */
    .main-column {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    .top-bar {
      height: 60px;
      padding: 0 24px;
      background-color: var(--md-sys-color-surface-container-lowest);
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      align-items: center;
      gap: 12px;
      position: sticky;
      top: 0;
      z-index: 20;
    }

    .menu-toggle {
      display: none;
    }

    .top-bar-title {
      font-size: 18px;
      font-weight: 500;
      color: var(--md-sys-color-on-surface);
      margin: 0;
    }

    .content {
      flex: 1;
      min-width: 0;
    }

    .scrim {
      display: none;
    }

    @media (max-width: 840px) {
      .menu-toggle {
        display: inline-flex;
      }

      .top-bar {
        padding: 0 12px;
      }

      .drawer {
        position: fixed;
        top: 0;
        left: 0;
        bottom: 0;
        transform: translateX(-100%);
        visibility: hidden;
        pointer-events: none;
        box-shadow: none;
        transition: transform 220ms cubic-bezier(0.2, 0, 0, 1), visibility 220ms;
      }

      .drawer.open {
        transform: translateX(0);
        visibility: visible;
        pointer-events: auto;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
      }

      .scrim.open {
        display: block;
        position: fixed;
        inset: 0;
        background-color: var(--md-sys-color-scrim);
        z-index: 25;
      }
    }
  `;

  _renderPage() {
    switch (this.page) {
      case 'browse':
        return html`<tq-browse></tq-browse>`;
      case 'setup':
        return html`<tq-setup .path="${this.setupPath}" .preset="${this.setupPreset}"></tq-setup>`;
      case 'queue':
        return html`<tq-queue></tq-queue>`;
      default:
        return html`<tq-view404></tq-view404>`;
    }
  }

  render() {
    const isAddSection = this.page === 'browse' || this.page === 'setup';
    const isQueueSection = this.page === 'queue';
    const title = PAGE_TITLES[this.page] || 'Timelapse Queue';

    return html`
      <div class="shell">
        <div
          class="scrim ${this.drawerOpen ? 'open' : ''}"
          @click="${() => { this.drawerOpen = false; }}"
        ></div>

        <aside class="drawer ${this.drawerOpen ? 'open' : ''}" aria-label="Primary navigation">
          <div class="brand" @click="${() => this._navTo('browse')}">
            <tq-icon name="brand"></tq-icon>
            <span class="brand-title">Timelapse Queue</span>
          </div>

          <nav class="nav" role="navigation">
            <button
              type="button"
              class="nav-item ${isAddSection ? 'active' : ''}"
              aria-current="${isAddSection ? 'page' : 'false'}"
              @click="${() => this._navTo('browse')}"
            >
              <tq-icon name="add_circle"></tq-icon>
              <span class="nav-label">Add Timelapse</span>
            </button>

            <button
              type="button"
              class="nav-item ${isQueueSection ? 'active' : ''}"
              aria-current="${isQueueSection ? 'page' : 'false'}"
              @click="${() => this._navTo('queue')}"
            >
              <tq-icon name="view_list"></tq-icon>
              <span class="nav-label">View Queue</span>
              ${this.activeJobCount > 0
                ? html`<span class="nav-badge" aria-label="${this.activeJobCount} active or pending jobs">${this.activeJobCount}</span>`
                : ''}
            </button>
          </nav>

          <div class="drawer-footer">
            ${this.buildTimestamp
              ? html`
                  <div class="drawer-footer-label">Last Software Update</div>
                  <div>${this.buildTimestamp}</div>
                `
              : ''}
            ${window.tqDesktop?.version
              ? html`<div style="margin-top: 2px;">Desktop v${window.tqDesktop.version}</div>`
              : ''}
            <a
              class="drawer-footer-link"
              href="https://github.com/jheidel/timelapse-queue"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>View on GitHub</span>
              <tq-icon name="open_in_new"></tq-icon>
            </a>
          </div>
        </aside>

        <div class="main-column">
          <header class="top-bar">
            <md-icon-button
              class="menu-toggle"
              aria-label="Open navigation menu"
              @click="${() => { this.drawerOpen = !this.drawerOpen; }}"
            >
              <tq-icon name="menu"></tq-icon>
            </md-icon-button>
            <span class="top-bar-title">${title}</span>
          </header>

          <main class="content" role="main">
            ${this._renderPage()}
          </main>
        </div>
      </div>

      <tq-snackbar id="snackbar"></tq-snackbar>
    `;
  }
}

customElements.define('tq-app', TimelapseQueueApp);
