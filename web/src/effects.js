// Metadata and friendly helpers for Photo Stacking & Creative Effects.
// Ordered from classic everyday photography effects first to creative artistic modes.

export const MAX_EFFECT_RAM_MB = 1536;

export const FALLOFF_OPTIONS = [
  { value: 0, label: 'Smooth (Recommended)' },
  { value: 1, label: 'Linear (Crisp fade)' },
  { value: 2, label: 'Long Tail (Gentle glow)' },
];

export const ERASER_OPTIONS = [
  { value: 1, label: 'Light — Brief cars or birds' },
  { value: 2, label: 'Balanced — Hikers, cars & planes' },
  { value: 3, label: 'Strong — Heavy crowds & busy roads' },
];

export const GLOW_INTENSITY_OPTIONS = [
  { value: 1, label: 'Subtle' },
  { value: 2, label: 'Balanced (Recommended)' },
  { value: 3, label: 'Vivid' },
];

export const SLIT_DIRECTION_OPTIONS = [
  { value: 0, label: 'Left → Right' },
  { value: 1, label: 'Right → Left' },
  { value: 2, label: 'Top → Bottom' },
  { value: 3, label: 'Diagonal' },
  { value: 4, label: 'Concentric Ripple' },
];

export const SLIT_STYLE_OPTIONS = [
  { value: 0, label: 'Smooth Wave' },
  { value: 12, label: '12 Photo Slices' },
  { value: 24, label: '24 Photo Slices' },
];

export const CHRONO_COUNT_OPTIONS = [
  { value: 3, label: '3 Clones' },
  { value: 5, label: '5 Clones' },
  { value: 7, label: '7 Clones' },
];

export const CHRONO_SENSITIVITY_OPTIONS = [
  { value: 1, label: 'Subtle' },
  { value: 2, label: 'Balanced' },
  { value: 3, label: 'High' },
];

export const GLOW_PALETTE_OPTIONS = [
  { value: 0, label: 'Solar Gold' },
  { value: 1, label: 'Arctic Cyan' },
  { value: 2, label: 'Ember' },
];

export const GLOW_BACKDROP_OPTIONS = [
  { value: 0, label: 'Moody Landscape' },
  { value: 1, label: 'Original Scene' },
  { value: 2, label: 'Dark Canvas' },
];

