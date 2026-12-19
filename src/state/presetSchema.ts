import {
  DEDICATED_INSTRUMENT_FX,
  getVoiceById,
  InspectorKnobSpec,
} from '../data/voices50';

export type TrackingMode = 'mono' | 'poly';
export type LatencyMode = 'live' | 'precision';
export type VoiceFilterMode = 'all' | 'serious' | 'funny';
export type EffectTarget = 'live' | 'doubler';

export type LiveEffectId =
  | 'inputGate'
  | 'tiltEq'
  | 'compressor'
  | 'saturation'
  | 'delay'
  | 'reverb'
  | 'width';

export type DoublerEffectId =
  | 'instrumentFx'
  | 'octaver'
  | 'formant'
  | 'realism'
  | 'humanize'
  | 'spread'
  | 'ducking'
  | 'novelty';

export interface EffectSlotState {
  amount: number; // 0..1 rail knob
  enabled: boolean;
  p1: number; // 0..1 inspector knob 1
  p2: number; // 0..1 inspector knob 2
  p3: number; // 0..1 inspector knob 3
}

export interface PluginState {
  schemaVersion: 1;
  power: boolean;
  voiceId: string;
  voiceFilter: VoiceFilterMode;
  mode: TrackingMode;
  latency: LatencyMode;
  mix: number; // 0..1 (0 = 100% DRY/LIVE, 1 = 100% WET/DOUBLER)
  sensitivity: number; // 0..1
  pitchConfidence: number; // 0..1 threshold
  inputGain: number; // 0..1 (maps -18dB .. +18dB)
  trackingDepth: number; // 0..1
  outputTrim: number; // 0..1 (maps -18dB .. +12dB)
  liveVol: number; // 0..1 independent post-FX, pre-mix Live bus level (never starves tracker)
  doublerVol: number; // 0..1 independent post-FX, pre-mix Doubler voice bus level
  liveMute: boolean; // Mutes live DAW output bus while keeping internal pitch/transient tracker fed
  doublerMute: boolean; // Mutes generated doubler output bus
  abTest: boolean; // True = compare bypassed dry signal
  deltaDiff: boolean; // True = audition wet minus dry difference
  selectedTarget: EffectTarget;
  selectedEffectId: LiveEffectId | DoublerEffectId;
  liveFx: Record<LiveEffectId, EffectSlotState>;
  doublerFx: Record<DoublerEffectId, EffectSlotState>;
}

export interface PresetRecord {
  id: string;
  name: string;
  factory: boolean;
  updatedAt: string;
  state: PluginState;
}

export interface EffectMetadata {
  id: LiveEffectId | DoublerEffectId;
  target: EffectTarget;
  shortLabel: string;
  title: string;
  familyContext: string;
  knobs: [InspectorKnobSpec, InspectorKnobSpec, InspectorKnobSpec];
}

export const LIVE_EFFECT_ORDER: LiveEffectId[] = [
  'inputGate',
  'tiltEq',
  'compressor',
  'saturation',
  'delay',
  'reverb',
  'width',
];

export const DOUBLER_EFFECT_ORDER: DoublerEffectId[] = [
  'instrumentFx',
  'octaver',
  'formant',
  'realism',
  'humanize',
  'spread',
  'ducking',
  'novelty',
];

