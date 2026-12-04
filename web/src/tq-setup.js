import { LitElement, html, css, unsafeCSS } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/checkbox/checkbox.js';
import '@material/web/divider/divider.js';
import '@material/web/progress/circular-progress.js';
import '@material/web/select/outlined-select.js';
import '@material/web/select/select-option.js';
import '@material/web/slider/slider.js';
import '@material/web/textfield/outlined-text-field.js';
import Cropper from 'cropperjs';
import cropperCss from 'cropperjs/dist/cropper.css?inline';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import './components/tq-collapsible.js';
import { fetchProfiles, fetchTimelapse, submitConvert, imageUrl } from './api.js';
import { formatDuration, formatProfileName } from './format.js';
import { recordRecentTimelapse, saveLastJobConfig, getLastJobConfig } from './recent.js';
import { navigate } from './router.js';

const FILENAME_RE = /^[a-zA-Z0-9-_ ]+$/;

export class Setup extends LitElement {
  static properties = {
    path: { type: String },
    preset: { type: String },
    timelapse: { type: Object },
    profiles: { type: Array },
    profileName: { type: String },
    crop: { type: Object },
    rotate: { type: Number },
    loading: { type: Boolean },
    submitting: { type: Boolean },
    filename: { type: String },
    fps: { type: String },
    startFrame: { type: Number },
    endFrame: { type: Number },
    skipEnabled: { type: Boolean },
    skip: { type: Number },
    stack: { type: Boolean },
    stackWindow: { type: Number },
    stackAll: { type: Boolean },
    stackSkip: { type: Boolean },
    stackSkipCount: { type: Number },
    stackMode: { type: String },
    renameOnly: { type: Boolean },
    profileCPU: { type: Boolean },
    profileMem: { type: Boolean },
    error: { type: String },
  };

  constructor() {
    super();
    this.path = '';
    this.preset = '';
    this.timelapse = null;
    this.profiles = [];
    this.profileName = '';
    this.crop = { x: 0, y: 0, width: 0, height: 0, rotate: 0 };
    this.rotate = 0;
    this.loading = false;
    this.submitting = false;
    this.filename = '';
    this.fps = '60';
    this.startFrame = 0;
    this.endFrame = 0;
    this.skipEnabled = false;
    this.skip = 2;
    this.stack = false;
    this.stackWindow = 60;
    this.stackAll = false;
    this.stackSkip = false;
    this.stackSkipCount = 3;
    this.stackMode = 'lighten';
    this.renameOnly = false;
    this.profileCPU = false;
    this.profileMem = false;
    this.error = '';

    this._cropper = null;
    this._cropperReady = false;
    this._initializedKey = null;
    this._focusedKey = null;
    this._presetCrop = null;
    this._presetFrameRange = null;
    this._frameDebounce = null;
  }

  connectedCallback() {
    super.connectedCallback();
    this._loadProfiles();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._destroyCropper();
    if (this._frameDebounce) {
      clearTimeout(this._frameDebounce);
    }
  }

  updated(changed) {
    const setupKey = `${this.path}|${this.preset || ''}`;
    if ((changed.has('path') || changed.has('preset')) && this.path && this._focusedKey !== setupKey) {
      this._focusedKey = setupKey;
      if (this.preset === 'last') {
        this._applyLastJobPreset();
      }
      this._focusFilename(this.preset === 'last');
    }
    if ((changed.has('path') || changed.has('preset') || changed.has('profiles')) && this.path && this.profiles.length > 0) {
      if (this._initializedKey !== setupKey) {
        this._initializedKey = setupKey;
        this._loadTimelapseAndInitCropper();
      }
    }
    if (changed.has('profiles') || changed.has('profileName')) {
      this._syncProfileSelect();
    }
  }