export const STACKING_EFFECTS = [
  // ---- Standard Photography Effects ----
  {
    id: 'lighten',
    category: 'standard',
    label: 'Lighten (Classic)',
    shortLabel: 'Lighten',
    controlKind: 'window_queue',
    defaultWindow: 60,
    shortDesc: 'Keeps the brightest pixels across trailing frames for uniform star trails, clouds, or light streaks.',
    guideDesc:
      'Compares each frame in the window and keeps the brightest areas. Moving lights like stars, headlights, and bright clouds leave solid, full-brightness trails for the length of the window.',
    bestFor: 'Classic star trails, fireworks, highway traffic, bright billowing clouds.',
  },
  {
    id: 'darken',
    category: 'standard',
    label: 'Darken (Classic)',
    shortLabel: 'Darken',
    controlKind: 'window_queue',
    defaultWindow: 60,
    shortDesc: 'Keeps the darkest pixels across trailing frames for silhouettes, flocks of birds, or storm clouds.',
    guideDesc:
      'The opposite of Lighten: keeps the darkest areas across trailing frames. Dark moving subjects paint continuous silhouettes and shadows across bright skies, snowfields, or sunlit water.',
    bestFor: 'Birds crossing bright skies, dark storm clouds, skiers or hikers against snow.',
  },
  {
    id: 'comet_lighten',
    category: 'standard',
    label: 'Comet Trails (Lighten)',
    shortLabel: 'Comet Trails',
    controlKind: 'comet',
    defaultWindow: 60,
    shortDesc: 'Bright lights leave smooth, fading comet tails that dissolve naturally instead of cutting off sharply.',
    guideDesc:
      'A softer, more natural take on Lighten. Mountains and scenery stay sharp and live while moving stars, headlights, and airplanes leave bright heads with silky, gradually fading tails.',
    bestFor: 'Shooting-star night skies, flowing traffic light ribbons, fireflies, meteors.',
  },
  {
    id: 'comet_darken',
    category: 'standard',
    label: 'Comet Trails (Darken)',
    shortLabel: 'Dark Comet',
    controlKind: 'comet',
    defaultWindow: 60,
    shortDesc: 'Dark moving subjects leave soft, fading brushstroke trails across bright skies or snow.',
    guideDesc:
      'The dark counterpart to Comet Trails: passing dark silhouettes fade smoothly back into the bright sky or snow instead of ending abruptly.',
    bestFor: 'Flocks of birds, paragliders, boats on sunlit water, moving cloud shadows.',
  },
  {
    id: 'luma_lighten',
    category: 'standard',
    label: 'True-Color Lighten',
    shortLabel: 'True-Color Lighten',
    controlKind: 'window_queue',
    defaultWindow: 60,
    shortDesc: 'Keeps natural star and taillight colors accurate instead of shifting colors where trails overlap the sky.',
    guideDesc:
      'Classic Lighten can sometimes tint overlapping trails (like red taillights on a blue twilight sky) toward magenta or white. True-Color Lighten keeps each pixel’s original color intact so warm orange and cool blue stars stay vivid.',
    bestFor: 'Color-accurate star trails, twilight traffic, colorful aurora.',
  },
  {
    id: 'luma_darken',
    category: 'standard',
    label: 'True-Color Darken',
    shortLabel: 'True-Color Darken',
    controlKind: 'window_queue',
    defaultWindow: 60,
    shortDesc: 'Darken stacking that keeps original colors natural without color shifting.',
    guideDesc:
      'Picks the darkest frame at each spot while preserving its original color cleanly, preventing unnatural color tints around moving subjects.',
    bestFor: 'Colorful moving subjects against bright skies, cloud shadows over landscapes.',
  },
  {
    id: 'motion_blur_ema',
    category: 'standard',
    label: 'Motion Blur (Smooth ND)',
    shortLabel: 'Motion Blur',
    controlKind: 'motion_blur',
    defaultWindow: 12,
    shortDesc: 'Blends consecutive frames like a slow shutter to smooth choppy clouds, waterfalls, and crowds.',
    guideDesc:
      'Works like a virtual neutral-density (ND) filter dragging the camera shutter open. Smooths out choppy timelapse motion and turns waterfalls, ocean surf, windy clouds, or busy plazas into silky, flowing streams — even on long 4K or 12MP sequences.',
    bestFor: 'Waterfalls, ocean waves, fast windy clouds, smoothing choppy intervals, crowds.',
  },
  {
    id: 'motion_blur_avg',
    category: 'standard',
    label: 'Motion Blur (Exact Window)',
    shortLabel: 'Motion Blur (Window)',
    controlKind: 'motion_blur',
    defaultWindow: 12,
    shortDesc: 'Evenly blends an exact number of recent frames for a crisp, uniform long-exposure look.',
    guideDesc:
      'Averages the exact last N frames equally for a classic long-exposure shutter effect. Great for short-to-medium blur windows (4–30 frames); choose Smooth ND when you want very long blur trails at high resolutions.',
    bestFor: 'Short-to-medium virtual long exposures of water, drifting clouds, and traffic.',
  },
  {
    id: 'crowd_eraser',
    category: 'standard',
    label: 'Crowd & Traffic Eraser',
    shortLabel: 'Crowd Eraser',
    controlKind: 'crowd_eraser',
    defaultWindow: 30,
    shortDesc: 'Fades out passing hikers, cars, birds, and airplanes while keeping changing clouds and sunlight.',
    guideDesc:
      'Automatically filters out brief visitors who walk or drive through a steady tripod shot, leaving the landscape peaceful and empty while shadows, clouds, and sunset colors continue evolving naturally.',
    bestFor: 'Crowded viewpoints, busy trails, city landmarks, removing airplanes from night skies.',
  },
  {
    id: 'additive_glow',
    category: 'standard',
    label: 'Optical Light Glow',
    shortLabel: 'Light Glow',
    controlKind: 'additive_glow',
    defaultWindow: 45,
    shortDesc: 'Overlapping fireworks, sparks, and crossing headlights glow warmer where bright trails intersect.',
    guideDesc:
      'Mimics a real long-exposure camera sensor gathering light over time. The static landscape stays naturally exposed while bright flashes and crossing traffic trails build soft, glowing bloom where paths intersect.',
    bestFor: 'Fireworks, lightning storms, campfire sparks, busy night intersections.',
  },

  // ---- Creative & Artistic Effects ----
  {
    id: 'chromatic_echo',
    category: 'creative',
    label: 'Chromatic Time-Echo (Prism)',
    shortLabel: 'Chromatic Prism',
    controlKind: 'chromatic_echo',
    defaultWindow: 8,
    shortDesc: 'Static scenery stays natural color while moving clouds, waves, and people split into vivid rainbow trails.',
    guideDesc:
      'Combines red, green, and blue from three slightly offset moments in time. Anything standing still looks completely natural and sharp, while moving clouds, waterfalls, skiers, or traffic shimmer with colorful cyan, magenta, and gold prism trails.',
    bestFor: 'Fast clouds over mountains, crashing ocean waves, waterfalls, windblown snow, crowds.',
  },
  {
    id: 'slit_scan',
    category: 'creative',
    label: 'Time-Slice Wave (Slit-Scan)',
    shortLabel: 'Time-Slice Wave',
    controlKind: 'slit_scan',
    defaultWindow: 60,
    shortDesc: 'Sweeps different moments in time across the frame at once — watching sunrise or clouds flow as a living wave.',
    guideDesc:
      'Displays a progressive range of moments simultaneously across the image — as a smooth flowing wave or crisp synchronized photo bands. Watch golden sunrise chase twilight across a mountain range or clouds ripple outward from the center.',
    bestFor: 'Sunrises and sunsets, drifting cloudscapes, changing tides, dramatic sky transitions.',
  },
  {
    id: 'chrono_echo',
    category: 'creative',
    label: 'Chronophotography (Ghost Clones)',
    shortLabel: 'Ghost Clones',
    controlKind: 'chrono_echo',
    defaultWindow: 12,
    shortDesc: 'Leaves crisp translucent afterimage clones trailing behind any moving subject — bright or dark.',
    guideDesc:
      'Separates moving subjects from the steady background and trails a sequence of softly fading ghostly clones behind them. Unlike Lighten or Darken, it works on colorful subjects crossing both bright snow and dark trees.',
    bestFor: 'Hikers, climbers, skiers, ferries and boats, wildlife, action sequences.',
  },
  {
    id: 'motion_glow',
    category: 'creative',
    label: 'Motion Energy Glow',
    shortLabel: 'Motion Glow',
    controlKind: 'motion_glow',
    defaultWindow: 35,
    shortDesc: 'Highlights invisible currents of motion (wind, waves, traffic) as glowing luminous trails over the scene.',
    guideDesc:
      'Detects movement between frames and paints it as smooth, glowing trails of color over a moody landscape, original scene, or dark canvas — turning wind rippling across trees, drifting fog, and city traffic into glowing ribbons.',
    bestFor: 'Wind across alpine trees or meadows, drifting fog, harbor boats, city traffic.',
  },
];