export const LIVE_EFFECT_SPECS: Record<LiveEffectId, EffectMetadata> = {
  inputGate: {
    id: 'inputGate',
    target: 'live',
    shortLabel: 'INPUT GATE',
    title: 'INPUT GATE',
    familyContext: 'LIVE INPUT CONDITIONER',
    knobs: [
      { label: 'THRESHOLD', steppedLabels: ['Soft', 'Tight', 'Hard'], defaultValue: 0.25 },
      { label: 'ATTACK', defaultValue: 0.2 },
      { label: 'RELEASE', defaultValue: 0.45 },
    ],
  },
  tiltEq: {
    id: 'tiltEq',
    target: 'live',
    shortLabel: 'TILT EQ',
    title: 'TILT EQ',
    familyContext: 'LIVE TONE SHAPER',
    knobs: [
      { label: 'TILT SLOPE', steppedLabels: ['Warm', 'Flat', 'Bright'], defaultValue: 0.5 },
      { label: 'PIVOT FREQ', defaultValue: 0.5 },
      { label: 'PRESENCE', defaultValue: 0.42 },
    ],
  },
  compressor: {
    id: 'compressor',
    target: 'live',
    shortLabel: 'COMPRESSOR',
    title: 'COMPRESSOR',
    familyContext: 'LIVE DYNAMICS STAGE',
    knobs: [
      { label: 'THRESHOLD', steppedLabels: ['Gentle', 'Studio', 'Squash'], defaultValue: 0.44 },
      { label: 'RATIO', defaultValue: 0.48 },
      { label: 'MAKEUP', defaultValue: 0.52 },
    ],
  },
  saturation: {
    id: 'saturation',
    target: 'live',
    shortLabel: 'SATURATION',
    title: 'TUBE SATURATION',
    familyContext: 'LIVE ANALOG DRIVE',
    knobs: [
      { label: 'STAGE', steppedLabels: ['Warm', 'Triode', 'Overdrive'], defaultValue: 0.35 },
      { label: 'TUBE BIAS', defaultValue: 0.48 },
      { label: 'TONE', defaultValue: 0.58 },
    ],
  },
  delay: {
    id: 'delay',
    target: 'live',
    shortLabel: 'DELAY',
    title: 'TAPE DELAY',
    familyContext: 'LIVE TIME EFFECTS',
    knobs: [
      { label: 'SYNC / TIME', steppedLabels: ['Slap', '1/8', '1/4'], defaultValue: 0.42 },
      { label: 'FEEDBACK', defaultValue: 0.36 },
      { label: 'TAPE DAMP', defaultValue: 0.52 },
    ],
  },
  reverb: {
    id: 'reverb',
    target: 'live',
    shortLabel: 'REVERB',
    title: 'SPRING REVERB',
    familyContext: 'LIVE SPACE ENGINE',
    knobs: [
      { label: 'TANK', steppedLabels: ['Room', 'Spring', 'Plate'], defaultValue: 0.45 },
      { label: 'DECAY', defaultValue: 0.48 },
      { label: 'DAMPING', defaultValue: 0.5 },
    ],
  },
  width: {
    id: 'width',
    target: 'live',
    shortLabel: 'WIDTH',
    title: 'STEREO WIDTH',
    familyContext: 'LIVE STEREO IMAGER',
    knobs: [
      { label: 'FIELD', steppedLabels: ['Mono', 'Natural', 'Wide'], defaultValue: 0.52 },
      { label: 'HAAS OFFSET', defaultValue: 0.38 },
      { label: 'MONO LOWS', defaultValue: 0.45 },
    ],
  },
};

