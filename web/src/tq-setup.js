import { LitElement, html, css, unsafeCSS } from 'lit';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/checkbox/checkbox.js';
import '@material/web/divider/divider.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/progress/circular-progress.js';
import '@material/web/progress/linear-progress.js';
import '@material/web/select/outlined-select.js';
import '@material/web/select/select-option.js';
import '@material/web/slider/slider.js';
import '@material/web/textfield/outlined-text-field.js';
import Cropper from 'cropperjs';
import cropperCss from 'cropperjs/dist/cropper.css?inline';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import './components/tq-collapsible.js';
import './components/tq-effects-guide.js';
import './components/tq-folder-picker.js';
import { fetchProfiles, fetchTimelapse, fetchQueue, fetchDirectory, submitConvert, fetchEffectPreview, imageUrl } from './api.js';
import {
  formatDuration,
  formatProfileName,
  formatTimestamp,
  formatInterval,
  formatVideoResolution,
} from './format.js';
import {
  STACKING_EFFECTS,
  FALLOFF_OPTIONS,
  ERASER_OPTIONS,
  GLOW_INTENSITY_OPTIONS,
  SLIT_DIRECTION_OPTIONS,
  SLIT_STYLE_OPTIONS,
  CHRONO_COUNT_OPTIONS,
  CHRONO_SENSITIVITY_OPTIONS,
  GLOW_PALETTE_OPTIONS,
  GLOW_BACKDROP_OPTIONS,
  MAX_EFFECT_RAM_MB,
  getEffectById,
  usesWindowQueue,
  extraOutputFramesForEffect,
  estimateEffectMemoryMB,
  formatEffectSummary,
} from './effects.js';
import { recordRecentTimelapse, saveLastJobConfig, getLastJobConfig, getSetupPreset } from './recent.js';
import {
  loadOutputDirPref,
  saveOutputDirPref,
  normalizeApiDir,
  formatDisplayDir,
} from './browser-utils.js';
import {
  FILENAME_RE,
  buildAutoFilename,
  stripAutoSuffixes,
  profileSlug,
} from './filename.js';
import { navigate } from './router.js';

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
    filenameManual: { type: Boolean },
    _filenameCleared: { type: Boolean },
    presetBaseName: { type: String },
    queuedJobOutputs: { type: Array },
    outputDirMode: { type: String },
    outputDir: { type: String },
    outputDirExistingFiles: { type: Array },
    openPathPrefix: { type: String },
    multiDrive: { type: Boolean },
    folderPickerOpen: { type: Boolean },
    fps: { type: String },
    startFrame: { type: Number },
    endFrame: { type: Number },
    skipEnabled: { type: Boolean },
    skip: { type: Number },
    extractMode: { type: String },
    extractIntervalSec: { type: Number },
    deflicker: { type: Boolean },
    stack: { type: Boolean },
    stackWindow: { type: Number },
    stackAll: { type: Boolean },
    stackSkip: { type: Boolean },
    stackSkipCount: { type: Number },
    stackMode: { type: String },
    cometFalloff: { type: Number },
    eraserPersistence: { type: Number },
    glowIntensity: { type: Number },
    slitDirection: { type: Number },
    slitSlices: { type: Number },
    chronoCount: { type: Number },
    chronoSensitivity: { type: Number },
    motionGlowPalette: { type: Number },
    motionGlowBackdrop: { type: Number },
    previewOpen: { type: Boolean },
    previewCompareOriginal: { type: Boolean },
    previewFrame: { type: Number },
    previewLoading: { type: Boolean },
    previewUrl: { type: String },
    previewMeta: { type: Object },
    previewError: { type: String },
    guideOpen: { type: Boolean },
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
    this.filenameManual = false;
    this._filenameCleared = false;
    this.presetBaseName = '';
    this.queuedJobOutputs = [];
    const savedOutPref = loadOutputDirPref();
    this.outputDirMode = savedOutPref.mode;
    this.outputDir = savedOutPref.path;
    this.outputDirExistingFiles = [];
    this.openPathPrefix = '';
    this.multiDrive = false;
    this.folderPickerOpen = false;
    this.fps = '60';
    this.startFrame = 0;
    this.endFrame = 0;
    this.skipEnabled = false;
    this.skip = 2;
    this.extractMode = 'frames';
    this.extractIntervalSec = 1;
    this.deflicker = false;
    this.stack = false;
    this.stackWindow = 60;
    this.stackAll = false;
    this.stackSkip = false;
    this.stackSkipCount = 3;
    this.stackMode = 'lighten';
    this.cometFalloff = 0;
    this.eraserPersistence = 2;
    this.glowIntensity = 2;
    this.slitDirection = 0;
    this.slitSlices = 0;
    this.chronoCount = 5;
    this.chronoSensitivity = 2;
    this.motionGlowPalette = 0;
    this.motionGlowBackdrop = 0;
    this.previewOpen = true;
    this.previewCompareOriginal = false;
    this.previewFrame = -1;
    this.previewLoading = false;
    this.previewUrl = '';
    this.previewMeta = null;
    this.previewError = '';
    this.guideOpen = false;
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
    this._selectOnNextMouseUp = false;
    this._frameDebounce = null;
    this._frameAbort = null;
    this._frameBlobUrl = '';
    this._previewDebounce = null;
    this._previewAbort = null;
    this._hasPresetConfig = false;
    this._presetOutputDirApplied = false;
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
    if (this._frameAbort) {
      this._frameAbort.abort();
      this._frameAbort = null;
    }
    if (this._frameBlobUrl) {
      URL.revokeObjectURL(this._frameBlobUrl);
      this._frameBlobUrl = '';
    }
    this._cancelEffectPreview();
    if (this.previewUrl) {
      URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = '';
    }
  }

  updated(changed) {
    const setupKey = `${this.path}|${this.preset || ''}`;
    if ((changed.has('path') || changed.has('preset')) && this.path && this._focusedKey !== setupKey) {
      this._focusedKey = setupKey;
      this.filename = '';
      this.filenameManual = false;
      this._filenameCleared = false;
      this.presetBaseName = '';
      this._hasPresetConfig = false;
      this._presetOutputDirApplied = false;
      const savedOutPref = loadOutputDirPref();
      this.outputDirMode = savedOutPref.mode;
      this.outputDir = savedOutPref.path;
      this.outputDirExistingFiles = [];
      if (this.preset) {
        this._loadAndApplyPreset();
      }
      this._focusFilename(true);
    }
    if (
      !this.filenameManual &&
      !this._filenameCleared &&
      (changed.has('timelapse') ||
        changed.has('queuedJobOutputs') ||
        changed.has('presetBaseName') ||
        changed.has('outputDirMode') ||
        changed.has('outputDir') ||
        changed.has('outputDirExistingFiles'))
    ) {
      this._reselectAutoFilenameIfFocused();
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
    if (changed.has('stack') || changed.has('stackMode')) {
      this._syncStackSelect();
    }
    if (changed.has('timelapse') || changed.has('extractMode')) {
      this._syncExtractSelect();
    }
    const previewDeps = [
      'stack',
      'renameOnly',
      'timelapse',
      'stackMode',
      'stackWindow',
      'stackAll',
      'stackSkip',
      'stackSkipCount',
      'cometFalloff',
      'eraserPersistence',
      'glowIntensity',
      'slitDirection',
      'slitSlices',
      'chronoCount',
      'chronoSensitivity',
      'motionGlowPalette',
      'motionGlowBackdrop',
      'previewFrame',
      'previewCompareOriginal',
      'startFrame',
      'endFrame',
      'skipEnabled',
      'skip',
      'extractMode',
      'extractIntervalSec',
      'deflicker',
      'crop',
    ];
    if (
      this.previewOpen &&
      this.stack &&
      !this.renameOnly &&
      this.timelapse &&
      this._cropperReady &&
      previewDeps.some((k) => changed.has(k))
    ) {
      const immediate =
        changed.has('stack') ||
        changed.has('renameOnly') ||
        changed.has('previewCompareOriginal') ||
        changed.has('stackMode') ||
        changed.has('extractMode') ||
        changed.has('extractIntervalSec') ||
        changed.has('deflicker') ||
        changed.has('cometFalloff') ||
        changed.has('eraserPersistence') ||
        changed.has('glowIntensity') ||
        changed.has('slitDirection') ||
        changed.has('slitSlices') ||
        changed.has('chronoCount') ||
        changed.has('chronoSensitivity') ||
        changed.has('motionGlowPalette') ||
        changed.has('motionGlowBackdrop');
      this._scheduleEffectPreview(immediate);
    }
  }

  async _loadAndApplyPreset() {
    if (!this.preset) {
      return;
    }
    if (this.preset === 'last') {
      const last = getLastJobConfig();
      if (last && last.Path === this.path) {
        this._applyJobPreset(
          last,
          'Loaded settings from your last timelapse. Filename updates automatically or type a custom name.'
        );
      }
      return;
    }

    const stored = getSetupPreset(this.preset);
    if (stored && stored.Path === this.path) {
      const label = stored.OutputName ? `"${stored.OutputName}"` : 'selected job';
      this._applyJobPreset(
        stored,
        `Loaded settings from ${label}. Filename updates automatically or type a custom name.`
      );
      return;
    }

    // Fallback: if preset is "job-<ID>" and sessionStorage wasn't populated (e.g. copied link / new tab),
    // look up the job configuration directly from the live queue API.
    const match = /^job-(\d+)$/.exec(this.preset);
    if (!match) {
      return;
    }
    const targetId = parseInt(match[1], 10);
    const requestedKey = `${this.path}|${this.preset}`;
    try {
      const data = await fetchQueue();
      if (`${this.path}|${this.preset}` !== requestedKey || !this.isConnected) {
        return;
      }
      const job = (data?.Queue || []).find((j) => j.ID === targetId);
      const cfg = job?.Config;
      if (cfg && cfg.Path === this.path) {
        const label = cfg.OutputName ? `"${cfg.OutputName}"` : `job #${targetId}`;
        this._applyJobPreset(
          cfg,
          `Loaded settings from ${label}. Filename updates automatically or type a custom name.`
        );
        this._focusFilename(true);
      }
    } catch {
      // Ignore fallback lookup errors; user still has normal setup controls.
    }
  }

  _applyJobPreset(cfg, toastMsg) {
    if (!cfg || cfg.Path !== this.path) {
      return;
    }
    this._hasPresetConfig = true;
    const knownProfileSlugs = this.profiles.map((p) => profileSlug(p.Name)).filter(Boolean);
    this.presetBaseName = stripAutoSuffixes(cfg.OutputName || '', {
      knownProfileSlugs,
      renameOnly: Boolean(cfg.RenameOnly),
    });
    this.filename = '';
    this.filenameManual = false;
    this._filenameCleared = false;
    if (cfg.OutputProfileName) {
      this.profileName = cfg.OutputProfileName;
    }
    if (cfg.FrameRate) {
      this.fps = String(cfg.FrameRate);
    }
    this.renameOnly = Boolean(cfg.RenameOnly);
    if (!this.renameOnly && typeof cfg.OutputDir === 'string' && cfg.OutputDir.trim()) {
      this.outputDirMode = 'custom';
      this.outputDir = normalizeApiDir(cfg.OutputDir);
      this._presetOutputDirApplied = true;
      this._verifyCustomOutputDir(this.outputDir, { clearStickyOnMissing: false });
    } else if (cfg.RenameOnly) {
      this._presetOutputDirApplied = false;
    }
    if (Number(cfg.ExtractIntervalSec) > 0) {
      this.extractMode = 'time';
      this.extractIntervalSec = Number(cfg.ExtractIntervalSec);
      this.skipEnabled = false;
      this.skip = 2;
    } else {
      this.extractMode = 'frames';
      this.skipEnabled = Boolean(cfg.SkipEnabled ?? cfg.Skip > 1);
      this.skip = cfg.Skip > 1 ? cfg.Skip : 2;
    }
    this.deflicker = Boolean(cfg.Deflicker);
    this.stack = Boolean(cfg.Stack);
    const mode = cfg.StackMode || 'lighten';
    const isWindowMode = usesWindowQueue(mode);
    this.stackMode = mode;
    this.stackAll = Boolean(cfg.StackAll ?? (cfg.Stack && isWindowMode && cfg.StackWindow === 0));
    if (cfg.StackWindow > 0) {
      this.stackWindow = cfg.StackWindow;
    }
    this.stackSkip = Boolean(cfg.StackSkip ?? (isWindowMode && cfg.StackSkipCount > 0));
    if (cfg.StackSkipCount > 0) {
      this.stackSkipCount = cfg.StackSkipCount;
    }
    if (cfg.EffectParams) {
      if (Number.isFinite(cfg.EffectParams.falloff)) {
        this.cometFalloff = cfg.EffectParams.falloff;
      }
      if (Number.isFinite(cfg.EffectParams.persistence)) {
        this.eraserPersistence = cfg.EffectParams.persistence;
      }
      if (Number.isFinite(cfg.EffectParams.intensity)) {
        this.glowIntensity = cfg.EffectParams.intensity;
      }
      if (Number.isFinite(cfg.EffectParams.direction)) {
        this.slitDirection = cfg.EffectParams.direction;
      }
      if (Number.isFinite(cfg.EffectParams.slices)) {
        this.slitSlices = cfg.EffectParams.slices;
      }
      if (Number.isFinite(cfg.EffectParams.echo_count)) {
        this.chronoCount = cfg.EffectParams.echo_count;
      }
      if (Number.isFinite(cfg.EffectParams.sensitivity)) {
        this.chronoSensitivity = cfg.EffectParams.sensitivity;
      }
      if (Number.isFinite(cfg.EffectParams.palette)) {
        this.motionGlowPalette = cfg.EffectParams.palette;
      }
      if (Number.isFinite(cfg.EffectParams.backdrop)) {
        this.motionGlowBackdrop = cfg.EffectParams.backdrop;
      }
    }
    this.profileCPU = Boolean(cfg.ProfileCPU);
    this.profileMem = Boolean(cfg.ProfileMem);

    const frameRange = {
      start: Number.isFinite(cfg.StartFrame) ? cfg.StartFrame : 0,
      end: Number.isFinite(cfg.EndFrame) ? cfg.EndFrame : null,
    };
    if (this.timelapse) {
      const lastIdx = this.timelapse.Count > 0 ? this.timelapse.Count - 1 : 0;
      const s = Math.max(0, Math.min(lastIdx, frameRange.start));
      const e = frameRange.end !== null ? Math.max(s, Math.min(lastIdx, frameRange.end)) : lastIdx;
      this.startFrame = s;
      this.endFrame = e;
      this._presetFrameRange = null;
    } else {
      this._presetFrameRange = frameRange;
    }

    if (cfg.Width > 0 && cfg.Height > 0) {
      const cropData = {
        x: cfg.X || 0,
        y: cfg.Y || 0,
        width: cfg.Width,
        height: cfg.Height,
        rotate: cfg.Rotate || 0,
      };
      if (this._cropper && this._cropperReady) {
        const profile = this._selectedProfile;
        if (profile) {
          this._cropper.setAspectRatio(profile.Width > 0 && profile.Height > 0 ? profile.Width / profile.Height : NaN);
        }
        this._cropper.setData(cropData);
        if (this.renameOnly) {
          this._cropper.disable();
        } else {
          this._cropper.enable();
        }
        this._presetCrop = null;
      } else {
        this._presetCrop = cropData;
      }
    }

    if (this.profileCPU || this.profileMem) {
      this.updateComplete.then(() => {
        const adv = this.renderRoot.querySelector('#advanced-options');
        if (adv) {
          adv.open = true;
        }
      });
    }

    if (toastMsg) {
      this.dispatchEvent(
        new CustomEvent('toast', {
          detail: toastMsg,
          bubbles: true,
          composed: true,
        })
      );
    }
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

  async _reselectAutoFilenameIfFocused() {
    await this.updateComplete;
    const field = this.renderRoot.querySelector('#output-filename');
    if (!field || this.renderRoot.activeElement !== field) {
      return;
    }
    await field.updateComplete;
    const input = field.renderRoot?.querySelector('input');
    if (input && input.value) {
      input.select();
    }
  }

  _onFilenameFocus(e) {
    if (this.filenameManual || this._filenameCleared) {
      return;
    }
    const field = e.currentTarget;
    this._selectOnNextMouseUp = true;
    requestAnimationFrame(() => {
      const input = field?.renderRoot?.querySelector('input');
      if (input && input.value && !this.filenameManual && !this._filenameCleared) {
        input.select();
      }
    });
  }

  _onFilenameMouseUp(e) {
    if (!this._selectOnNextMouseUp) {
      return;
    }
    this._selectOnNextMouseUp = false;
    if (this.filenameManual || this._filenameCleared) {
      return;
    }
    const field = e.currentTarget;
    const input = field?.renderRoot?.querySelector('input');
    if (input && input.value) {
      e.preventDefault();
      input.select();
    }
  }

  _onFilenameInput(e) {
    const val = e.target.value;
    this._selectOnNextMouseUp = false;
    if (val === '') {
      this.filename = '';
      this.filenameManual = false;
      this._filenameCleared = true;
      return;
    }
    this._filenameCleared = false;
    this.filename = val;
    this.filenameManual = true;
  }

  _onFilenameBlur() {
    this._selectOnNextMouseUp = false;
    if (this._filenameCleared || (this.filenameManual && !this.filename.trim())) {
      this._filenameCleared = false;
      this.filenameManual = false;
      this.filename = '';
    }
  }

  _resetToAutoFilename() {
    this.filenameManual = false;
    this._filenameCleared = false;
    this.filename = '';
    this._focusFilename(true);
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

  async _syncExtractSelect() {
    if (!this._isVideo) {
      return;
    }
    await this.updateComplete;
    const select = this.renderRoot.querySelector('#extract-unit-select');
    if (select && select.value !== this.extractMode) {
      select.select(this.extractMode);
    }
  }

  async _syncStackSelect() {
    if (!this.stack) {
      return;
    }
    await this.updateComplete;
    const select = this.renderRoot.querySelector('#effect-mode-select');
    if (select) {
      if (select.value !== this.stackMode) {
        select.select(this.stackMode);
      }
      await select.updateComplete;
      const menu = select.shadowRoot?.querySelector('md-menu');
      if (menu) {
        menu.yOffset = 10;
        const menuEl = menu.shadowRoot?.querySelector('.menu');
        if (menuEl) {
          menuEl.style.maxHeight = 'min(360px, 52vh)';
        }
      }
    }
  }

  get _selectedEffect() {
    return getEffectById(this.stackMode);
  }

  _effectParamsObject() {
    const kind = this._selectedEffect.controlKind;
    switch (kind) {
      case 'comet':
        return { falloff: this.cometFalloff };
      case 'crowd_eraser':
        return { persistence: this.eraserPersistence };
      case 'additive_glow':
        return { intensity: this.glowIntensity };
      case 'slit_scan':
        return { direction: this.slitDirection, slices: this.slitSlices };
      case 'chrono_echo':
        return { echo_count: this.chronoCount, sensitivity: this.chronoSensitivity };
      case 'motion_glow':
        return { palette: this.motionGlowPalette, backdrop: this.motionGlowBackdrop };
      default:
        return undefined;
    }
  }

  _onSelectStackMode(mode) {
    if (!mode) {
      return;
    }
    const prevKind = this._selectedEffect.controlKind;
    const nextEff = getEffectById(mode);
    this.stackMode = nextEff.id;
    // Gently pick a sensible default window whenever switching to a different effect family.
    if (nextEff.controlKind !== prevKind) {
      if (nextEff.controlKind === 'chromatic_echo') {
        this.stackWindow = Math.min(nextEff.defaultWindow, this._maxChromaticOffset);
      } else if (nextEff.controlKind === 'window_queue') {
        this.stackWindow = Math.min(nextEff.defaultWindow, Math.max(1, this._maxStackWindow));
      } else if (nextEff.controlKind !== 'crowd_eraser') {
        this.stackWindow = Math.min(nextEff.defaultWindow, Math.max(2, this._maxStackWindow));
      }
    }
  }

  _defaultPreviewFrame() {
    const span = Math.max(0, this.endFrame - this.startFrame);
    if (span === 0) {
      return this.startFrame;
    }
    const targetOffset = Math.min(span, Math.max(12, Math.floor(span / 2)));
    return this.startFrame + targetOffset;
  }

  _revealElement(selector) {
    this.updateComplete.then(() => {
      requestAnimationFrame(() => {
        const el = this.renderRoot.querySelector(selector);
        if (!el) {
          return;
        }
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const block = el.offsetHeight > window.innerHeight - 108 ? 'start' : 'nearest';
        el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block });
      });
    });
  }

  _toggleEffectPreview() {
    if (this.previewOpen) {
      this.previewOpen = false;
      this._cancelEffectPreview();
      return;
    }
    if (this.previewFrame < this.startFrame || this.previewFrame > this.endFrame) {
      this.previewFrame = this._defaultPreviewFrame();
    }
    this.previewOpen = true;
    this._scheduleEffectPreview(true);
    this._revealElement('#preview-section');
  }

  _cancelEffectPreview() {
    if (this._previewDebounce) {
      clearTimeout(this._previewDebounce);
      this._previewDebounce = null;
    }
    if (this._previewAbort) {
      this._previewAbort.abort();
      this._previewAbort = null;
    }
  }

  _scheduleEffectPreview(immediate = false) {
    if (!this.previewOpen || !this.stack || this.renameOnly || !this.timelapse) {
      return;
    }
    if (this._previewDebounce) {
      clearTimeout(this._previewDebounce);
    }
    this._previewDebounce = setTimeout(() => {
      this._runEffectPreview();
    }, immediate ? 0 : 180);
  }

  async _runEffectPreview() {
    if (!this.previewOpen || !this.path || !this.timelapse) {
      return;
    }
    if (this._previewAbort) {
      this._previewAbort.abort();
    }
    const controller = new AbortController();
    this._previewAbort = controller;

    const clampedFrame = Math.max(
      this.startFrame,
      Math.min(this.endFrame, this.previewFrame < 0 ? this._defaultPreviewFrame() : this.previewFrame)
    );
    const kind = this._selectedEffect.controlKind;
    const useTimeExtract = this._isVideo && this.extractMode === 'time' && this.extractIntervalSec > 0;
    const req = {
      Path: this.path,
      X: this.crop.x || 0,
      Y: this.crop.y || 0,
      Width: this.crop.width || 0,
      Height: this.crop.height || 0,
      Rotate: this.crop.rotate || 0,
      StartFrame: this.startFrame,
      EndFrame: this.endFrame,
      Skip: !useTimeExtract && this.skipEnabled ? parseInt(this.skip, 10) || 1 : 1,
      ExtractIntervalSec: useTimeExtract ? Number(this.extractIntervalSec) : 0,
      PreviewFrame: clampedFrame,
      Stack: true,
      StackWindow: kind === 'window_queue' && this.stackAll ? 0 : parseInt(this.stackWindow, 10) || 0,
      StackSkipCount: kind === 'window_queue' && this.stackSkip ? parseInt(this.stackSkipCount, 10) || 0 : 0,
      StackMode: this.stackMode,
      EffectParams: this._effectParamsObject(),
      Deflicker: this.deflicker,
      CompareOriginal: this.previewCompareOriginal,
    };

    this.previewLoading = true;
    this.previewError = '';
    try {
      const res = await fetchEffectPreview(req, controller.signal);
      if (controller.signal.aborted) {
        URL.revokeObjectURL(res.blobUrl);
        return;
      }
      if (this.previewUrl) {
        URL.revokeObjectURL(this.previewUrl);
      }
      this.previewUrl = res.blobUrl;
      this.previewMeta = {
        ms: res.ms,
        frame: res.frame,
        framesUsed: res.framesUsed,
        cacheHits: res.cacheHits,
      };
    } catch (err) {
      if (err.name === 'AbortError') {
        return;
      }
      this.previewError = err.message || 'Failed to render effect preview.';
    } finally {
      if (this._previewAbort === controller) {
        this._previewAbort = null;
        this.previewLoading = false;
      }
    }
  }

  get _selectedProfile() {
    return this.profiles.find((p) => p.Name === this.profileName) || this.profiles[0] || null;
  }

  get _isOriginalProfile() {
    const p = this._selectedProfile;
    return Boolean(p && p.Width === 0 && p.Height === 0);
  }

  get _isVideo() {
    return this.timelapse?.Kind === 'video';
  }

  get _isImagesOnly() {
    return !this.timelapse || !this.timelapse.Kind || this.timelapse.Kind === 'images';
  }

  get _sourceFPS() {
    return Number(this.timelapse?.SourceFPS) || 30;
  }

  get _trimmedDurationSec() {
    if (!this._isVideo) {
      return 0;
    }
    const rawCount = Math.max(0, this.endFrame - this.startFrame + 1);
    return rawCount / this._sourceFPS;
  }

  get _activeExtractIntervalSec() {
    if (this._isVideo && this.extractMode === 'time' && Number(this.extractIntervalSec) > 0) {
      return Number(this.extractIntervalSec);
    }
    return 0;
  }

  get _extractInvalid() {
    if (!this._isVideo) {
      return false;
    }
    if (this.extractMode === 'time') {
      return !(Number(this.extractIntervalSec) > 0) || this._effectiveSourceFrames < 2;
    }
    return this.skipEnabled && (this.skip < 2 || this._effectiveSourceFrames < 2);
  }

  get _previewAspectRatio() {
    if (this.crop?.width > 0 && this.crop?.height > 0) {
      return `${this.crop.width} / ${this.crop.height}`;
    }
    const profile = this._selectedProfile;
    if (profile?.Width > 0 && profile?.Height > 0) {
      return `${profile.Width} / ${profile.Height}`;
    }
    return '16 / 9';
  }

  get _lastFrame() {
    return this.timelapse && this.timelapse.Count > 0 ? this.timelapse.Count - 1 : 0;
  }

  get _sourceDirNormalized() {
    return normalizeApiDir(this.timelapse?.OutputPath || '');
  }

  get _isCustomOutputDir() {
    return !this.renameOnly && this.outputDirMode === 'custom';
  }

  get _effectiveOutputDirNormalized() {
    return this._isCustomOutputDir ? normalizeApiDir(this.outputDir) : this._sourceDirNormalized;
  }

  get _effectiveOutputDirForSubmit() {
    if (!this._isCustomOutputDir) {
      return '';
    }
    const norm = normalizeApiDir(this.outputDir);
    // "." distinguishes explicit media-root selection from default "same as source".
    return norm || '.';
  }

  get _autoFilename() {
    const outDir = this._effectiveOutputDirNormalized;
    const queuedNames = (this.queuedJobOutputs || [])
      .filter((entry) => entry.outputDir === outDir && Boolean(entry.renameOnly) === Boolean(this.renameOnly))
      .map((entry) => entry.name);
    const existingFiles = this._isCustomOutputDir
      ? this.outputDirExistingFiles || []
      : this.timelapse?.ExistingFiles || [];

    return buildAutoFilename({
      basePrefix: this.presetBaseName,
      outputPath: this.timelapse?.OutputPath || '',
      fallbackPath: this.path,
      isVideo: this._isVideo,
      extractIntervalSec: this._activeExtractIntervalSec,
      renameOnly: this.renameOnly,
      skipEnabled: this._activeExtractIntervalSec > 0 ? false : this.skipEnabled,
      skip: this.skip,
      stack: this.stack,
      stackMode: this.stackMode,
      deflicker: this.deflicker,
      profileName: this.profileName,
      defaultProfileName: this.profiles[0]?.Name || '',
      fps: this.fps,
      existingFiles,
      queuedNames,
    });
  }

  get _effectiveFilename() {
    if (this.filenameManual) {
      return this.filename.trim();
    }
    return this._autoFilename;
  }

  get _filenameInvalid() {
    if (!this.filenameManual) {
      return false;
    }
    const trimmed = this.filename.trim();
    return Boolean(trimmed) && !FILENAME_RE.test(trimmed);
  }

  get _effectiveSourceFrames() {
    if (!this.timelapse) {
      return 0;
    }
    const rawCount = Math.max(0, this.endFrame - this.startFrame + 1);
    if (rawCount <= 0) {
      return 0;
    }
    const interval = this._activeExtractIntervalSec;
    if (interval > 0) {
      const durSec = rawCount / this._sourceFPS;
      const n = Math.floor(durSec / interval + 1e-9) + 1;
      return Math.max(1, Math.min(rawCount, n));
    }
    const skipVal = this.skipEnabled && this.skip > 1 ? this.skip : 1;
    return Math.floor(rawCount / skipVal);
  }

  get _effectiveSpeedup() {
    if (!this._isVideo) {
      return 0;
    }
    const fpsNum = parseInt(this.fps, 10) || 60;
    const outSec = this._outputFrames / fpsNum;
    if (outSec <= 0 || this._trimmedDurationSec <= 0) {
      return 0;
    }
    return this._trimmedDurationSec / outSec;
  }

  get _maxStackWindow() {
    return Math.max(1, this._effectiveSourceFrames);
  }

  get _maxChromaticOffset() {
    return Math.max(1, Math.floor(this._maxStackWindow / 2));
  }

  get _stackWindowInvalid() {
    if (!this.stack || this.renameOnly) {
      return false;
    }
    const kind = this._selectedEffect.controlKind;
    if (kind === 'crowd_eraser') {
      return false;
    }
    if (kind === 'window_queue') {
      return !this.stackAll && (this.stackWindow < 1 || this.stackWindow > this._maxStackWindow);
    }
    if (kind === 'chromatic_echo') {
      return this.stackWindow < 1 || this.stackWindow > this._maxChromaticOffset;
    }
    return this.stackWindow < 2 || this.stackWindow > this._maxStackWindow;
  }

  get _estimatedEffectRamMB() {
    if (!this.stack || this.renameOnly) {
      return 0;
    }
    const profile = this._selectedProfile;
    if (!profile) {
      return 0;
    }
    const outW = profile.Width > 0 ? profile.Width : (this.crop?.width || this.timelapse?.Width || 1920);
    const outH = profile.Height > 0 ? profile.Height : (this.crop?.height || this.timelapse?.Height || 1080);
    return estimateEffectMemoryMB(
      this.stackMode,
      outW,
      outH,
      this.stackWindow,
      this.stackAll,
      this.stackSkip ? this.stackSkipCount : 1,
      this._effectParamsObject()
    );
  }

  get _effectMemoryExceeded() {
    return this.stack && !this.renameOnly && this._estimatedEffectRamMB > MAX_EFFECT_RAM_MB;
  }

  get _outputFrames() {
    if (!this.timelapse) {
      return 0;
    }
    const baseFrames = this._effectiveSourceFrames;
    let outFrames = baseFrames;
    if (this.stack && !this.renameOnly) {
      outFrames += extraOutputFramesForEffect(this.stackMode, baseFrames, this.stackWindow, this.stackAll);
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
      const [tl, queueData] = await Promise.all([
        fetchTimelapse(requestedPath),
        fetchQueue().catch(() => null),
      ]);
      if (this.path !== requestedPath) {
        return;
      }
      this.timelapse = tl;
      if (queueData?.OpenPathPrefix) {
        this.openPathPrefix = queueData.OpenPathPrefix;
      }
      this.queuedJobOutputs = (queueData?.Queue || [])
        .map((j) => {
          const customDir = j?.Config?.OutputDir ? normalizeApiDir(j.Config.OutputDir) : null;
          const rawDir = j?.Timelapse?.ParentPath || '';
          const fallbackDir = (j?.ImagePath || '').replace(/\\/g, '/');
          const slash = fallbackDir.lastIndexOf('/');
          const sourceDir = normalizeApiDir(rawDir || (slash >= 0 ? fallbackDir.slice(0, slash) : ''));
          return {
            outputDir: customDir !== null ? customDir : sourceDir,
            name: j?.Config?.OutputName || '',
            renameOnly: Boolean(j?.Config?.RenameOnly),
          };
        })
        .filter((entry) => entry.name);
      if (this.outputDirMode === 'custom') {
        this._verifyCustomOutputDir(this.outputDir, {
          clearStickyOnMissing: !this._presetOutputDirApplied,
        });
      }
      const lastIdx = tl && tl.Count > 0 ? tl.Count - 1 : 0;
      if (tl?.Kind && tl.Kind !== 'images') {
        this.renameOnly = false;
      }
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
        if (tl?.Kind === 'video' && !this._hasPresetConfig) {
          // Smart default: extract every 1s for videos > 30s, every frame for short clips.
          if ((tl.DurationSec || 0) > 30) {
            this.extractMode = 'time';
            this.extractIntervalSec = 1;
            this.skipEnabled = false;
          } else {
            this.extractMode = 'frames';
            this.skipEnabled = false;
            this.skip = 2;
          }
          // Auto-select "Original (Match Crop)" for 720p or vertical phone videos
          // so they work immediately without tripping 1080p minimum bounds.
          if (
            tl.Width > 0 &&
            tl.Height > 0 &&
            (tl.Width < 1920 || tl.Height < 1080 || tl.Height > tl.Width)
          ) {
            const origProf = this.profiles.find((p) => p.Width === 0 && p.Height === 0);
            if (origProf) {
              this.profileName = origProf.Name;
            }
          }
        }
        if (tl && tl.Count > 0) {
          const effCount = Math.max(1, this._effectiveSourceFrames);
          this.stackWindow = Math.min(60, effCount);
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
    const aspectRatio = profile && profile.Width > 0 && profile.Height > 0 ? profile.Width / profile.Height : NaN;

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
          if (this.previewOpen && this.stack && !this.renameOnly) {
            this._scheduleEffectPreview(true);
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
    const delay = this._isVideo ? 180 : 120;
    this._frameDebounce = setTimeout(async () => {
      if (!this._cropper || !this.path) {
        return;
      }
      const url = imageUrl(this.path, { index: frame });
      if (!this._isVideo) {
        this._cropper.replace(url, true);
        return;
      }
      // Abort stale FFmpeg frame seeks immediately during video scrubbing.
      if (this._frameAbort) {
        this._frameAbort.abort();
      }
      const controller = new AbortController();
      this._frameAbort = controller;
      try {
        const resp = await fetch(url, { signal: controller.signal });
        if (!resp.ok || controller.signal.aborted) {
          return;
        }
        const blob = await resp.blob();
        if (controller.signal.aborted || !this._cropper) {
          return;
        }
        const blobUrl = URL.createObjectURL(blob);
        if (this._frameBlobUrl) {
          URL.revokeObjectURL(this._frameBlobUrl);
        }
        this._frameBlobUrl = blobUrl;
        this._cropper.replace(blobUrl, true);
      } catch (err) {
        if (err?.name !== 'AbortError') {
          // Non-fatal frame scrub failure; keep current frame visible.
        }
      }
    }, delay);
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
      const ratio = profile.Width > 0 && profile.Height > 0 ? profile.Width / profile.Height : NaN;
      this._cropper.setAspectRatio(ratio);
      if (Number.isNaN(ratio)) {
        this._cropper.reset();
      }
    }
  }

  _onSelectExtractPreset(preset) {
    if (preset.mode === 'time') {
      this.extractMode = 'time';
      this.extractIntervalSec = preset.value;
      this.skipEnabled = false;
    } else {
      this.extractMode = 'frames';
      if (preset.value > 1) {
        this.skipEnabled = true;
        this.skip = preset.value;
      } else {
        this.skipEnabled = false;
        this.skip = 2;
      }
    }
  }

  _isPresetActive(preset) {
    if (preset.mode === 'time') {
      return this.extractMode === 'time' && Math.abs(Number(this.extractIntervalSec) - preset.value) < 1e-6;
    }
    if (preset.value === 1) {
      return this.extractMode === 'frames' && !this.skipEnabled;
    }
    return this.extractMode === 'frames' && this.skipEnabled && Number(this.skip) === preset.value;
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
    if (profile.Width === 0 && profile.Height === 0) {
      this._cropper.reset();
      return;
    }
    this._cropper.setData({
      width: profile.Width,
      height: profile.Height,
    });
  }

  async _verifyCustomOutputDir(dirPath, { clearStickyOnMissing = true } = {}) {
    const target = normalizeApiDir(dirPath);
    try {
      const resp = await fetchDirectory(target, { dirsOnly: true });
      if (this.outputDirMode !== 'custom' || normalizeApiDir(this.outputDir) !== target) {
        return;
      }
      this.outputDirExistingFiles = resp?.ExistingFiles || [];
      if (resp?.OpenPathPrefix) {
        this.openPathPrefix = resp.OpenPathPrefix;
      }
      this.multiDrive = Boolean(resp?.MultiDrive);
      if (this.multiDrive && !target) {
        // Cannot save to virtual "This PC" root; fall back to source folder.
        this.outputDirMode = 'source';
        this.outputDir = '';
        this.outputDirExistingFiles = [];
        if (clearStickyOnMissing) {
          saveOutputDirPref({ mode: 'source', path: '' });
        }
      }
    } catch {
      if (this.outputDirMode !== 'custom' || normalizeApiDir(this.outputDir) !== target) {
        return;
      }
      this.outputDirMode = 'source';
      this.outputDir = '';
      this.outputDirExistingFiles = [];
      if (clearStickyOnMissing) {
        saveOutputDirPref({ mode: 'source', path: '' });
      }
      this.dispatchEvent(
        new CustomEvent('toast', {
          detail: 'Saved output folder is no longer available; using source folder.',
          bubbles: true,
          composed: true,
        })
      );
    }
  }

  _onSelectOutputFolder(e) {
    const chosen = normalizeApiDir(e.detail?.path || '');
    this.folderPickerOpen = false;
    this.outputDirMode = 'custom';
    this.outputDir = chosen;
    this.outputDirExistingFiles = e.detail?.existingFiles || [];
    if (e.detail?.response?.OpenPathPrefix) {
      this.openPathPrefix = e.detail.response.OpenPathPrefix;
    }
    this.multiDrive = Boolean(e.detail?.response?.MultiDrive);
    saveOutputDirPref({ mode: 'custom', path: chosen });
  }

  _onResetOutputDir() {
    this.folderPickerOpen = false;
    this.outputDirMode = 'source';
    this.outputDir = '';
    this.outputDirExistingFiles = [];
    saveOutputDirPref({ mode: 'source', path: '' });
  }

  async _onSubmit() {
    const profile = this._selectedProfile;
    if (!profile) {
      this.error = 'Output profile is not loaded yet.';
      return;
    }

    const kind = this._selectedEffect.controlKind;
    const isWindowQueue = kind === 'window_queue';
    const effectParams = this.stack ? this._effectParamsObject() : undefined;

    const useTimeExtract = this._activeExtractIntervalSec > 0;
    const config = {
      Path: this.path,
      X: this.crop.x || 0,
      Y: this.crop.y || 0,
      Width: this.crop.width || 0,
      Height: this.crop.height || 0,
      Rotate: this.crop.rotate || 0,
      OutputName: this._effectiveFilename,
      OutputDir: this._effectiveOutputDirForSubmit,
      FrameRate: parseInt(this.fps, 10) || 60,
      StartFrame: this.startFrame,
      EndFrame: this.endFrame,
      Skip: !useTimeExtract && this.skipEnabled ? parseInt(this.skip, 10) || 0 : 0,
      ExtractIntervalSec: useTimeExtract ? this._activeExtractIntervalSec : 0,
      Deflicker: !this.renameOnly && this.deflicker,
      Stack: !this.renameOnly && this.stack,
      StackWindow: isWindowQueue && this.stackAll ? 0 : parseInt(this.stackWindow, 10) || 0,
      StackSkipCount: isWindowQueue && this.stackSkip ? parseInt(this.stackSkipCount, 10) || 0 : 0,
      StackMode: this.stackMode,
      OutputProfileName: profile.Name,
      RenameOnly: this._isImagesOnly && this.renameOnly,
    };

    if (effectParams) {
      config.EffectParams = effectParams;
    }

    if (this.profileCPU) {
      config.ProfileCPU = true;
    }
    if (this.profileMem) {
      config.ProfileMem = true;
    }

    this._cancelEffectPreview();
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

      md-outlined-select md-divider {
        margin: 8px 0;
      }

      .select-group-header {
        padding: 10px 16px 4px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.55px;
        color: var(--md-sys-color-primary);
        user-select: none;
        pointer-events: none;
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

      .save-location-box {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px 16px;
        padding: 12px 14px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-low);
      }

      .save-location-box.is-disabled {
        opacity: 0.72;
      }

      .save-location-info {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        flex: 1;
      }

      .save-location-icon {
        width: 36px;
        height: 36px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .save-location-icon tq-icon {
        --tq-icon-size: 19px;
      }

      .save-location-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }

      .save-location-label-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .save-location-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
      }

      .save-custom-badge {
        display: inline-flex;
        align-items: center;
        height: 18px;
        padding: 0 7px;
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        font-size: 10px;
        font-weight: 600;
      }

      .save-location-value {
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        line-height: 20px;
      }

      .save-location-path {
        font-size: 13px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
        line-height: 19px;
        overflow-wrap: anywhere;
      }

      .save-location-sub {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        line-height: 17px;
        overflow-wrap: anywhere;
      }

      .save-location-text .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      }

      .save-location-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      @container page (max-width: 560px) {
        .save-location-box {
          flex-direction: column;
          align-items: stretch;
          gap: 10px;
        }

        .save-location-actions {
          justify-content: flex-end;
          width: 100%;
        }
      }

      .filename-field.is-auto {
        --md-outlined-text-field-input-text-color: var(--md-sys-color-on-surface-variant);
      }

      .auto-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 24px;
        padding: 0 10px;
        margin-inline-end: 8px;
        border-radius: 9999px;
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.3px;
        line-height: 1;
        pointer-events: none;
        user-select: none;
      }

      .summary-auto-tag {
        display: inline-flex;
        align-items: center;
        margin-left: 6px;
        padding: 1px 7px;
        border-radius: 9999px;
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.3px;
        text-transform: uppercase;
        vertical-align: middle;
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

      .effect-controls-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
        gap: 16px;
        align-items: start;
        padding-top: 2px;
      }

      .effect-controls-grid md-outlined-text-field,
      .effect-controls-grid md-outlined-select {
        width: 100%;
        min-width: 0;
      }

      .compact-number {
        width: 172px;
      }

      .blend-select {
        width: 100%;
        padding-top: 2px;
      }

      .effect-help-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }

      .effect-help-bar .supporting-text {
        flex: 1;
        min-width: 200px;
      }

      .guide-link-btn {
        flex-shrink: 0;
      }

      .ram-warning {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 10px 14px;
        border-radius: var(--tq-radius-md);
        background-color: var(--tq-status-interrupted-bg);
        color: var(--tq-status-interrupted-fg);
        font-size: 13px;
        line-height: 18px;
      }

      .ram-warning-text {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        min-width: 200px;
      }

      .ram-warning-text tq-icon {
        --tq-icon-size: 18px;
        color: var(--tq-status-interrupted-accent);
      }

      /* Fast Built-In Effect Preview Card */
      #stacking-section,
      #preview-section {
        scroll-margin-top: 84px;
        scroll-margin-bottom: 24px;
      }

      .preview-section {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .preview-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px 12px;
      }

      .preview-toolbar-left {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }

      .compare-segment {
        display: inline-flex;
        align-items: stretch;
        height: 40px;
        border: 1px solid var(--md-sys-color-outline);
        border-radius: 9999px;
        overflow: hidden;
        background-color: var(--md-sys-color-surface-container-lowest);
      }

      .compare-btn {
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
        padding: 0 16px;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease;
      }

      .compare-btn tq-icon {
        --tq-icon-size: 16px;
      }

      .compare-btn + .compare-btn {
        border-left: 1px solid var(--md-sys-color-outline);
      }

      .compare-btn:hover {
        background-color: var(--md-sys-color-surface-container-low);
      }

      .compare-btn.active {
        background-color: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-weight: 600;
      }

      .preview-meta-pill {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }

      .preview-card {
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        overflow: hidden;
        background-color: var(--md-sys-color-surface-container-lowest);
      }

      .preview-viewport {
        position: relative;
        width: 100%;
        max-height: 75vh;
        background-color: #16181c;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }

      .preview-viewport img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
        transition: opacity 140ms ease;
      }

      .preview-viewport img.is-refreshing {
        opacity: 0.72;
      }

      .preview-progress {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        z-index: 5;
        --md-linear-progress-track-height: 3px;
        --md-linear-progress-active-indicator-height: 3px;
      }

      .preview-placeholder {
        display: flex;
        align-items: center;
        gap: 10px;
        color: #e2e6ee;
        font-size: 13px;
        padding: 40px 16px;
      }

      .preview-footer {
        padding: 10px 14px;
        border-top: 1px solid var(--md-sys-color-outline-variant);
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }

      .preview-frame-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
      }

      .preview-footer md-slider {
        flex: 1;
        min-width: 150px;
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

        .guide-link-btn {
          margin-inline-start: -12px;
        }

        .compact-number {
          width: 100%;
        }

        .extract-custom-row {
          grid-template-columns: 1fr;
        }

        .inline-controls > md-outlined-select {
          width: 100%;
        }
      }

      .advanced-options-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding-top: 12px;
      }

      .extract-card {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 14px 16px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-md);
        background-color: var(--md-sys-color-surface-container-low);
      }

      .extract-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px 12px;
      }

      .extract-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 14px;
        font-weight: 500;
        color: var(--md-sys-color-on-surface);
      }

      .extract-title tq-icon {
        --tq-icon-size: 18px;
        color: var(--md-sys-color-primary);
      }

      .extract-summary-pill {
        font-size: 12px;
        font-weight: 500;
        color: var(--md-sys-color-on-primary-container);
        background-color: var(--md-sys-color-primary-container);
        padding: 3px 10px;
        border-radius: var(--tq-radius-pill);
      }

      .extract-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .extract-chip {
        padding: 6px 12px;
        border: 1px solid var(--md-sys-color-outline-variant);
        border-radius: var(--tq-radius-pill);
        background-color: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
      }

      .extract-chip:hover {
        border-color: var(--md-sys-color-primary);
        background-color: var(--md-sys-color-surface-container-high);
      }

      .extract-chip.active {
        border-color: var(--md-sys-color-primary);
        background-color: var(--md-sys-color-primary-container);
        color: var(--md-sys-color-on-primary-container);
        font-weight: 600;
      }

      .extract-custom-row {
        display: grid;
        grid-template-columns: minmax(140px, 190px) minmax(140px, 190px);
        gap: 10px;
        align-items: start;
      }

      .extract-custom-row md-outlined-text-field,
      .extract-custom-row md-outlined-select {
        width: 100%;
        min-width: 0;
      }

      .slider-time-hint {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        font-variant-numeric: tabular-nums;
        min-width: 48px;
        text-align: right;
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
    const autoFilename = this._autoFilename;
    const effectiveFilename = this._effectiveFilename;
    const displayFilename = this.filenameManual
      ? this.filename
      : this._filenameCleared
        ? ''
        : autoFilename;
    const outputFileDisplay = effectiveFilename
      ? `${effectiveFilename}${this.renameOnly ? '000000.jpg' : '.mp4'}`
      : '';
    const isCustomOutput = this._isCustomOutputDir;
    const displayDirOpts = {
      openPathPrefix: this.openPathPrefix,
      multiDrive: this.multiDrive,
    };
    const sourceDisplayDir = this.timelapse
      ? formatDisplayDir(this._sourceDirNormalized, displayDirOpts)
      : '';
    const customDisplayDir = formatDisplayDir(this.outputDir, displayDirOpts);
    const activeDisplayDir = isCustomOutput ? customDisplayDir : sourceDisplayDir;
    const fullOutputPath =
      effectiveFilename && this.timelapse
        ? `${activeDisplayDir}${outputFileDisplay}`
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
              class="filename-field ${!this.filenameManual ? 'is-auto' : ''}"
              label="Output Filename (optional)"
              .value="${displayFilename}"
              placeholder="${autoFilename}"
              suffix-text="${this.renameOnly ? '000000.jpg' : '.mp4'}"
              supporting-text="${!this.filenameManual
                ? 'Automatic filename (updates with your settings). Type to override.'
                : 'Custom filename. Clear or click reset to use automatic naming.'}"
              ?error="${this._filenameInvalid}"
              error-text="Use letters, numbers, spaces, hyphens, underscores, or parentheses."
              @focus="${this._onFilenameFocus}"
              @mouseup="${this._onFilenameMouseUp}"
              @input="${this._onFilenameInput}"
              @blur="${this._onFilenameBlur}"
            >
              ${!this.filenameManual
                ? html`
                    <span
                      slot="trailing-icon"
                      class="auto-badge"
                      title="Generated automatically from folder and settings"
                    >
                      Auto
                    </span>
                  `
                : html`
                    <md-icon-button
                      slot="trailing-icon"
                      id="reset-filename-button"
                      type="button"
                      aria-label="Reset to automatic filename"
                      title="Reset to automatic filename"
                      @click="${this._resetToAutoFilename}"
                    >
                      <tq-icon name="refresh"></tq-icon>
                    </md-icon-button>
                  `}
            </md-outlined-text-field>

            <div class="save-location-box ${this.renameOnly ? 'is-disabled' : ''}" id="save-location-row">
              <div class="save-location-info">
                <span class="save-location-icon" aria-hidden="true">
                  <tq-icon name="${isCustomOutput ? 'folder_open' : 'folder'}"></tq-icon>
                </span>
                <div class="save-location-text">
                  <div class="save-location-label-row">
                    <span class="save-location-label">Save Location</span>
                    ${isCustomOutput
                      ? html`<span class="save-custom-badge">Custom</span>`
                      : ''}
                  </div>
                  ${this.renameOnly
                    ? html`<div class="save-location-sub">Rename-only mode keeps images in their source folder.</div>`
                    : isCustomOutput
                      ? html`<div class="save-location-path mono" title="${customDisplayDir}">${customDisplayDir}</div>`
                      : html`
                          <div class="save-location-value">Same folder as source</div>
                          ${sourceDisplayDir
                            ? html`<div class="save-location-sub mono" title="${sourceDisplayDir}">${sourceDisplayDir}</div>`
                            : ''}
                        `}
                </div>
              </div>
              ${!this.renameOnly
                ? html`
                    <div class="save-location-actions">
                      ${isCustomOutput
                        ? html`
                            <md-icon-button
                              id="reset-output-dir-button"
                              type="button"
                              aria-label="Reset to source folder"
                              title="Use same folder as source"
                              @click="${this._onResetOutputDir}"
                            >
                              <tq-icon name="refresh"></tq-icon>
                            </md-icon-button>
                          `
                        : ''}
                      <md-outlined-button
                        id="change-output-dir-button"
                        type="button"
                        @click="${() => { this.folderPickerOpen = true; }}"
                      >
                        <tq-icon slot="icon" name="folder_open"></tq-icon>
                        Change Folder…
                      </md-outlined-button>
                    </div>
                  `
                : ''}
            </div>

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

            ${this._isImagesOnly
              ? html`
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
                `
              : ''}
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
              ${this._isVideo
                ? html`<span class="slider-time-hint">${formatTimestamp(this.startFrame / this._sourceFPS)}</span>`
                : ''}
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
              ${this._isVideo
                ? html`<span class="slider-time-hint">${formatTimestamp((this.endFrame + 1) / this._sourceFPS)}</span>`
                : ''}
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

            ${!this.renameOnly && this._isVideo
              ? (() => {
                  const presets = [
                    { label: 'Every frame', mode: 'frames', value: 1 },
                    { label: '0.25s', mode: 'time', value: 0.25 },
                    { label: '0.5s', mode: 'time', value: 0.5 },
                    { label: '1s', mode: 'time', value: 1 },
                    { label: '2s', mode: 'time', value: 2 },
                    { label: '5s', mode: 'time', value: 5 },
                    { label: '10s', mode: 'time', value: 10 },
                    { label: '30s', mode: 'time', value: 30 },
                  ];
                  const frameStepVal = this.skipEnabled ? this.skip : 1;
                  const speed = this._effectiveSpeedup;
                  const speedLabel = speed >= 1.5 ? `${Math.round(speed)}× faster` : '';
                  return html`
                    <div class="extract-card" id="video-extract-controls">
                      <div class="extract-header">
                        <span class="extract-title">
                          <tq-icon name="speed"></tq-icon>
                          Frame Extraction Rate
                        </span>
                        <span class="extract-summary-pill">
                          ${this._effectiveSourceFrames.toLocaleString()} frames${speedLabel ? ` · ${speedLabel}` : ''}
                        </span>
                      </div>
                      <p class="supporting-text">
                        Choose how often to extract a frame from the source video (${formatTimestamp(this._trimmedDurationSec)} selected).
                      </p>
                      <div class="extract-chips" role="group" aria-label="Frame extraction presets">
                        ${presets.map(
                          (preset) => html`
                            <button
                              type="button"
                              class="extract-chip ${this._isPresetActive(preset) ? 'active' : ''}"
                              @click="${() => this._onSelectExtractPreset(preset)}"
                            >
                              ${preset.label}
                            </button>
                          `
                        )}
                      </div>
                      <div class="extract-custom-row">
                        ${this.extractMode === 'time'
                          ? html`
                              <md-outlined-text-field
                                id="extract-interval-input"
                                class="compact-number"
                                label="Extract Every"
                                type="number"
                                min="0.05"
                                step="0.25"
                                .value="${String(this.extractIntervalSec)}"
                                ?error="${this._extractInvalid}"
                                error-text="Pick a shorter interval (at least 2 frames)"
                                @input="${(e) => {
                                  const v = parseFloat(e.target.value);
                                  this.extractIntervalSec = Number.isFinite(v) && v > 0 ? v : 0;
                                }}"
                              ></md-outlined-text-field>
                            `
                          : html`
                              <md-outlined-text-field
                                id="extract-frame-step-input"
                                class="compact-number"
                                label="Keep Every Nth"
                                type="number"
                                min="1"
                                max="${Math.max(1, this._lastFrame)}"
                                .value="${String(frameStepVal)}"
                                ?error="${this._extractInvalid}"
                                error-text="Need at least 2 frames"
                                @input="${(e) => {
                                  const v = parseInt(e.target.value, 10) || 1;
                                  if (v <= 1) {
                                    this.skipEnabled = false;
                                    this.skip = 2;
                                  } else {
                                    this.skipEnabled = true;
                                    this.skip = v;
                                  }
                                }}"
                              ></md-outlined-text-field>
                            `}
                        <md-outlined-select
                          id="extract-unit-select"
                          class="extract-unit-select"
                          label="Unit"
                          .value="${this.extractMode}"
                          @change="${(e) => {
                            const nextMode = e.target.value || 'time';
                            this.extractMode = nextMode;
                            if (nextMode === 'time') {
                              this.skipEnabled = false;
                              if (!(this.extractIntervalSec > 0)) {
                                this.extractIntervalSec = 1;
                              }
                            }
                          }}"
                        >
                          <md-select-option value="time" ?selected="${this.extractMode === 'time'}">
                            <div slot="headline">Seconds</div>
                          </md-select-option>
                          <md-select-option value="frames" ?selected="${this.extractMode === 'frames'}">
                            <div slot="headline">Frames</div>
                          </md-select-option>
                        </md-outlined-select>
                      </div>
                    </div>
                  `;
                })()
              : ''}

            ${!this.renameOnly && !this._isVideo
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

            ${!this.renameOnly
              ? html`
                  <label class="checkbox-row">
                    <md-checkbox
                      id="deflicker-checkbox"
                      .checked="${this.deflicker}"
                      @change="${(e) => { this.deflicker = e.target.checked; }}"
                    ></md-checkbox>
                    <div>
                      <div class="checkbox-title">Auto-Deflicker</div>
                      <div class="checkbox-help">
                        Smooths subtle brightness flicker between frames during sunrises, sunsets, or changing exposure.
                      </div>
                    </div>
                  </label>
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
                              ${this._isOriginalProfile
                                ? 'Reset to Full Frame'
                                : `Set Region to ${profile.Width} × ${profile.Height}`}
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
                <div id="stacking-section" class="form-section">
                  <label class="checkbox-row">
                    <md-checkbox
                      id="stack-checkbox"
                      .checked="${this.stack}"
                      @change="${(e) => {
                        this.stack = e.target.checked;
                        if (this.stack) {
                          if (this.previewFrame < this.startFrame || this.previewFrame > this.endFrame) {
                            this.previewFrame = this._defaultPreviewFrame();
                          }
                          this._revealElement('#stacking-section');
                        } else {
                          this._cancelEffectPreview();
                          this.previewLoading = false;
                        }
                      }}"
                    ></md-checkbox>
                    <div>
                      <div class="checkbox-title">Photo Stacking</div>
                      <div class="checkbox-help">
                        Blend trailing frames together for star trails, motion blur, crowd removal, or creative time effects.
                      </div>
                    </div>
                  </label>

                  ${this.stack
                    ? html`
                        ${(() => {
                          const eff = this._selectedEffect;
                          const kind = eff.controlKind;
                          const estRam = this._estimatedEffectRamMB;
                          const ramTooHigh = this._effectMemoryExceeded;
                          const clampedPreviewFrame = Math.max(
                            this.startFrame,
                            Math.min(this.endFrame, this.previewFrame < 0 ? this._defaultPreviewFrame() : this.previewFrame)
                          );

                          return html`
                            <div class="subpanel">
                              <!-- Effect Selector + Inline Description + Effects Guide Link -->
                              <div class="subpanel-group">
                                <md-outlined-select
                                  id="effect-mode-select"
                                  class="blend-select"
                                  label="Stacking Effect"
                                  .value="${this.stackMode}"
                                  @change="${(e) => this._onSelectStackMode(e.target.value)}"
                                >
                                  <div class="select-group-header" role="presentation" aria-hidden="true">
                                    Standard Photography
                                  </div>
                                  ${STACKING_EFFECTS.filter((item) => item.category !== 'creative').map(
                                    (item) => html`
                                      <md-select-option value="${item.id}" ?selected="${this.stackMode === item.id}">
                                        <div slot="headline">${item.label}</div>
                                      </md-select-option>
                                    `
                                  )}
                                  <md-divider role="separator"></md-divider>
                                  <div class="select-group-header" role="presentation" aria-hidden="true">
                                    Creative &amp; Artistic
                                  </div>
                                  ${STACKING_EFFECTS.filter((item) => item.category === 'creative').map(
                                    (item) => html`
                                      <md-select-option value="${item.id}" ?selected="${this.stackMode === item.id}">
                                        <div slot="headline">${item.label}</div>
                                      </md-select-option>
                                    `
                                  )}
                                </md-outlined-select>

                                <div class="effect-help-bar">
                                  <p class="supporting-text">${eff.shortDesc}</p>
                                  <md-text-button
                                    id="open-effects-guide"
                                    class="guide-link-btn"
                                    @click="${() => { this.guideOpen = true; }}"
                                  >
                                    <tq-icon slot="icon" name="help"></tq-icon>
                                    Effects Guide
                                  </md-text-button>
                                </div>
                              </div>

                              <!-- Contextual Effect Controls -->
                              ${kind === 'window_queue'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Frames to stack controls trail length (60 equals 1 second at 60 fps). Larger windows take longer to process.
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
                                          error-text="Range 1–${this._maxStackWindow}"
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
                                  `
                                : ''}

                              ${kind === 'comet'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Trail length controls how many frames it takes a moving trail to fade back into the scene.
                                      </p>
                                      <div class="inline-controls">
                                        <md-outlined-text-field
                                          class="compact-number"
                                          label="Trail Length (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>

                                        <md-outlined-select
                                          label="Tail Falloff"
                                          style="min-width: 220px; flex: 1;"
                                          .value="${String(this.cometFalloff)}"
                                          @change="${(e) => { this.cometFalloff = parseInt(e.target.value, 10) || 0; }}"
                                        >
                                          ${FALLOFF_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.cometFalloff === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'motion_blur'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Try 6–15 frames to smooth choppy clouds or water, or 20–40 frames for dreamy long-exposure blur.
                                      </p>
                                      <div class="inline-controls">
                                        <md-outlined-text-field
                                          class="compact-number"
                                          label="Blur Strength (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'crowd_eraser'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Stronger persistence removes slower crowds and busy traffic; Faster adapts more quickly to shifting clouds and light.
                                      </p>
                                      <md-outlined-select
                                        class="blend-select"
                                        label="Eraser Strength"
                                        .value="${String(this.eraserPersistence)}"
                                        @change="${(e) => { this.eraserPersistence = parseInt(e.target.value, 10) || 2; }}"
                                      >
                                        ${ERASER_OPTIONS.map(
                                          (opt) => html`
                                            <md-select-option
                                              value="${String(opt.value)}"
                                              ?selected="${this.eraserPersistence === opt.value}"
                                            >
                                              <div slot="headline">${opt.label}</div>
                                            </md-select-option>
                                          `
                                        )}
                                      </md-outlined-select>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'additive_glow'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Controls how long glowing light trails linger and how strongly crossing sparks and headlights bloom.
                                      </p>
                                      <div class="inline-controls">
                                        <md-outlined-text-field
                                          class="compact-number"
                                          label="Glow Trail (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>

                                        <md-outlined-select
                                          label="Glow Intensity"
                                          style="min-width: 220px; flex: 1;"
                                          .value="${String(this.glowIntensity)}"
                                          @change="${(e) => { this.glowIntensity = parseInt(e.target.value, 10) || 2; }}"
                                        >
                                          ${GLOW_INTENSITY_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.glowIntensity === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'chromatic_echo'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Larger offsets widen the rainbow fringes around motion; try 8–20 frames to start.
                                      </p>
                                      <div class="inline-controls">
                                        <md-outlined-text-field
                                          class="compact-number"
                                          label="Color Offset (frames)"
                                          type="number"
                                          min="1"
                                          max="${this._maxChromaticOffset}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 1–${this._maxChromaticOffset}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 1; }}"
                                        ></md-outlined-text-field>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'slit_scan'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Choose how many frames sweep across the picture at once, the sweep direction, and smooth flow or crisp photo slices.
                                      </p>
                                      <div class="effect-controls-grid">
                                        <md-outlined-text-field
                                          label="Wave Span (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>

                                        <md-outlined-select
                                          label="Sweep Direction"
                                          .value="${String(this.slitDirection)}"
                                          @change="${(e) => { this.slitDirection = parseInt(e.target.value, 10) || 0; }}"
                                        >
                                          ${SLIT_DIRECTION_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.slitDirection === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>

                                        <md-outlined-select
                                          label="Wave Style"
                                          .value="${String(this.slitSlices)}"
                                          @change="${(e) => { this.slitSlices = parseInt(e.target.value, 10) || 0; }}"
                                        >
                                          ${SLIT_STYLE_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.slitSlices === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'chrono_echo'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Controls how many fading afterimage clones trail behind each moving subject and how far apart they appear.
                                      </p>
                                      <div class="effect-controls-grid">
                                        <md-outlined-text-field
                                          label="Clone Spacing (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>

                                        <md-outlined-select
                                          label="Clone Count"
                                          .value="${String(this.chronoCount)}"
                                          @change="${(e) => { this.chronoCount = parseInt(e.target.value, 10) || 5; }}"
                                        >
                                          ${CHRONO_COUNT_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.chronoCount === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>

                                        <md-outlined-select
                                          label="Motion Sensitivity"
                                          .value="${String(this.chronoSensitivity)}"
                                          @change="${(e) => { this.chronoSensitivity = parseInt(e.target.value, 10) || 2; }}"
                                        >
                                          ${CHRONO_SENSITIVITY_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.chronoSensitivity === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${kind === 'motion_glow'
                                ? html`
                                    <div class="subpanel-group">
                                      <p class="supporting-text">
                                        Adjust trail length, glow color palette, and how strongly the background dims behind motion.
                                      </p>
                                      <div class="effect-controls-grid">
                                        <md-outlined-text-field
                                          label="Trail Length (frames)"
                                          type="number"
                                          min="2"
                                          max="${this._maxStackWindow}"
                                          .value="${String(this.stackWindow)}"
                                          ?error="${this._stackWindowInvalid}"
                                          error-text="Range 2–${this._maxStackWindow}"
                                          @input="${(e) => { this.stackWindow = parseInt(e.target.value, 10) || 2; }}"
                                        ></md-outlined-text-field>

                                        <md-outlined-select
                                          label="Glow Palette"
                                          .value="${String(this.motionGlowPalette)}"
                                          @change="${(e) => { this.motionGlowPalette = parseInt(e.target.value, 10) || 0; }}"
                                        >
                                          ${GLOW_PALETTE_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.motionGlowPalette === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>

                                        <md-outlined-select
                                          label="Background Style"
                                          .value="${String(this.motionGlowBackdrop)}"
                                          @change="${(e) => { this.motionGlowBackdrop = parseInt(e.target.value, 10) || 0; }}"
                                        >
                                          ${GLOW_BACKDROP_OPTIONS.map(
                                            (opt) => html`
                                              <md-select-option
                                                value="${String(opt.value)}"
                                                ?selected="${this.motionGlowBackdrop === opt.value}"
                                              >
                                                <div slot="headline">${opt.label}</div>
                                              </md-select-option>
                                            `
                                          )}
                                        </md-outlined-select>
                                      </div>
                                    </div>
                                  `
                                : ''}

                              ${ramTooHigh
                                ? html`
                                    <div class="ram-warning" role="alert">
                                      <div class="ram-warning-text">
                                        <tq-icon name="warning"></tq-icon>
                                        <span>
                                          This frame window is too large for this output resolution.
                                          Try a smaller window${this.stackMode === 'motion_blur_avg' ? ', or switch to Smooth ND which works at any length.' : '.'}
                                        </span>
                                      </div>
                                      ${this.stackMode === 'motion_blur_avg'
                                        ? html`
                                            <md-outlined-button
                                              @click="${() => this._onSelectStackMode('motion_blur_ema')}"
                                            >
                                              Switch to Smooth ND
                                            </md-outlined-button>
                                          `
                                        : ''}
                                    </div>
                                  `
                                : ''}

                              <!-- Sub-Second Live Effect Preview -->
                              <div id="preview-section" class="preview-section">
                                <div class="preview-toolbar">
                                  <div class="preview-toolbar-left">
                                    <md-filled-tonal-button
                                      id="preview-effect-button"
                                      @click="${this._toggleEffectPreview}"
                                    >
                                      <tq-icon slot="icon" name="${this.previewOpen ? 'visibility_off' : 'visibility'}"></tq-icon>
                                      ${this.previewOpen ? 'Hide Preview' : 'Preview Effect'}
                                    </md-filled-tonal-button>

                                    ${this.previewOpen
                                      ? html`
                                          <div class="compare-segment" role="group" aria-label="Preview comparison">
                                            <button
                                              type="button"
                                              class="compare-btn ${!this.previewCompareOriginal ? 'active' : ''}"
                                              @click="${() => { this.previewCompareOriginal = false; }}"
                                            >
                                              ${!this.previewCompareOriginal ? html`<tq-icon name="check"></tq-icon>` : ''}
                                              Effect
                                            </button>
                                            <button
                                              type="button"
                                              class="compare-btn ${this.previewCompareOriginal ? 'active' : ''}"
                                              @click="${() => { this.previewCompareOriginal = true; }}"
                                            >
                                              ${this.previewCompareOriginal ? html`<tq-icon name="check"></tq-icon>` : ''}
                                              Original
                                            </button>
                                          </div>
                                        `
                                      : ''}
                                  </div>

                                  ${this.previewOpen && this.previewMeta
                                    ? html`
                                        <span class="preview-meta-pill">
                                          ${this.previewCompareOriginal ? 'Original' : eff.shortLabel} · Frame ${this.previewMeta.frame}
                                        </span>
                                      `
                                    : ''}
                                </div>

                                ${this.previewOpen
                                  ? html`
                                      <div class="preview-card">
                                        <div
                                          class="preview-viewport ${!this.previewUrl ? 'is-empty' : ''}"
                                          style="aspect-ratio: ${this._previewAspectRatio};"
                                        >
                                          ${this.previewLoading
                                            ? html`<md-linear-progress class="preview-progress" indeterminate></md-linear-progress>`
                                            : ''}

                                          ${this.previewUrl
                                            ? html`
                                                <img
                                                  src="${this.previewUrl}"
                                                  alt="${this.previewCompareOriginal ? 'Original frame preview' : `${eff.label} preview`}"
                                                  class="${this.previewLoading ? 'is-refreshing' : ''}"
                                                >
                                              `
                                            : html`
                                                <div class="preview-placeholder">
                                                  <md-circular-progress indeterminate></md-circular-progress>
                                                  <span>Rendering fast preview…</span>
                                                </div>
                                              `}
                                        </div>

                                        ${this.previewError
                                          ? html`
                                              <div class="error-banner" style="border-radius: 0;">
                                                <tq-icon name="error"></tq-icon>
                                                <span>${this.previewError}</span>
                                              </div>
                                            `
                                          : ''}

                                        ${this.endFrame > this.startFrame
                                          ? html`
                                              <div class="preview-footer">
                                                <span class="preview-frame-label">Preview Frame: ${clampedPreviewFrame}</span>
                                                <md-slider
                                                  aria-label="Preview Frame"
                                                  min="${this.startFrame}"
                                                  max="${this.endFrame}"
                                                  step="1"
                                                  labeled
                                                  .value="${clampedPreviewFrame}"
                                                  @input="${(e) => { this.previewFrame = parseInt(e.target.value, 10) || this.startFrame; }}"
                                                ></md-slider>
                                              </div>
                                            `
                                          : ''}
                                      </div>
                                    `
                                  : ''}
                              </div>
                            </div>
                          `;
                        })()}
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
                ? this._isVideo
                  ? html`
                      <span class="summary-row-sub">
                        ${formatTimestamp(this.timelapse.DurationSec)} video · ${Math.round(this._sourceFPS)} fps${this.timelapse.Width ? ` · ${formatVideoResolution(this.timelapse.Width, this.timelapse.Height)}` : ''}
                      </span>
                      <span class="summary-row-sub">
                        ${this._activeExtractIntervalSec > 0
                          ? `1 frame every ${formatInterval(this._activeExtractIntervalSec)}`
                          : this.skipEnabled
                            ? `Every ${this.skip} frames`
                            : 'Every frame'} · ${formatTimestamp(this.startFrame / this._sourceFPS)} – ${formatTimestamp((this.endFrame + 1) / this._sourceFPS)}
                      </span>
                    `
                  : html`
                      <span class="summary-row-sub">
                        ${this.timelapse.Count} source frames · Using ${this.startFrame} – ${this.endFrame}${this.skipEnabled && !this.renameOnly ? ` (skip ${this.skip}×)` : ''}
                      </span>
                    `
                : html`<span class="summary-row-sub">Loading…</span>`}
            </div>

            <md-divider></md-divider>

            <div class="summary-row">
              <span class="summary-row-label">
                Output File${!this.filenameManual ? html`<span class="summary-auto-tag">Auto</span>` : ''}
              </span>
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

            ${this.renameOnly
              ? html`
                  <div class="summary-row">
                    <span class="summary-row-label">Output Images</span>
                    <span class="summary-row-value">
                      ${this.timelapse ? `${this._outputFrames} images` : 'Loading…'}
                    </span>
                  </div>
                `
              : ''}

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

            ${this.deflicker && !this.renameOnly
              ? html`
                  <div class="summary-row">
                    <span class="summary-row-label">Exposure</span>
                    <span class="summary-row-value">Auto-Deflicker</span>
                  </div>
                `
              : ''}

            ${this.stack && !this.renameOnly
              ? (() => {
                  const summary = formatEffectSummary(this.stackMode, {
                    stackWindow: this.stackWindow,
                    stackAll: this.stackAll,
                    stackSkip: this.stackSkip,
                    stackSkipCount: this.stackSkipCount,
                    falloff: this.cometFalloff,
                    persistence: this.eraserPersistence,
                    intensity: this.glowIntensity,
                    direction: this.slitDirection,
                    slices: this.slitSlices,
                    echoCount: this.chronoCount,
                    sensitivity: this.chronoSensitivity,
                    palette: this.motionGlowPalette,
                    backdrop: this.motionGlowBackdrop,
                  });
                  return html`
                    <div class="summary-row">
                      <span class="summary-row-label">Photo Stacking</span>
                      <span class="summary-row-value">${summary.primary}</span>
                      ${summary.sub ? html`<span class="summary-row-sub">${summary.sub}</span>` : ''}
                    </div>
                  `;
                })()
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

          ${!this.renameOnly
            ? (() => {
                const fpsNum = parseInt(this.fps, 10) || 60;
                const secs = this._outputFrames / fpsNum;
                const isShort = Boolean(this.timelapse) && this._outputFrames > 0 && secs < 3;
                const shortHint =
                  this._isVideo && this._activeExtractIntervalSec > 0
                    ? 'Short clip. Try a shorter extraction interval or 30 fps.'
                    : this.skipEnabled && fpsNum > 30
                      ? 'Short clip. Try 30 fps or less frame skip.'
                      : fpsNum > 30
                        ? 'Short clip. Try 30 fps to double the length.'
                        : 'Short clip (under 3 seconds).';
                return html`
                  <div class="duration-callout ${isShort ? 'is-short' : ''}">
                    <div class="duration-callout-top">
                      <span class="duration-callout-label">
                        <tq-icon name="${isShort ? 'warning' : 'schedule'}"></tq-icon>
                        Output Duration
                      </span>
                      <span class="duration-callout-fps">${fpsNum} fps</span>
                    </div>
                    <div class="duration-callout-main">
                      <span class="duration-callout-value">
                        ${this.timelapse ? this._outputDuration : '…'}
                      </span>
                      <span class="duration-callout-frames">
                        ${this.timelapse
                          ? `${this._outputFrames} ${this._outputFrames === 1 ? 'frame' : 'frames'}${secs >= 60 ? ` · ${Math.round(secs)}s` : ''}`
                          : 'Loading…'}
                      </span>
                    </div>
                    ${isShort
                      ? html`<div class="duration-callout-note">${shortHint}</div>`
                      : ''}
                  </div>
                `;
              })()
            : ''}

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
              ?disabled="${this.submitting || !effectiveFilename || this._filenameInvalid || this._extractInvalid || this._stackWindowInvalid || this._effectMemoryExceeded}"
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

      <tq-effects-guide
        .open="${this.guideOpen}"
        .selectedId="${this.stackMode}"
        @closed="${() => { this.guideOpen = false; }}"
        @tq-select-effect="${(e) => {
          this.guideOpen = false;
          this._onSelectStackMode(e.detail.id);
        }}"
      ></tq-effects-guide>

      <tq-folder-picker
        .open="${this.folderPickerOpen}"
        .initialPath="${isCustomOutput ? this.outputDir : this._sourceDirNormalized}"
        .sourcePath="${this._sourceDirNormalized}"
        .isCustom="${isCustomOutput}"
        @closed="${() => { this.folderPickerOpen = false; }}"
        @tq-select-folder="${this._onSelectOutputFolder}"
        @tq-select-source="${this._onResetOutputDir}"
      ></tq-folder-picker>
    `;
  }
}

customElements.define('tq-setup', Setup);