export function getEffectById(id) {
  return STACKING_EFFECTS.find((e) => e.id === id) || STACKING_EFFECTS[0];
}

export function usesWindowQueue(mode) {
  return getEffectById(mode).controlKind === 'window_queue';
}

export function extraOutputFramesForEffect(mode, inputFrames, windowVal, stackAll) {
  if (!usesWindowQueue(mode) || stackAll || windowVal <= 0 || inputFrames <= 1) {
    return 0;
  }
  if (windowVal >= inputFrames) {
    return inputFrames - 1;
  }
  return windowVal - 1;
}

export function estimateEffectMemoryMB(mode, width, height, windowVal, stackAll, skipVal, params = {}) {
  if (!width || !height) {
    return 0;
  }
  const px = width * height;
  const eff = getEffectById(mode);
  let bytes = 0;
  switch (eff.controlKind) {
    case 'window_queue': {
      if (stackAll || windowVal <= 0) {
        bytes = px * 3;
      } else {
        const skip = Math.max(1, skipVal || 1);
        const retained = Math.ceil(windowVal / skip) + 2;
        bytes = retained * px * 3;
      }
      break;
    }
    case 'comet':
    case 'crowd_eraser':
      bytes = px * 6;
      break;
    case 'additive_glow':
      bytes = px * 18;
      break;
    case 'motion_glow':
      bytes = px * 5;
      break;
    case 'motion_blur':
      if (mode === 'motion_blur_avg') {
        const w = Math.max(2, windowVal || 12);
        bytes = px * (w * 3 + 12);
      } else {
        bytes = px * 12;
      }
      break;
    case 'chromatic_echo': {
      const off = Math.max(1, windowVal || 8);
      bytes = px * 3 * (2 * off + 1);
      break;
    }
    case 'slit_scan': {
      const span = Math.max(2, windowVal || 60);
      const slices = Number(params.slices || 0);
      const slots = slices >= 2 && slices < 36 && slices < span ? slices : Math.min(span, 36);
      bytes = px * (slots * 3 + 3);
      break;
    }
    case 'chrono_echo': {
      const sp = Math.max(2, windowVal || 12);
      const cnt = Math.max(2, Math.min(7, Number(params.echo_count || 5)));
      const slots = Math.min(cnt * sp + 1, 36);
      bytes = px * (slots * 3 + 6);
      break;
    }
    default:
      bytes = px * 6;
  }
  return Math.round(bytes / (1024 * 1024));
}