export const DOUBLER_EFFECT_SPECS: Record<Exclude<DoublerEffectId, 'instrumentFx'>, EffectMetadata> = {
  octaver: {
    id: 'octaver',
    target: 'doubler',
    shortLabel: 'OCTAVER',
    title: 'HARMONIC OCTAVER',
    familyContext: 'DOUBLER PITCH ENGINE',
    knobs: [
      { label: 'VOICING', steppedLabels: ['-1 Oct', 'Unison', '+1 Oct'], defaultValue: 0.5 },
      { label: 'SUB LEVEL', defaultValue: 0.35 },
      { label: 'UPPER OCT', defaultValue: 0.28 },
    ],
  },
  formant: {
    id: 'formant',
    target: 'doubler',
    shortLabel: 'FORMANT',
    title: 'FORMANT SHAPER',
    familyContext: 'DOUBLER RESONANCE STAGE',
    knobs: [
      { label: 'SHIFT', steppedLabels: ['Dark', 'Neutral', 'Bright'], defaultValue: 0.5 },
      { label: 'RESONANCE', defaultValue: 0.46 },
      { label: 'VOWEL TILT', defaultValue: 0.5 },
    ],
  },
  realism: {
    id: 'realism',
    target: 'doubler',
    shortLabel: 'REALISM',
    title: 'ACOUSTIC REALISM',
    familyContext: 'DOUBLER ORGANIC MODELING',
    knobs: [
      { label: 'ARTICULATION', steppedLabels: ['Smooth', 'Live', 'Raw'], defaultValue: 0.54 },
      { label: 'AIR / BOW', defaultValue: 0.46 },
      { label: 'BODY MATCH', defaultValue: 0.58 },
    ],
  },
  humanize: {
    id: 'humanize',
    target: 'doubler',
    shortLabel: 'HUMANIZE',
    title: 'MICRO-HUMANIZE',
    familyContext: 'DOUBLER TIMING & DRIFT',
    knobs: [
      { label: 'FEEL', steppedLabels: ['Tight', 'Pocket', 'Loose'], defaultValue: 0.42 },
      { label: 'PITCH DRIFT', defaultValue: 0.36 },
      { label: 'FORMANT LAG', defaultValue: 0.38 },
    ],
  },
  spread: {
    id: 'spread',
    target: 'doubler',
    shortLabel: 'SPREAD',
    title: 'ENSEMBLE SPREAD',
    familyContext: 'DOUBLER STEREO CHORUS',
    knobs: [
      { label: 'STAGE', steppedLabels: ['Center', 'Duo', 'Wide'], defaultValue: 0.56 },
      { label: 'DETUNE', defaultValue: 0.38 },
      { label: 'MOD RATE', defaultValue: 0.42 },
    ],
  },
  ducking: {
    id: 'ducking',
    target: 'doubler',
    shortLabel: 'DUCKING',
    title: 'INPUT DUCKING',
    familyContext: 'DOUBLER SIDECHAIN DYNAMICS',
    knobs: [
      { label: 'CURVE', steppedLabels: ['Subtle', 'Vocal', 'Pump'], defaultValue: 0.38 },
      { label: 'THRESHOLD', defaultValue: 0.46 },
      { label: 'RECOVERY', defaultValue: 0.44 },
    ],
  },
  novelty: {
    id: 'novelty',
    target: 'doubler',
    shortLabel: 'NOVELTY',
    title: 'NOVELTY CHARACTER',
    familyContext: 'DOUBLER EXPRESSIVE MOD',
    knobs: [
      { label: 'FLAVOR', steppedLabels: ['Clean', 'Quirk', 'Wild'], defaultValue: 0.22 },
      { label: 'PITCH BEND', defaultValue: 0.34 },
      { label: 'SAFE CAP', defaultValue: 0.7 },
    ],
  },
};

export function resolveSelectedEffectMetadata(
  target: EffectTarget,
  effectId: LiveEffectId | DoublerEffectId,
  voiceId: string
): EffectMetadata {
  if (target === 'live') {
    return LIVE_EFFECT_SPECS[effectId as LiveEffectId] ?? LIVE_EFFECT_SPECS.compressor;
  }
  if (effectId === 'instrumentFx') {
    const voice = getVoiceById(voiceId);
    const dedicated = DEDICATED_INSTRUMENT_FX[voice.family];
    return {
      id: 'instrumentFx',
      target: 'doubler',
      shortLabel: 'INSTRUMENT FX',
      title: dedicated.effectName,
      familyContext: dedicated.familyLabel,
      knobs: dedicated.knobs,
    };
  }
  return (
    DOUBLER_EFFECT_SPECS[effectId as Exclude<DoublerEffectId, 'instrumentFx'>] ??
    DOUBLER_EFFECT_SPECS.humanize
  );
}

/**
 * Deterministic JUCE 8 APVTS parameter IDs (`dupliphony.*`)
 */