  _applyLastJobPreset() {
    const last = getLastJobConfig();
    if (!last || last.Path !== this.path) {
      return;
    }
    this.filename = last.OutputName || '';
    if (last.OutputProfileName) {
      this.profileName = last.OutputProfileName;
    }
    if (last.FrameRate) {
      this.fps = String(last.FrameRate);
    }
    this.renameOnly = Boolean(last.RenameOnly);
    this.skipEnabled = Boolean(last.SkipEnabled ?? last.Skip > 1);
    this.skip = last.Skip > 1 ? last.Skip : 2;
    this.stack = Boolean(last.Stack);
    this.stackAll = Boolean(last.StackAll ?? (last.Stack && last.StackWindow === 0));
    if (last.StackWindow > 0) {
      this.stackWindow = last.StackWindow;
    }
    this.stackSkip = Boolean(last.StackSkip ?? last.StackSkipCount > 0);
    if (last.StackSkipCount > 0) {
      this.stackSkipCount = last.StackSkipCount;
    }
    if (last.StackMode) {
      this.stackMode = last.StackMode;
    }
    this.profileCPU = Boolean(last.ProfileCPU);
    this.profileMem = Boolean(last.ProfileMem);

    this._presetFrameRange = {
      start: Number.isFinite(last.StartFrame) ? last.StartFrame : 0,
      end: Number.isFinite(last.EndFrame) ? last.EndFrame : null,
    };
    if (last.Width > 0 && last.Height > 0) {
      this._presetCrop = {
        x: last.X || 0,
        y: last.Y || 0,
        width: last.Width,
        height: last.Height,
        rotate: last.Rotate || 0,
      };
    }

    if (this.profileCPU || this.profileMem) {
      this.updateComplete.then(() => {
        const adv = this.renderRoot.querySelector('#advanced-options');
        if (adv) {
          adv.open = true;
        }
      });
    }

    this.dispatchEvent(
      new CustomEvent('toast', {
        detail: 'Loaded settings from your last timelapse. Adjust any options and choose a new filename.',
        bubbles: true,
        composed: true,
      })
    );
  }

  async _focusFilename(selectAll = false) {
    await this.updateComplete;
    const field = this.renderRoot.querySelector('#output-filename');
    if (field) {
      await field.updateComplete;
      const input = field.renderRoot?.querySelector('input');
      if (input) {
        input.focus();
        if (selectAll && input.value) {
          input.select();
        }
      } else {
        field.focus();
      }
    }
  }

  async _syncProfileSelect() {
    if (!this.profiles.length || !this.profileName) {
      return;
    }
    await this.updateComplete;
    const select = this.renderRoot.querySelector('#profile-select');
    if (select && select.value !== this.profileName) {
      select.select(this.profileName);
    }
  }

  get _selectedProfile() {
    return this.profiles.find((p) => p.Name === this.profileName) || this.profiles[0] || null;
  }

  get _lastFrame() {
    return this.timelapse && this.timelapse.Count > 0 ? this.timelapse.Count - 1 : 0;
  }

  get _filenameInvalid() {
    return Boolean(this.filename) && !FILENAME_RE.test(this.filename);
  }

  get _effectiveSourceFrames() {
    if (!this.timelapse) {
      return 0;
    }
    const rawCount = Math.max(0, this.endFrame - this.startFrame + 1);
    const skipVal = this.skipEnabled && this.skip > 1 ? this.skip : 1;
    return Math.floor(rawCount / skipVal);
  }

  get _maxStackWindow() {
    return Math.max(1, this._effectiveSourceFrames);
  }

  get _stackWindowInvalid() {
    return (
      this.stack &&
      !this.renameOnly &&
      !this.stackAll &&
      (this.stackWindow < 1 || this.stackWindow > this._maxStackWindow)
    );
  }

  get _outputFrames() {
    if (!this.timelapse) {
      return 0;
    }
    const baseFrames = this._effectiveSourceFrames;
    let outFrames = baseFrames;
    if (this.stack && !this.renameOnly && !this.stackAll && this.stackWindow > 0) {
      outFrames += Math.min(this.stackWindow, baseFrames);
    }
    return outFrames;
  }

  get _outputDuration() {
    const fpsNum = parseInt(this.fps, 10) || 60;
    return formatDuration(this._outputFrames, fpsNum);
  }

  async _loadProfiles() {
    try {
      const profiles = await fetchProfiles();
      this.profiles = profiles || [];
      if (this.profiles.length > 0 && !this.profileName) {
        this.profileName = this.profiles[0].Name;
      }
    } catch (err) {
      this.error = `Failed to load output profiles: ${err.message}`;
    }
  }

  _destroyCropper() {
    if (this._cropper) {
      this._cropper.destroy();
      this._cropper = null;
    }
    this._cropperReady = false;
  }