export function formatEffectSummary(mode, opts = {}) {
  const {
    stackWindow,
    stackAll,
    stackSkip,
    stackSkipCount,
    falloff,
    persistence,
    intensity,
    direction,
    slices,
    echoCount,
    sensitivity,
    palette,
    backdrop,
  } = opts;
  const eff = getEffectById(mode);
  switch (eff.controlKind) {
    case 'window_queue': {
      const primary = `${stackAll ? 'Stack all' : `${stackWindow} frames`} · ${eff.shortLabel}`;
      const sub = stackSkip && !stackAll ? `Stack frame skip: ${stackSkipCount}` : '';
      return { primary, sub };
    }
    case 'comet': {
      const fLabel = (FALLOFF_OPTIONS.find((o) => o.value === Number(falloff || 0))?.label || 'Smooth').split(' ')[0];
      return {
        primary: `${eff.shortLabel} · ${stackWindow} frames`,
        sub: `Tail fade: ${fLabel}`,
      };
    }
    case 'motion_blur':
      return {
        primary: `${eff.shortLabel} · ${stackWindow} frames`,
        sub: mode === 'motion_blur_ema' ? 'Smooth slow-shutter blend' : 'Uniform frame window',
      };
    case 'crowd_eraser': {
      const pOpt = ERASER_OPTIONS.find((o) => o.value === Number(persistence || 2)) || ERASER_OPTIONS[1];
      return {
        primary: eff.shortLabel,
        sub: `Strength: ${pOpt.label.split(' — ')[0]}`,
      };
    }
    case 'additive_glow': {
      const iLabel = (GLOW_INTENSITY_OPTIONS.find((o) => o.value === Number(intensity || 2))?.label || 'Balanced').split(' ')[0];
      return {
        primary: `${eff.shortLabel} · ${stackWindow} frames`,
        sub: `Intensity: ${iLabel}`,
      };
    }
    case 'chromatic_echo':
      return {
        primary: eff.shortLabel,
        sub: `Color offset: ${stackWindow} frames`,
      };
    case 'slit_scan': {
      const dirLabel = SLIT_DIRECTION_OPTIONS.find((o) => o.value === Number(direction || 0))?.label || 'Left → Right';
      const styleLabel = SLIT_STYLE_OPTIONS.find((o) => o.value === Number(slices || 0))?.label || 'Smooth Wave';
      return {
        primary: `${eff.shortLabel} · ${stackWindow} frames`,
        sub: `${dirLabel} · ${styleLabel}`,
      };
    }
    case 'chrono_echo': {
      const cnt = Number(echoCount || 5);
      const sLabel = (CHRONO_SENSITIVITY_OPTIONS.find((o) => o.value === Number(sensitivity || 2))?.label || 'Balanced').split(' ')[0];
      return {
        primary: `${eff.shortLabel} · ${cnt} clones`,
        sub: `Every ${stackWindow} frames · ${sLabel}`,
      };
    }
    case 'motion_glow': {
      const pLabel = GLOW_PALETTE_OPTIONS.find((o) => o.value === Number(palette || 0))?.label || 'Solar Gold';
      const bLabel = GLOW_BACKDROP_OPTIONS.find((o) => o.value === Number(backdrop || 0))?.label || 'Moody Landscape';
      return {
        primary: `${eff.shortLabel} · ${pLabel}`,
        sub: `${bLabel} · ${stackWindow} frames`,
      };
    }
    default:
      return { primary: eff.shortLabel, sub: '' };
  }
}