export const APVTS_PARAM_IDS = {
  power: 'dupliphony.global.power',
  voiceId: 'dupliphony.global.voice_id',
  voiceFilter: 'dupliphony.global.voice_filter',
  mode: 'dupliphony.global.tracking_mode',
  latency: 'dupliphony.global.latency_mode',
  mix: 'dupliphony.global.mix',
  sensitivity: 'dupliphony.global.sensitivity',
  pitchConfidence: 'dupliphony.global.pitch_confidence',
  inputGain: 'dupliphony.global.input_gain',
  trackingDepth: 'dupliphony.global.tracking_depth',
  outputTrim: 'dupliphony.global.output_trim',
  liveVol: 'dupliphony.global.live_vol',
  doublerVol: 'dupliphony.global.doubler_vol',
  liveMute: 'dupliphony.global.live_mute',
  doublerMute: 'dupliphony.global.doubler_mute',
  abTest: 'dupliphony.global.ab_test',
  deltaDiff: 'dupliphony.global.delta_diff',
  liveFx: (fx: LiveEffectId, field: keyof EffectSlotState) =>
    `dupliphony.live.${fx}.${field}`,
  doublerFx: (fx: DoublerEffectId, field: keyof EffectSlotState) =>
    `dupliphony.doubler.${fx}.${field}`,
} as const;

export function flattenStateToApvts(state: PluginState): Record<string, number | boolean | string> {
  const flat: Record<string, number | boolean | string> = {
    [APVTS_PARAM_IDS.power]: state.power,
    [APVTS_PARAM_IDS.voiceId]: state.voiceId,
    [APVTS_PARAM_IDS.voiceFilter]: state.voiceFilter,
    [APVTS_PARAM_IDS.mode]: state.mode,
    [APVTS_PARAM_IDS.latency]: state.latency,
    [APVTS_PARAM_IDS.mix]: state.mix,
    [APVTS_PARAM_IDS.sensitivity]: state.sensitivity,
    [APVTS_PARAM_IDS.pitchConfidence]: state.pitchConfidence,
    [APVTS_PARAM_IDS.inputGain]: state.inputGain,
    [APVTS_PARAM_IDS.trackingDepth]: state.trackingDepth,
    [APVTS_PARAM_IDS.outputTrim]: state.outputTrim,
    [APVTS_PARAM_IDS.liveVol]: state.liveVol,
    [APVTS_PARAM_IDS.doublerVol]: state.doublerVol,
    [APVTS_PARAM_IDS.liveMute]: state.liveMute,
    [APVTS_PARAM_IDS.doublerMute]: state.doublerMute,
    [APVTS_PARAM_IDS.abTest]: state.abTest,
    [APVTS_PARAM_IDS.deltaDiff]: state.deltaDiff,
  };

  for (const fx of LIVE_EFFECT_ORDER) {
    const slot = state.liveFx[fx];
    flat[APVTS_PARAM_IDS.liveFx(fx, 'amount')] = slot.amount;
    flat[APVTS_PARAM_IDS.liveFx(fx, 'enabled')] = slot.enabled;
    flat[APVTS_PARAM_IDS.liveFx(fx, 'p1')] = slot.p1;
    flat[APVTS_PARAM_IDS.liveFx(fx, 'p2')] = slot.p2;
    flat[APVTS_PARAM_IDS.liveFx(fx, 'p3')] = slot.p3;
  }

  for (const fx of DOUBLER_EFFECT_ORDER) {
    const slot = state.doublerFx[fx];
    flat[APVTS_PARAM_IDS.doublerFx(fx, 'amount')] = slot.amount;
    flat[APVTS_PARAM_IDS.doublerFx(fx, 'enabled')] = slot.enabled;
    flat[APVTS_PARAM_IDS.doublerFx(fx, 'p1')] = slot.p1;
    flat[APVTS_PARAM_IDS.doublerFx(fx, 'p2')] = slot.p2;
    flat[APVTS_PARAM_IDS.doublerFx(fx, 'p3')] = slot.p3;
  }

  return flat;
}