  async _loadTimelapseAndInitCropper() {
    const requestedPath = this.path;
    this.error = '';
    this.loading = true;
    this._destroyCropper();

    try {
      const tl = await fetchTimelapse(requestedPath);
      if (this.path !== requestedPath) {
        return;
      }
      this.timelapse = tl;
      const lastIdx = tl && tl.Count > 0 ? tl.Count - 1 : 0;
      if (this._presetFrameRange) {
        const s = Math.max(0, Math.min(lastIdx, this._presetFrameRange.start));
        const e =
          this._presetFrameRange.end !== null
            ? Math.max(s, Math.min(lastIdx, this._presetFrameRange.end))
            : lastIdx;
        this.startFrame = s;
        this.endFrame = e;
        this._presetFrameRange = null;
      } else {
        this.startFrame = 0;
        this.endFrame = lastIdx;
        if (tl && tl.Count > 0) {
          this.stackWindow = Math.min(60, tl.Count);
          this.stackSkipCount = Math.min(3, this.stackWindow);
        }
      }
    } catch (err) {
      this.error = `Failed to load timelapse metadata: ${err.message}`;
      this.loading = false;
      return;
    }

    await this.updateComplete;
    const container = this.renderRoot.querySelector('#container');
    if (!container || this.path !== requestedPath) {
      return;
    }
    container.innerHTML = '';

    const img = document.createElement('img');
    img.className = 'cropper-source';
    img.alt = 'Timelapse frame preview';

    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('Failed to load preview frame image.'));
        img.src = imageUrl(requestedPath);
      });
    } catch (err) {
      this.error = err.message;
      this.loading = false;
      return;
    }

    if (this.path !== requestedPath || !this.isConnected) {
      return;
    }

    container.appendChild(img);
    await new Promise((r) => requestAnimationFrame(r));

    if (this.path !== requestedPath || !this.isConnected) {
      return;
    }

    const profile = this._selectedProfile;
    const aspectRatio = profile ? profile.Width / profile.Height : 16 / 9;

    this._cropper = new Cropper(img, {
      aspectRatio,
      viewMode: 2,
      zoomable: false,
      restore: false,
      autoCropArea: 1,
      autoCrop: true,
      minCropBoxWidth: 20,
      minCropBoxHeight: 20,
      crop: () => {
        if (!this._cropper) {
          return;
        }
        const data = this._cropper.getData(true);
        this.crop = data;
        this.rotate = data.rotate || 0;
      },
      ready: () => {
        this.loading = false;
        this._cropperReady = true;
        if (this._cropper) {
          if (this._presetCrop) {
            this._cropper.setData(this._presetCrop);
            this._presetCrop = null;
          }
          const data = this._cropper.getData(true);
          if (!data.width || !data.height) {
            this._cropper.reset();
          }
          if (this.renameOnly) {
            this._cropper.disable();
          }
        }
      },
    });
  }

  _previewFrame(frame) {
    if (!this._cropper || !this._cropperReady || !this.path) {
      return;
    }
    if (frame === undefined || frame === null || Number.isNaN(frame)) {
      return;
    }
    if (this._frameDebounce) {
      clearTimeout(this._frameDebounce);
    }
    this._frameDebounce = setTimeout(() => {
      if (this._cropper && this.path) {
        this._cropper.replace(imageUrl(this.path, { index: frame }), true);
      }
    }, 120);
  }

  _onStartFrameChange(val) {
    const n = Math.max(0, Math.min(this._lastFrame, parseInt(val, 10) || 0));
    this.startFrame = n;
    this._previewFrame(n);
  }

  _onEndFrameChange(val) {
    const n = Math.max(0, Math.min(this._lastFrame, parseInt(val, 10) || 0));
    this.endFrame = n;
    this._previewFrame(n);
  }

  _onProfileChange(e) {
    if (!e.target.value) {
      return;
    }
    this.profileName = e.target.value;
    const profile = this._selectedProfile;
    if (this._cropper && profile) {
      this._cropper.setAspectRatio(profile.Width / profile.Height);
    }
  }

  _onRenameOnlyChange(e) {
    this.renameOnly = e.target.checked;
    if (this._cropper) {
      if (this.renameOnly) {
        this._cropper.disable();
      } else {
        this._cropper.enable();
      }
    }
  }

  _onCropFieldChange(param, rawValue) {
    if (!this._cropper) {
      return;
    }
    const val = parseInt(rawValue, 10);
    if (Number.isNaN(val)) {
      return;
    }
    const data = this._cropper.getData();
    data[param] = val;
    this._cropper.setData(data);
  }

  _onSetSize() {
    const profile = this._selectedProfile;
    if (!this._cropper || !profile) {
      return;
    }
    this._cropper.setData({
      width: profile.Width,
      height: profile.Height,
    });
  }

  async _onSubmit() {
    const profile = this._selectedProfile;
    if (!profile) {
      this.error = 'Output profile is not loaded yet.';
      return;
    }

    const config = {
      Path: this.path,
      X: this.crop.x || 0,
      Y: this.crop.y || 0,
      Width: this.crop.width || 0,
      Height: this.crop.height || 0,
      Rotate: this.crop.rotate || 0,
      OutputName: this.filename || '',
      FrameRate: parseInt(this.fps, 10) || 60,
      StartFrame: this.startFrame,
      EndFrame: this.endFrame,
      Skip: this.skipEnabled ? parseInt(this.skip, 10) || 0 : 0,
      Stack: this.stack,
      StackWindow: this.stackAll ? 0 : parseInt(this.stackWindow, 10) || 0,
      StackSkipCount: this.stackSkip ? parseInt(this.stackSkipCount, 10) || 0 : 0,
      StackMode: this.stackMode,
      OutputProfileName: profile.Name,
      RenameOnly: this.renameOnly,
    };

    if (this.profileCPU) {
      config.ProfileCPU = true;
    }
    if (this.profileMem) {
      config.ProfileMem = true;
    }

    this.submitting = true;
    this.error = '';
    try {
      await submitConvert(config);
      recordRecentTimelapse(this.path);
      saveLastJobConfig({
        ...config,
        SkipEnabled: this.skipEnabled,
        StackAll: this.stackAll,
        StackSkip: this.stackSkip,
      });
      this._destroyCropper();
      this.dispatchEvent(
        new CustomEvent('toast', {
          detail: 'Job successfully queued.',
          bubbles: true,
          composed: true,
        })
      );
      navigate('queue');
    } catch (err) {
      this.error = err.message || 'Job creation failed.';
      this.dispatchEvent(
        new CustomEvent('toast', {
          detail: 'Job creation failed.',
          bubbles: true,
          composed: true,
        })
      );
    } finally {
      this.submitting = false;
    }
  }

  static styles = [
    unsafeCSS(cropperCss),
    sharedStyles,
    css`
      /* Override Cropper.js handle styles for crisp uniform handles across desktop & mobile */
      .cropper-point {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background-color: var(--md-sys-color-primary);
        border: 2px solid #ffffff;
        opacity: 1;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
      }

      .cropper-point.point-e,
      .cropper-point.point-w {
        margin-top: -5px;
      }

      .cropper-point.point-n,
      .cropper-point.point-s {
        margin-left: -5px;
      }

      .cropper-point.point-ne {
        right: -5px;
        top: -5px;
      }

      .cropper-point.point-nw {
        left: -5px;
        top: -5px;
      }

      .cropper-point.point-sw {
        bottom: -5px;
        left: -5px;
      }

      .cropper-point.point-se {
        bottom: -5px !important;
        right: -5px !important;
        width: 10px !important;
        height: 10px !important;
        opacity: 1 !important;
      }

      .cropper-point.point-se::before {
        display: none;
      }

      .form-section {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      md-divider {
        margin: 24px 0;
      }

      .sidebar-card md-divider {
        margin: 0;
      }

      .field-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 16px;
        align-items: start;
      }

      .filename-field {
        width: 100%;
      }

      md-outlined-select {
        width: 100%;
      }

      .checkbox-row {
        display: inline-flex;
        align-items: flex-start;
        gap: 12px;
        cursor: pointer;
        user-select: none;
      }

      .checkbox-row.centered {
        align-items: center;
      }

      .checkbox-row md-checkbox {
        margin-top: 2px;
        flex-shrink: 0;
      }

      .checkbox-row.centered md-checkbox {
        margin-top: 0;
      }

      .checkbox-title {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        line-height: 20px;
      }

      .checkbox-help {
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
        margin-top: 2px;
      }

      .slider-row {
        display: flex;
        align-items: center;
        gap: 14px;
      }

      .slider-label {
        width: 88px;
        flex-shrink: 0;
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
      }

      .slider-row md-slider {
        flex: 1;
        min-width: 140px;
      }

      .frame-number-field {
        width: 104px;
        flex-shrink: 0;
        --md-outlined-text-field-top-space: 10px;
        --md-outlined-text-field-bottom-space: 10px;
      }

      @container page (max-width: 560px) {
        .slider-row {
          flex-wrap: wrap;
        }
        .slider-label {
          width: 100%;
        }
      }

      .subpanel {
        margin-left: 8px;
        padding: 4px 0 4px 20px;
        border-left: 2px solid var(--md-sys-color-outline-variant);
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      .subpanel-group {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .inline-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 16px 20px;
        padding-top: 2px;
      }

      .compact-number {
        width: 172px;
      }

      .blend-select {
        width: 100%;
        padding-top: 2px;
      }

      .crop-stage {
        position: relative;
        padding: 8px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        overflow: hidden;
        background-color: #16181c;
      }

      .crop-stage.is-loading {
        min-height: 260px;
      }

      .cropper-source {
        display: block;
        width: 100%;
        height: auto;
        max-width: 100%;
      }

      .crop-loading {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 12px;
        background-color: rgba(22, 24, 28, 0.72);
        color: #ffffff;
        z-index: 10;
      }

      .below-crop {
        display: flex;
        flex-direction: column;
        gap: 12px;
        margin-top: 4px;
      }

      .crop-controls-grid {
        display: grid;
        grid-template-columns: repeat(5, minmax(84px, 1fr));
        gap: 10px;
      }

      .crop-controls-grid md-outlined-text-field {
        width: 100%;
        min-width: 0;
      }

      .below-crop-actions {
        display: flex;
        justify-content: flex-end;
      }

      @container page (max-width: 580px) {
        .crop-controls-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .crop-controls-grid .rotate-field {
          grid-column: 1 / -1;
        }

        .below-crop-actions md-outlined-button {
          width: 100%;
        }
      }

      .advanced-options-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding-top: 12px;
      }

      /* Sticky Right Job Summary Sidebar */
      .summary-header {
        display: flex;
        align-items: center;
        gap: 10px;
      }

      .summary-header tq-icon {
        --tq-icon-size: 20px;
        color: var(--md-sys-color-primary);
      }

      .summary-rows {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .summary-row {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .summary-row-label {
        font-size: 11px;
        font-weight: 500;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .summary-row-value {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        overflow-wrap: anywhere;
      }

      .summary-row-sub {
        font-size: 12px;
        line-height: 17px;
        color: var(--md-sys-color-on-surface-variant);
        overflow-wrap: anywhere;
      }

      .summary-row-sub.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      }

      .summary-row-value.muted {
        color: var(--md-sys-color-on-surface-variant);
        font-weight: 400;
        font-style: italic;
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
    `,
  ];

  render() {
    if (!this.path) {
      return html`
        <div class="page">
          <div class="card">
            <div class="empty-state">
              <tq-icon name="photo_library"></tq-icon>
              <div class="empty-state-title">No timelapse selected</div>
              <p class="supporting-text">Select one or more image sequences from the browser first.</p>
              <md-filled-button @click="${() => navigate('browse')}">
                Browse Timelapses
              </md-filled-button>
            </div>
          </div>
        </div>
      `;
    }

    const profile = this._selectedProfile;
    const maxStackSkip = Math.max(1, Math.min(this.stackWindow || 1, this._maxStackWindow));
    const outputFileDisplay = this.filename
      ? `${this.filename}${this.renameOnly ? '000000.jpg' : '.mp4'}`
      : '';
    const fullOutputPath =
      this.filename && this.timelapse
        ? `${this.timelapse.OutputPath}${outputFileDisplay}`
        : '';

    return html`
      <div class="page-with-sidebar">
        <div class="card">
          <div class="card-header">
            <div class="card-title-group">
              <span class="step-badge">2</span>
              <div>
                <h1>Configure Timelapse Job</h1>
                <p class="subtitle">Set output format, trim frame range, and choose the crop region.</p>
              </div>
            </div>
          </div>

          <!-- Output Settings -->
          <div class="form-section">
            <h2>Output Settings</h2>

            <md-outlined-text-field
              id="output-filename"
              class="filename-field"
              label="Output Filename"
              .value="${this.filename}"
              suffix-text="${this.renameOnly ? '000000.jpg' : '.mp4'}"
              supporting-text="Letters, numbers, spaces, hyphens, and underscores."
              ?error="${this._filenameInvalid}"
              error-text="Not a valid filename"
              @input="${(e) => { this.filename = e.target.value; }}"
            ></md-outlined-text-field>

            ${!this.renameOnly
              ? html`
                  <div class="field-grid">
                    ${this.profiles.length > 0
                      ? html`
                          <md-outlined-select
                            id="profile-select"
                            label="Output Resolution"
                            supporting-text="Larger resolutions are useful for panning and scaling in post."
                            .value="${this.profileName}"
                            @change="${this._onProfileChange}"
                          >
                            ${this.profiles.map(
                              (p) => html`
                                <md-select-option
                                  value="${p.Name}"
                                  ?selected="${p.Name === this.profileName}"
                                >
                                  <div slot="headline">${formatProfileName(p.Name)}</div>
                                </md-select-option>
                              `
                            )}
                          </md-outlined-select>
                        `
                      : html`
                          <md-outlined-text-field
                            label="Output Resolution"
                            value="Loading…"
                            disabled
                          ></md-outlined-text-field>
                        `}

                    <md-outlined-select
                      label="Output Framerate"
                      supporting-text="60 fps for smooth motion; 30 fps to extend duration."
                      .value="${this.fps}"
                      @change="${(e) => { this.fps = e.target.value; }}"
                    >
                      <md-select-option value="30" ?selected="${this.fps === '30'}">
                        <div slot="headline">30 fps</div>
                      </md-select-option>
                      <md-select-option value="60" ?selected="${this.fps === '60'}">
                        <div slot="headline">60 fps</div>
                      </md-select-option>
                    </md-outlined-select>
                  </div>
                `
              : ''}

            <label class="checkbox-row">
              <md-checkbox
                .checked="${this.renameOnly}"
                @change="${this._onRenameOnlyChange}"
              ></md-checkbox>
              <div>
                <div class="checkbox-title">Rename Image Sequence Only</div>
                <div class="checkbox-help">
                  Renames frames starting at 0 without generating an MP4 video (useful for Photoshop import).
                </div>
              </div>
            </label>
          </div>

          <md-divider></md-divider>

          <!-- Frame Range & Speed -->
          <div class="form-section">
            <div>
              <h2>Frame Range &amp; Speed</h2>
              <p class="supporting-text">
                Adjust start and end frames to trim the sequence. Dragging updates the preview below.
              </p>
            </div>

            <div class="slider-row">
              <span class="slider-label">Start Frame</span>
              <md-slider
                min="0"
                max="${this._lastFrame}"
                step="1"
                labeled
                .value="${this.startFrame}"
                @input="${(e) => this._onStartFrameChange(e.target.value)}"
              ></md-slider>
              <md-outlined-text-field
                class="frame-number-field"
                type="number"
                aria-label="Start Frame"
                min="0"
                max="${this._lastFrame}"
                .value="${String(this.startFrame)}"
                @change="${(e) => this._onStartFrameChange(e.target.value)}"
              ></md-outlined-text-field>
            </div>

            <div class="slider-row">
              <span class="slider-label">End Frame</span>
              <md-slider
                min="0"
                max="${this._lastFrame}"
                step="1"
                labeled
                .value="${this.endFrame}"
                @input="${(e) => this._onEndFrameChange(e.target.value)}"
              ></md-slider>
              <md-outlined-text-field
                class="frame-number-field"
                type="number"
                aria-label="End Frame"
                min="0"
                max="${this._lastFrame}"
                .value="${String(this.endFrame)}"
                @change="${(e) => this._onEndFrameChange(e.target.value)}"
              ></md-outlined-text-field>
            </div>

            ${!this.renameOnly
              ? html`
                  <label class="checkbox-row">
                    <md-checkbox
                      .checked="${this.skipEnabled}"
                      @change="${(e) => { this.skipEnabled = e.target.checked; }}"
                    ></md-checkbox>
                    <div>
                      <div class="checkbox-title">Speed Up with Frame Skip</div>
                      <div class="checkbox-help">
                        Keep every Nth frame to accelerate the timelapse (for example, 2 makes it twice as fast).
                      </div>
                    </div>
                  </label>

                  ${this.skipEnabled
                    ? html`
                        <div class="subpanel">
                          <md-outlined-text-field
                            class="compact-number"
                            label="Skip Count"
                            type="number"
                            min="2"
                            max="${this._lastFrame}"
                            .value="${String(this.skip)}"
                            @input="${(e) => { this.skip = parseInt(e.target.value, 10) || 2; }}"
                          ></md-outlined-text-field>
                        </div>
                      `
                    : ''}
                `
              : ''}
          </div>

          <md-divider></md-divider>

          <!-- Image Region & Crop -->
          <div class="form-section">
            <div>
              <h2>${this.renameOnly ? 'Image Preview' : 'Select Image Region'}</h2>
              <p class="supporting-text">
                ${this.renameOnly
                  ? 'Previewing source frame (cropping is disabled in rename-only mode).'
                  : 'Drag the frame handles or enter exact coordinates below.'}
              </p>
            </div>

            <div class="crop-stage ${this.loading ? 'is-loading' : ''}">
              ${this.loading
                ? html`
                    <div class="crop-loading">
                      <md-circular-progress indeterminate></md-circular-progress>
                      <span>Loading preview frame…</span>
                    </div>
                  `
                : ''}
              <div id="container"></div>
            </div>

            ${!this.renameOnly
              ? html`
                  <div class="below-crop">
                    <div class="crop-controls-grid">
                      <md-outlined-text-field
                        label="X"
                        type="number"
                        min="0"
                        .value="${String(this.crop.x ?? 0)}"
                        @change="${(e) => this._onCropFieldChange('x', e.target.value)}"
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label="Y"
                        type="number"
                        min="0"
                        .value="${String(this.crop.y ?? 0)}"
                        @change="${(e) => this._onCropFieldChange('y', e.target.value)}"
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label="Width"
                        type="number"
                        min="0"
                        .value="${String(this.crop.width ?? 0)}"
                        @change="${(e) => this._onCropFieldChange('width', e.target.value)}"
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label="Height"
                        type="number"
                        min="0"
                        .value="${String(this.crop.height ?? 0)}"
                        @change="${(e) => this._onCropFieldChange('height', e.target.value)}"
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        class="rotate-field"
                        label="Rotate (°)"
                        type="number"
                        min="-180"
                        max="180"
                        .value="${String(this.rotate ?? 0)}"
                        @change="${(e) => this._onCropFieldChange('rotate', e.target.value)}"
                      ></md-outlined-text-field>
                    </div>

                    ${profile
                      ? html`
                          <div class="below-crop-actions">
                            <md-outlined-button @click="${this._onSetSize}">
                              <tq-icon slot="icon" name="aspect_ratio"></tq-icon>
                              Set Region to ${profile.Width} × ${profile.Height}
                            </md-outlined-button>
                          </div>
                        `
                      : ''}
                  </div>
                `
              : ''}
          </div>

          ${!this.renameOnly
            ? html`
                <md-divider></md-divider>

                <!-- Photo Stacking -->
                <div class="form-section">
                  <label class="checkbox-row">
                    <md-checkbox
                      id="stack-checkbox"
                      .checked="${this.stack}"
                      @change="${(e) => { this.stack = e.target.checked; }}"
                    ></md-checkbox>
                    <div>
                      <div class="checkbox-title">Photo Stacking</div>
                      <div class="checkbox-help">
                        Blend trailing frames together for star trails, clouds, or light streaks.
                      </div>
                    </div>
                  </label>

                  ${this.stack
                    ? html`
                        <div class="subpanel">
                          <div class="subpanel-group">
                            <p class="supporting-text">
                              Frames to stack controls tail length (60 equals 1 second at 60 fps). Larger windows take longer to process.
                            </p>
                            <div class="inline-controls">
                              <md-outlined-text-field
                                class="compact-number"
                                label="Frames to Stack"
                                type="number"
                                min="1"
                                max="${this._maxStackWindow}"
                                .value="${String(this.stackWindow)}"
                                ?disabled="${this.stackAll}"
                                ?error="${this._stackWindowInvalid}"
                                error-text="Max ${this._maxStackWindow} for current range"
                                @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 1; }}"
                              ></md-outlined-text-field>

                              <label class="checkbox-row centered">
                                <md-checkbox
                                  .checked="${this.stackAll}"
                                  @change="${(e) => { this.stackAll = e.target.checked; }}"
                                ></md-checkbox>
                                <span class="checkbox-title">Stack All</span>
                              </label>
                            </div>
                          </div>

                          <div class="subpanel-group">
                            <p class="supporting-text">
                              Skip frames inside the stacking window to make gaps between trailed objects more pronounced.
                            </p>
                            <div class="inline-controls">
                              <md-outlined-text-field
                                class="compact-number"
                                label="Frame Skip"
                                type="number"
                                min="1"
                                max="${maxStackSkip}"
                                .value="${String(this.stackSkipCount)}"
                                ?disabled="${!this.stackSkip || this.stackAll}"
                                @input="${(e) => { this.stackSkipCount = parseInt(e.target.value, 10) || 1; }}"
                              ></md-outlined-text-field>

                              <label class="checkbox-row centered">
                                <md-checkbox
                                  .checked="${this.stackSkip}"
                                  ?disabled="${this.stackAll}"
                                  @change="${(e) => { this.stackSkip = e.target.checked; }}"
                                ></md-checkbox>
                                <span class="checkbox-title">Stack Frame Skip</span>
                              </label>
                            </div>
                          </div>

                          <div class="subpanel-group">
                            <md-outlined-select
                              class="blend-select"
                              label="Blending Mode"
                              supporting-text="Lighten highlights bright trails (stars, lights); Darken preserves dark motion."
                              .value="${this.stackMode}"
                              @change="${(e) => { this.stackMode = e.target.value; }}"
                            >
                              <md-select-option value="lighten" ?selected="${this.stackMode === 'lighten'}">
                                <div slot="headline">Lighten</div>
                              </md-select-option>
                              <md-select-option value="darken" ?selected="${this.stackMode === 'darken'}">
                                <div slot="headline">Darken</div>
                              </md-select-option>
                            </md-outlined-select>
                          </div>
                        </div>
                      `
                    : ''}
                </div>
              `
            : ''}

          <md-divider></md-divider>

          <!-- Collapsed Advanced Options -->
          <tq-collapsible
            id="advanced-options"
            label="Advanced Options"
            supporting-text="CPU and memory profiling for performance debugging."
            icon="tune"
          >
            <div class="advanced-options-list">
              <label class="checkbox-row">
                <md-checkbox
                  id="profilecpu"
                  .checked="${this.profileCPU}"
                  @change="${(e) => { this.profileCPU = e.target.checked; }}"
                ></md-checkbox>
                <div>
                  <div class="checkbox-title">CPU Profiling</div>
                  <div class="checkbox-help">Capture a Go CPU pprof profile during encoding.</div>
                </div>
              </label>

              <label class="checkbox-row">
                <md-checkbox
                  id="profilemem"
                  .checked="${this.profileMem}"
                  @change="${(e) => { this.profileMem = e.target.checked; }}"
                ></md-checkbox>
                <div>
                  <div class="checkbox-title">Memory Profiling</div>
                  <div class="checkbox-help">Capture a Go heap memory profile during encoding.</div>
                </div>
              </label>
            </div>
          </tq-collapsible>
        </div>

        <!-- Sticky Right Job Summary & Confirm Sidebar (Input -> Output flow) -->
        <aside class="card sidebar-card" aria-label="Job summary">
          <div class="summary-header">
            <tq-icon name="${this.renameOnly ? 'photo_library' : 'movie'}"></tq-icon>
            <h2>Job Summary</h2>
          </div>

          <md-divider></md-divider>

          <div class="summary-rows">
            <div class="summary-row">
              <span class="summary-row-label">Input</span>
              <span class="summary-row-sub mono">${this.path}</span>
              ${this.timelapse
                ? html`
                    <span class="summary-row-sub">
                      ${this.timelapse.Count} source frames · Using ${this.startFrame} – ${this.endFrame}${this.skipEnabled && !this.renameOnly ? ` (skip ${this.skip}×)` : ''}
                    </span>
                  `
                : html`<span class="summary-row-sub">Loading…</span>`}
            </div>

            <md-divider></md-divider>

            <div class="summary-row">
              <span class="summary-row-label">Output File</span>
              ${outputFileDisplay
                ? html`
                    <span class="summary-row-value">${outputFileDisplay}</span>
                    ${fullOutputPath
                      ? html`<span class="summary-row-sub mono">${fullOutputPath}</span>`
                      : ''}
                  `
                : html`<span class="summary-row-value muted">Enter a filename</span>`}
            </div>

            <div class="summary-row">
              <span class="summary-row-label">Format</span>
              <span class="summary-row-value">
                ${this.renameOnly
                  ? 'Image Sequence (Rename)'
                  : profile
                    ? `${formatProfileName(profile.Name)} · ${this.fps} fps`
                    : 'MP4'}
              </span>
            </div>

            <div class="summary-row">
              <span class="summary-row-label">Output Length</span>
              <span class="summary-row-value">
                ${this.timelapse
                  ? `${this._outputFrames} frames · ${this._outputDuration}`
                  : 'Loading…'}
              </span>
            </div>

            ${!this.renameOnly && this.crop.width > 0
              ? html`
                  <div class="summary-row">
                    <span class="summary-row-label">Crop Region</span>
                    <span class="summary-row-value">${this.crop.width} × ${this.crop.height}</span>
                    <span class="summary-row-sub">
                      Origin (${this.crop.x}, ${this.crop.y})${this.rotate ? ` · Rotate ${this.rotate}°` : ''}
                    </span>
                  </div>
                `
              : ''}

            ${this.stack && !this.renameOnly
              ? html`
                  <div class="summary-row">
                    <span class="summary-row-label">Photo Stacking</span>
                    <span class="summary-row-value">
                      ${this.stackAll ? 'Stack all' : `${this.stackWindow} frames`} · ${this.stackMode === 'darken' ? 'Darken' : 'Lighten'}
                    </span>
                    ${this.stackSkip && !this.stackAll
                      ? html`<span class="summary-row-sub">Stack frame skip: ${this.stackSkipCount}</span>`
                      : ''}
                  </div>
                `
              : ''}

            ${this.profileCPU || this.profileMem
              ? html`
                  <div class="summary-row">
                    <span class="summary-row-label">Profiling</span>
                    <span class="summary-row-sub">
                      ${[this.profileCPU && 'CPU', this.profileMem && 'Memory'].filter(Boolean).join(' + ')} enabled
                    </span>
                  </div>
                `
              : ''}
          </div>

          <md-divider></md-divider>

          ${this.error
            ? html`
                <div class="error-banner" role="alert">
                  <tq-icon name="error"></tq-icon>
                  <span>${this.error}</span>
                </div>
              `
            : ''}

          <div class="sidebar-actions">
            <md-filled-button
              id="add-button"
              ?disabled="${this.submitting || this._filenameInvalid}"
              @click="${this._onSubmit}"
            >
              <tq-icon slot="icon" name="playlist_add"></tq-icon>
              ${this.submitting ? 'Adding to Queue…' : 'Add Timelapse Job'}
            </md-filled-button>

            <md-text-button @click="${() => navigate('browse')}">
              <tq-icon slot="icon" name="arrow_back"></tq-icon>
              Back to Browse
            </md-text-button>
          </div>
        </aside>
      </div>
    `;
  }
}

customElements.define('tq-setup', Setup);
