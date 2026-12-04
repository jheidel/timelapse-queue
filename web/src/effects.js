// Metadata and friendly helpers for Photo Stacking & Effects.
// Ordered from classic everyday photography effects first to specialized modes.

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

export const STACKING_EFFECTS = [
  {
    id: 'lighten',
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
    label: 'Crowd & Traffic Eraser',
    shortLabel: 'Crowd Eraser',
    controlKind: 'crowd_eraser',
    defaultWindow: 30,
    shortDesc: 'Fades out passing hikers, cars, birds, and airplanes while keeping changing clouds and sunlight.',
    guideDesc:
      'Automatically filters out brief visitors who walk or drive through a steady tripod shot, leaving the landscape peaceful and empty while shadows, clouds, and sunset colors continue evolving naturally.',
    bestFor: 'Crowded viewpoints, busy trails, city landmarks, removing airplanes from night skies.',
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

export function estimateEffectMemoryMB(mode, width, height, windowVal, stackAll, skipVal) {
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
    case 'motion_blur':
      if (mode === 'motion_blur_avg') {
        const w = Math.max(2, windowVal || 12);
        bytes = px * (w * 3 + 12);
      } else {
        bytes = px * 12;
      }
      break;
    default:
      bytes = px * 6;
  }
  return Math.round(bytes / (1024 * 1024));
}

export function formatEffectSummary(mode, { stackWindow, stackAll, stackSkip, stackSkipCount, falloff, persistence } = {}) {
  const eff = getEffectById(mode);
  if (eff.controlKind === 'window_queue') {
    const primary = `${stackAll ? 'Stack all' : `${stackWindow} frames`} · ${eff.shortLabel}`;
    const sub = stackSkip && !stackAll ? `Stack frame skip: ${stackSkipCount}` : '';
    return { primary, sub };
  }
  if (eff.controlKind === 'comet') {
    const fLabel = (FALLOFF_OPTIONS.find((o) => o.value === Number(falloff || 0))?.label || 'Smooth').split(' ')[0];
    return {
      primary: `${eff.shortLabel} · ${stackWindow} frames`,
      sub: `Tail fade: ${fLabel}`,
    };
  }
  if (eff.controlKind === 'motion_blur') {
    return {
      primary: `${eff.shortLabel} · ${stackWindow} frames`,
      sub: mode === 'motion_blur_ema' ? 'Smooth slow-shutter blend' : 'Uniform frame window',
    };
  }
  if (eff.controlKind === 'crowd_eraser') {
    const pOpt = ERASER_OPTIONS.find((o) => o.value === Number(persistence || 2)) || ERASER_OPTIONS[1];
    return {
      primary: eff.shortLabel,
      sub: `Strength: ${pOpt.label.split(' — ')[0]}`,
    };
  }
  return { primary: eff.shortLabel, sub: '' };
}