export function createDefaultPluginState(overrides?: Partial<PluginState>): PluginState {
  const base: PluginState = {
    schemaVersion: 1,
    power: true,
    voiceId: 'whistle',
    voiceFilter: 'serious',
    mode: 'mono',
    latency: 'live',
    mix: 0.56,
    sensitivity: 0.62,
    pitchConfidence: 0.42,
    inputGain: 0.58,
    trackingDepth: 0.72,
    outputTrim: 0.68,
    liveVol: 0.78,
    doublerVol: 0.78,
    liveMute: false,
    doublerMute: false,
    abTest: false,
    deltaDiff: false,
    selectedTarget: 'doubler',
    selectedEffectId: 'instrumentFx',
    liveFx: {
      inputGate: { amount: 0.18, enabled: true, p1: 0.22, p2: 0.2, p3: 0.45 },
      tiltEq: { amount: 0.52, enabled: true, p1: 0.52, p2: 0.5, p3: 0.44 },
      compressor: { amount: 0.36, enabled: true, p1: 0.44, p2: 0.48, p3: 0.52 },
      saturation: { amount: 0.24, enabled: false, p1: 0.35, p2: 0.48, p3: 0.58 },
      delay: { amount: 0.22, enabled: true, p1: 0.42, p2: 0.34, p3: 0.52 },
      reverb: { amount: 0.28, enabled: true, p1: 0.45, p2: 0.46, p3: 0.5 },
      width: { amount: 0.52, enabled: true, p1: 0.52, p2: 0.38, p3: 0.45 },
    },
    doublerFx: {
      instrumentFx: { amount: 0.62, enabled: true, p1: 0.48, p2: 0.52, p3: 0.46 },
      octaver: { amount: 0.26, enabled: false, p1: 0.5, p2: 0.36, p3: 0.28 },
      formant: { amount: 0.5, enabled: true, p1: 0.5, p2: 0.46, p3: 0.5 },
      realism: { amount: 0.64, enabled: true, p1: 0.56, p2: 0.48, p3: 0.6 },
      humanize: { amount: 0.38, enabled: true, p1: 0.42, p2: 0.36, p3: 0.38 },
      spread: { amount: 0.54, enabled: true, p1: 0.56, p2: 0.38, p3: 0.42 },
      ducking: { amount: 0.22, enabled: false, p1: 0.38, p2: 0.46, p3: 0.44 },
      novelty: { amount: 0.16, enabled: false, p1: 0.25, p2: 0.36, p3: 0.72 },
    },
  };

  if (!overrides) return base;
  return {
    ...base,
    ...overrides,
    liveFx: { ...base.liveFx, ...(overrides.liveFx ?? {}) },
    doublerFx: { ...base.doublerFx, ...(overrides.doublerFx ?? {}) },
  };
}

export const FACTORY_PRESETS: PresetRecord[] = [
  {
    id: 'factory_whistle_studio',
    name: 'Studio Whistle Double',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'whistle',
      voiceFilter: 'serious',
      mix: 0.56,
      selectedTarget: 'doubler',
      selectedEffectId: 'instrumentFx',
    }),
  },
  {
    id: 'factory_crunch_guitar',
    name: 'British Crunch Twin',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'electric_guitar',
      voiceFilter: 'serious',
      mix: 0.62,
      selectedTarget: 'doubler',
      selectedEffectId: 'instrumentFx',
      doublerFx: {
        ...createDefaultPluginState().doublerFx,
        instrumentFx: { amount: 0.76, enabled: true, p1: 0.54, p2: 0.68, p3: 0.6 },
        humanize: { amount: 0.46, enabled: true, p1: 0.52, p2: 0.4, p3: 0.35 },
        spread: { amount: 0.72, enabled: true, p1: 0.72, p2: 0.48, p3: 0.45 },
      },
    }),
  },
  {
    id: 'factory_velvet_strings',
    name: 'Chamber String Layer',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'string_section',
      voiceFilter: 'serious',
      mode: 'poly',
      latency: 'precision',
      mix: 0.68,
      doublerFx: {
        ...createDefaultPluginState().doublerFx,
        instrumentFx: { amount: 0.74, enabled: true, p1: 0.66, p2: 0.44, p3: 0.68 },
        realism: { amount: 0.78, enabled: true, p1: 0.64, p2: 0.58, p3: 0.7 },
        spread: { amount: 0.82, enabled: true, p1: 0.84, p2: 0.52, p3: 0.4 },
      },
    }),
  },
  {
    id: 'factory_brass_horns',
    name: 'Soul Brass Section',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'brass_section',
      voiceFilter: 'serious',
      mix: 0.64,
      doublerFx: {
        ...createDefaultPluginState().doublerFx,
        instrumentFx: { amount: 0.72, enabled: true, p1: 0.58, p2: 0.54, p3: 0.66 },
        octaver: { amount: 0.34, enabled: true, p1: 0.32, p2: 0.44, p3: 0.24 },
      },
    }),
  },
  {
    id: 'factory_sub_bass',
    name: 'Sub Octave Funk Bass',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'bass_guitar',
      voiceFilter: 'serious',
      mix: 0.6,
      doublerFx: {
        ...createDefaultPluginState().doublerFx,
        instrumentFx: { amount: 0.7, enabled: true, p1: 0.62, p2: 0.78, p3: 0.58 },
        octaver: { amount: 0.55, enabled: true, p1: 0.18, p2: 0.74, p3: 0.12 },
      },
    }),
  },
  {
    id: 'factory_duck_novelty',
    name: 'Cartoon Duck Quacker',
    factory: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: createDefaultPluginState({
      voiceId: 'duck_quack',
      voiceFilter: 'funny',
      mix: 0.72,
      doublerFx: {
        ...createDefaultPluginState().doublerFx,
        instrumentFx: { amount: 0.74, enabled: true, p1: 0.64, p2: 0.78, p3: 0.38 },
        novelty: { amount: 0.66, enabled: true, p1: 0.62, p2: 0.58, p3: 0.68 },
      },
    }),
  },
];

const STORAGE_KEY_PRESETS = 'dupliphony.presets.v1';
const STORAGE_KEY_ACTIVE_STATE = 'dupliphony.activeState.v1';
const STORAGE_KEY_ACTIVE_PRESET_ID = 'dupliphony.activePresetId.v1';

export function loadStoredPresets(): PresetRecord[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_PRESETS);
    if (!raw) return [...FACTORY_PRESETS];
    const parsed = JSON.parse(raw) as PresetRecord[];
    if (!Array.isArray(parsed)) return [...FACTORY_PRESETS];

    // Always ensure built-in factory presets remain intact & first
    const userOnly = parsed.filter((p) => !p.factory && p.id && p.name && p.state);
    return [...FACTORY_PRESETS, ...userOnly];
  } catch {
    return [...FACTORY_PRESETS];
  }
}

export function saveStoredPresets(presets: PresetRecord[]): void {
  try {
    const userOnly = presets.filter((p) => !p.factory);
    window.localStorage.setItem(STORAGE_KEY_PRESETS, JSON.stringify(userOnly));
  } catch {
    // Storage quota or restricted iframe fallback
  }
}

export function loadActivePluginState(): { state: PluginState; presetId: string } {
  try {
    const savedPresetId = window.localStorage.getItem(STORAGE_KEY_ACTIVE_PRESET_ID) || FACTORY_PRESETS[0].id;
    const rawState = window.localStorage.getItem(STORAGE_KEY_ACTIVE_STATE);
    if (!rawState) {
      return { state: createDefaultPluginState(), presetId: FACTORY_PRESETS[0].id };
    }
    const parsed = JSON.parse(rawState) as Partial<PluginState>;
    return {
      state: createDefaultPluginState(parsed),
      presetId: savedPresetId,
    };
  } catch {
    return { state: createDefaultPluginState(), presetId: FACTORY_PRESETS[0].id };
  }
}

export function persistActivePluginState(state: PluginState, presetId: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY_ACTIVE_STATE, JSON.stringify(state));
    window.localStorage.setItem(STORAGE_KEY_ACTIVE_PRESET_ID, presetId);
  } catch {
    // Ignore storage failures
  }
}
