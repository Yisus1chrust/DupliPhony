import { VoiceDefinition, VoiceFamilyId } from '../data/voices50';

export type SynthArchitecture =
  | 'plucked_string'
  | 'electric_guitar'
  | 'bass_sub'
  | 'fm_keys_mallet'
  | 'organ_drawbar'
  | 'bowed_strings'
  | 'brass_reed'
  | 'flute_whistle'
  | 'synth_hybrid'
  | 'vocal_choir'
  | 'novelty_custom';

export function resolveSynthArchitecture(voice: VoiceDefinition): SynthArchitecture {
  if (voice.category === 'funny') return 'novelty_custom';
  const fam: VoiceFamilyId = voice.family;
  switch (fam) {
    case 'electric_guitar':
      return 'electric_guitar';
    case 'acoustic_guitar':
      return 'plucked_string';
    case 'bass':
      return 'bass_sub';
    case 'piano_ep_clav':
      return 'fm_keys_mallet';
    case 'plucked_mallets':
      if (
        voice.id === 'harp' ||
        voice.id === 'banjo' ||
        voice.id === 'harpsichord' ||
        voice.id === 'plucked_world_sitar'
      ) {
        return 'plucked_string';
      }
      return 'fm_keys_mallet';
    case 'organs_mellotron':
      return 'organ_drawbar';
    case 'strings':
      return 'bowed_strings';
    case 'sax_brass':
      return 'brass_reed';
    case 'flutes_whistle':
      return 'flute_whistle';
    case 'synths':
      return 'synth_hybrid';
    case 'vocal_choir':
      return 'vocal_choir';
    default:
      return 'synth_hybrid';
  }
}

export function createWaveShaperCurve(
  mode: 'soft' | 'triode' | 'kazoo' | 'sitar' | 'master_soft',
  amount = 0.5
): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);

  if (mode === 'master_soft') {
    // Transparent soft-knee master cushion before brickwall limiter
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = Math.tanh(x * 1.18) / Math.tanh(1.18);
    }
    return curve;
  }

  if (mode === 'kazoo') {
    // Asymmetric buzzing wax-paper membrane rectifier/clipper
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      const buzz = Math.tanh(x * (7 + amount * 14)) + 0.28 * Math.sin(x * Math.PI * 3);
      curve[i] = Math.max(-0.95, Math.min(0.95, buzz * 0.78));
    }
    return curve;
  }

  if (mode === 'sitar') {
    // Jawari curved-bridge metallic harmonic fold
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = Math.tanh(x * 3.5) * 0.75 + Math.sin(x * Math.PI * 2.5) * 0.22;
    }
    return curve;
  }

  const k = mode === 'triode' ? 1.5 + amount * 28 : 1 + amount * 12;
  const norm = Math.tanh(k) || 1;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    const asym = mode === 'triode' ? 0.1 * amount * x * x : 0;
    curve[i] = Math.tanh(x * k + asym) / norm;
  }
  return curve;
}

export interface MultiStageVoiceSlot {
  // Core oscillators (carrier, harmonic/detune, FM modulator, sub/5th)
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  oscC: OscillatorNode;
  oscMod: OscillatorNode;
  oscSub: OscillatorNode;
  oscOctUp: OscillatorNode;

  gainA: GainNode;
  gainB: GainNode;
  gainC: GainNode;
  modIndexGain: GainNode;
  gainSub: GainNode;
  gainOctUp: GainNode;

  // Dynamic excitation & Karplus-Strong / Comb resonator
  pluckNoiseGain: GainNode;
  pluckFilter: BiquadFilterNode;
  combDelay: DelayNode;
  combFeedback: GainNode;
  combDamp: BiquadFilterNode;
  combWet: GainNode;
  directOscMix: GainNode;

  // Per-voice dynamic filter + dual formant vowel resonators
  dynFilter: BiquadFilterNode;
  voiceFormant1: BiquadFilterNode;
  voiceFormant2: BiquadFilterNode;
  voiceShaper: WaveShaperNode;

  // Per-voice AM rattle/tremolo LFO (Duck Quack, Dog Bark growl, Vibraphone motor, Organ Leslie)
  amLfo: OscillatorNode;
  amDepth: GainNode;
  amNode: GainNode;

  // Clean envelope + poly voice-steal fade gain + panner
  envGain: GainNode;
  polyScaleGain: GainNode;
  panner: StereoPannerNode;

  // State tracking for smooth voice stealing & onset contours
  currentFreq: number;
  lastOnsetTime: number;
  active: boolean;
  stealUntilTime: number;
}

export function createMultiStageVoiceSlot(
  ctx: AudioContext,
  noiseSource: AudioBufferSourceNode,
  vibratoGain: GainNode,
  driftGain: GainNode,
  destination: AudioNode,
  slotIndex: number
): MultiStageVoiceSlot {
  const oscA = ctx.createOscillator();
  const oscB = ctx.createOscillator();
  const oscC = ctx.createOscillator();
  const oscMod = ctx.createOscillator();
  const oscSub = ctx.createOscillator();
  const oscOctUp = ctx.createOscillator();

  const gainA = ctx.createGain();
  const gainB = ctx.createGain();
  const gainC = ctx.createGain();
  const modIndexGain = ctx.createGain();
  const gainSub = ctx.createGain();
  const gainOctUp = ctx.createGain();

  // Initialize gains silently to avoid boot pops
  gainA.gain.value = 0.5;
  gainB.gain.value = 0.25;
  gainC.gain.value = 0;
  modIndexGain.gain.value = 0;
  gainSub.gain.value = 0;
  gainOctUp.gain.value = 0;

  // FM modulation routed to carrier A frequency
  oscMod.connect(modIndexGain);
  modIndexGain.connect(oscA.frequency);

  // Vibrato + organic drift to pitched oscillators
  vibratoGain.connect(oscA.detune);
  vibratoGain.connect(oscB.detune);
  driftGain.connect(oscA.detune);
  driftGain.connect(oscB.detune);

  // Noise excitation branch (pluck/hammer/bow/chiff burst)
  const pluckFilter = ctx.createBiquadFilter();
  pluckFilter.type = 'bandpass';
  pluckFilter.frequency.value = 1800;
  pluckFilter.Q.value = 1.4;
  const pluckNoiseGain = ctx.createGain();
  pluckNoiseGain.gain.value = 0;
  noiseSource.connect(pluckFilter);
  pluckFilter.connect(pluckNoiseGain);

  // Sum excitation + oscillators
  const oscSum = ctx.createGain();
  oscA.connect(gainA);
  oscB.connect(gainB);
  oscC.connect(gainC);
  oscSub.connect(gainSub);
  oscOctUp.connect(gainOctUp);

  gainA.connect(oscSum);
  gainB.connect(oscSum);
  gainC.connect(oscSum);
  gainSub.connect(oscSum);
  gainOctUp.connect(oscSum);
  pluckNoiseGain.connect(oscSum);

  // Karplus-Strong / Kazoo Comb Resonator (parallel with direct oscillators)
  const combDelay = ctx.createDelay(0.1);
  combDelay.delayTime.value = 0.0045;
  const combDamp = ctx.createBiquadFilter();
  combDamp.type = 'lowpass';
  combDamp.frequency.value = 3200;
  const combFeedback = ctx.createGain();
  combFeedback.gain.value = 0;
  const combWet = ctx.createGain();
  combWet.gain.value = 0;

  const directOscMix = ctx.createGain();
  directOscMix.gain.value = 1;

  oscSum.connect(directOscMix);
  oscSum.connect(combDelay);
  combDelay.connect(combDamp);
  combDamp.connect(combFeedback);
  combFeedback.connect(combDelay);
  combDamp.connect(combWet);

  // Dynamic filter -> Shaper -> Dual Voice Formant Filters -> AM -> Env -> PolyScale -> Pan
  const dynFilter = ctx.createBiquadFilter();
  dynFilter.type = 'lowpass';
  dynFilter.frequency.value = 5000;
  dynFilter.Q.value = 1.0;

  const voiceShaper = ctx.createWaveShaper();
  voiceShaper.oversample = '2x';
  voiceShaper.curve = createWaveShaperCurve('soft', 0.1);

  const voiceFormant1 = ctx.createBiquadFilter();
  voiceFormant1.type = 'peaking';
  voiceFormant1.frequency.value = 900;
  voiceFormant1.Q.value = 2.0;
  voiceFormant1.gain.value = 4;

  const voiceFormant2 = ctx.createBiquadFilter();
  voiceFormant2.type = 'peaking';
  voiceFormant2.frequency.value = 2200;
  voiceFormant2.Q.value = 2.2;
  voiceFormant2.gain.value = 3;

  // AM tremolo / rattle stage
  const amNode = ctx.createGain();
  amNode.gain.value = 1.0;
  const amLfo = ctx.createOscillator();
  amLfo.frequency.value = 5.5;
  const amDepth = ctx.createGain();
  amDepth.gain.value = 0;
  amLfo.connect(amDepth);
  amDepth.connect(amNode.gain);

  const envGain = ctx.createGain();
  envGain.gain.value = 0;

  const polyScaleGain = ctx.createGain();
  polyScaleGain.gain.value = 1.0;

  const panner = ctx.createStereoPanner();
  panner.pan.value = slotIndex === 0 ? 0 : slotIndex === 1 ? -0.32 : 0.32;

  directOscMix.connect(dynFilter);
  combWet.connect(dynFilter);
  dynFilter.connect(voiceShaper);
  voiceShaper.connect(voiceFormant1);
  voiceFormant1.connect(voiceFormant2);
  voiceFormant2.connect(amNode);
  amNode.connect(envGain);
  envGain.connect(polyScaleGain);
  polyScaleGain.connect(panner);
  panner.connect(destination);

  oscA.frequency.value = 220;
  oscB.frequency.value = 440;
  oscC.frequency.value = 330;
  oscMod.frequency.value = 440;
  oscSub.frequency.value = 110;
  oscOctUp.frequency.value = 440;

  oscA.start();
  oscB.start();
  oscC.start();
  oscMod.start();
  oscSub.start();
  oscOctUp.start();
  amLfo.start();

  return {
    oscA,
    oscB,
    oscC,
    oscMod,
    oscSub,
    oscOctUp,
    gainA,
    gainB,
    gainC,
    modIndexGain,
    gainSub,
    gainOctUp,
    pluckNoiseGain,
    pluckFilter,
    combDelay,
    combFeedback,
    combDamp,
    combWet,
    directOscMix,
    dynFilter,
    voiceFormant1,
    voiceFormant2,
    voiceShaper,
    amLfo,
    amDepth,
    amNode,
    envGain,
    polyScaleGain,
    panner,
    currentFreq: 220,
    lastOnsetTime: 0,
    active: false,
    stealUntilTime: 0,
  };
}

/**
 * Configures a voice slot's static/family timbre topology whenever voice or Instrument FX changes.
 */
export function configureSlotForVoice(
  slot: MultiStageVoiceSlot,
  voice: VoiceDefinition,
  now: number,
  instAmt: number,
  instP1: number,
  instP2: number,
  instP3: number,
  subLvl: number,
  octUpLvl: number
): void {
  const arch = resolveSynthArchitecture(voice);
  const r = voice.recipe;

  // Defaults reset smoothly
  slot.combFeedback.gain.setTargetAtTime(0, now, 0.02);
  slot.combWet.gain.setTargetAtTime(0, now, 0.02);
  slot.directOscMix.gain.setTargetAtTime(1.0, now, 0.02);
  slot.amDepth.gain.setTargetAtTime(0, now, 0.02);
  slot.modIndexGain.gain.setTargetAtTime(0, now, 0.02);
  slot.gainSub.gain.setTargetAtTime(subLvl, now, 0.02);
  slot.gainOctUp.gain.setTargetAtTime(octUpLvl, now, 0.02);
  slot.voiceFormant1.type = 'peaking';
  slot.voiceFormant2.type = 'peaking';
  slot.dynFilter.type = 'lowpass';
  slot.dynFilter.Q.setTargetAtTime(1.0, now, 0.025);

  if (arch === 'plucked_string') {
    // Karplus-Strong resonant comb + plucked string harmonics
    slot.oscA.type = voice.id === 'harp' ? 'triangle' : 'sawtooth';
    slot.oscB.type = voice.id === 'harpsichord' ? 'square' : 'triangle';
    slot.oscC.type = 'sine';
    slot.gainA.gain.setTargetAtTime(0.38, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.24, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.12, now, 0.02);

    // Tuned waveguide comb feedback
    const fb = voice.id === 'banjo' ? 0.52 : voice.id === 'harp' ? 0.72 : 0.64;
    slot.combFeedback.gain.setTargetAtTime(fb, now, 0.02);
    slot.combWet.gain.setTargetAtTime(0.68, now, 0.02);
    slot.directOscMix.gain.setTargetAtTime(0.55, now, 0.02);
    slot.combDamp.frequency.setTargetAtTime(
      voice.id === 'harp' ? 2400 : voice.id === 'banjo' ? 4800 : 3200 + instP3 * 2200,
      now,
      0.025
    );

    slot.voiceShaper.curve =
      voice.id === 'plucked_world_sitar'
        ? createWaveShaperCurve('sitar', 0.7)
        : createWaveShaperCurve('soft', 0.14);

    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.Q.setTargetAtTime(voice.id === 'banjo' ? 3.8 : 2.1, now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(voice.id === 'banjo' ? 8 : 5, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(r.formantHz[1], now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(4, now, 0.025);
    return;
  }

  if (arch === 'electric_guitar') {
    // Tube amp voiced electric guitar / pedal steel
    slot.oscA.type = 'sawtooth';
    slot.oscB.type = 'square';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(0.45, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.22 + instP1 * 0.28, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.2, now, 0.02);

    slot.combFeedback.gain.setTargetAtTime(0.36, now, 0.02);
    slot.combWet.gain.setTargetAtTime(0.32, now, 0.02);
    slot.directOscMix.gain.setTargetAtTime(0.82, now, 0.02);

    const ampDrive = 0.25 + instP1 * 0.4 + instP2 * 0.45 * instAmt;
    slot.voiceShaper.curve = createWaveShaperCurve('triode', ampDrive);
    // Guitar 4x12 cab rolloff & mid honk
    slot.dynFilter.frequency.setTargetAtTime(2200 + instP3 * 3600, now, 0.025);
    slot.dynFilter.Q.setTargetAtTime(1.5, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(780, now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(5 + instP1 * 4, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(2450, now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(4, now, 0.025);
    return;
  }

  if (arch === 'bass_sub') {
    // Dual-oscillator + deep pure sub sine + punchy dynamic lowpass
    slot.oscA.type = voice.id === 'upright_double_bass' ? 'triangle' : 'sawtooth';
    slot.oscB.type = 'sine';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(voice.id === 'upright_double_bass' ? 0.48 : 0.42, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.55 + instP2 * 0.35, now, 0.02); // thick fundamental weight
    slot.gainC.gain.setTargetAtTime(0.18, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.2 + instP1 * 0.3);
    slot.dynFilter.frequency.setTargetAtTime(
      voice.id === 'upright_double_bass' ? 780 : 950 + instP3 * 2200,
      now,
      0.025
    );
    slot.dynFilter.Q.setTargetAtTime(2.2, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(voice.id === 'upright_double_bass' ? 190 : 260, now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(6, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(860, now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(3 + instP3 * 4, now, 0.025);
    return;
  }

  if (arch === 'fm_keys_mallet') {
    // FM Tine / Bar / Hammer model (Piano, E-Piano, Clavinet, Marimba, Vibes, Steel Drum, Kalimba, Celesta)
    slot.oscA.type = voice.id === 'clavinet' ? 'sawtooth' : 'sine';
    slot.oscB.type = 'triangle';
    slot.oscC.type = 'sine';
    slot.oscMod.type = 'sine';
    slot.gainA.gain.setTargetAtTime(0.68, now, 0.02);
    slot.gainB.gain.setTargetAtTime(voice.id === 'clavinet' ? 0.36 : 0.16, now, 0.02);
    slot.gainC.gain.setTargetAtTime(voice.id === 'celesta_glockenspiel' ? 0.25 : 0.08, now, 0.02);

    if (voice.id === 'vibraphone') {
      slot.amLfo.frequency.setTargetAtTime(5.6, now, 0.02);
      slot.amDepth.gain.setTargetAtTime(0.24, now, 0.02);
    } else if (voice.id === 'piano_electric_piano' && instP1 > 0.33 && instP1 < 0.72) {
      // Subtle Rhodes tremolo
      slot.amLfo.frequency.setTargetAtTime(4.2, now, 0.02);
      slot.amDepth.gain.setTargetAtTime(0.14, now, 0.02);
    }

    slot.voiceShaper.curve = createWaveShaperCurve(
      'soft',
      voice.id === 'clavinet' ? 0.45 : 0.12 + instP2 * 0.25
    );
    slot.dynFilter.frequency.setTargetAtTime(2800 + instP3 * 4400, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(4, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(r.formantHz[1], now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(4, now, 0.025);
    return;
  }

  if (arch === 'organ_drawbar') {
    // Additive drawbars (8', 4', 2-2/3' quint) + Leslie rotary AM / Mellotron tape flutter
    slot.oscA.type = voice.id === 'accordion' ? 'sawtooth' : 'sine';
    slot.oscB.type = voice.id === 'mellotron_tape_keys' ? 'triangle' : 'sine';
    slot.oscC.type = 'sine';
    slot.gainA.gain.setTargetAtTime(0.46, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.32, now, 0.02);
    slot.gainC.gain.setTargetAtTime(voice.id === 'organ' ? 0.24 : 0.14, now, 0.02);

    const rotaryHz = voice.id === 'mellotron_tape_keys' ? 2.4 : 1.4 + instP2 * 5.8;
    slot.amLfo.frequency.setTargetAtTime(rotaryHz, now, 0.03);
    slot.amDepth.gain.setTargetAtTime(0.12 + instP2 * 0.22, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.22 + instAmt * 0.25);
    slot.dynFilter.frequency.setTargetAtTime(
      voice.id === 'mellotron_tape_keys' ? 2600 : 4800,
      now,
      0.025
    );
    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(4, now, 0.025);
    return;
  }

  if (arch === 'bowed_strings') {
    // 3-oscillator detuned saw ensemble + acoustic wood body resonance
    slot.oscA.type = 'sawtooth';
    slot.oscB.type = 'sawtooth';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(0.36, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.32, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.22, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.12);
    slot.dynFilter.frequency.setTargetAtTime(2400 + instP2 * 3000, now, 0.025);
    slot.dynFilter.Q.setTargetAtTime(1.4, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.Q.setTargetAtTime(2.8, now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(7, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(r.formantHz[1], now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(5, now, 0.025);
    return;
  }

  if (arch === 'brass_reed') {
    // Clarinet hollow square vs Oboe nasal vs Brass bright swell
    const isHollow = voice.id === 'clarinet' || voice.id === 'harmonica';
    slot.oscA.type = isHollow ? 'square' : 'sawtooth';
    slot.oscB.type = 'sawtooth';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(0.48, now, 0.02);
    slot.gainB.gain.setTargetAtTime(isHollow ? 0.12 : 0.34, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.16, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.2 + instP1 * 0.35);
    slot.dynFilter.frequency.setTargetAtTime(1600 + instP3 * 3600, now, 0.025);
    slot.dynFilter.Q.setTargetAtTime(2.0, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.Q.setTargetAtTime(r.formantQ, now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(7, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(r.formantHz[1], now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(5, now, 0.025);
    return;
  }

  if (arch === 'flute_whistle') {
    // Pure fundamental sine + subtle breath overtone (no buzzy saw!)
    slot.oscA.type = 'sine';
    slot.oscB.type = 'sine';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(0.76, now, 0.02);
    slot.gainB.gain.setTargetAtTime(voice.id === 'whistle' ? 0.08 : 0.22, now, 0.02);
    slot.gainC.gain.setTargetAtTime(voice.id === 'pan_flute_shakuhachi' ? 0.14 : 0.04, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.04);
    slot.dynFilter.frequency.setTargetAtTime(5200, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(r.formantHz[0], now, 0.025);
    slot.voiceFormant1.gain.setTargetAtTime(3.5, now, 0.025);
    slot.voiceFormant2.frequency.setTargetAtTime(r.formantHz[1], now, 0.025);
    slot.voiceFormant2.gain.setTargetAtTime(2, now, 0.025);
    return;
  }

  if (arch === 'vocal_choir') {
    // Rich vocal chordal choir with strong vowel formant peaks (Ooh / Aah / Choir)
    slot.oscA.type = 'sawtooth';
    slot.oscB.type = 'sawtooth';
    slot.oscC.type = 'triangle';
    slot.gainA.gain.setTargetAtTime(0.36, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.32, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.24, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.08);
    // Vowel morph: Ooh (320/800) -> Aah (720/1220) -> Eeh (360/2100)
    const f1 = instP1 < 0.33 ? 330 : instP1 < 0.67 ? 710 : 480;
    const f2 = instP1 < 0.33 ? 820 : instP1 < 0.67 ? 1240 : 1850;
    slot.dynFilter.frequency.setTargetAtTime(3200, now, 0.025);
    slot.voiceFormant1.frequency.setTargetAtTime(f1, now, 0.03);
    slot.voiceFormant1.Q.setTargetAtTime(5.2, now, 0.03);
    slot.voiceFormant1.gain.setTargetAtTime(11, now, 0.03);
    slot.voiceFormant2.frequency.setTargetAtTime(f2, now, 0.03);
    slot.voiceFormant2.Q.setTargetAtTime(4.8, now, 0.03);
    slot.voiceFormant2.gain.setTargetAtTime(9, now, 0.03);
    return;
  }

  if (arch === 'synth_hybrid') {
    slot.oscA.type = instP1 > 0.66 ? 'square' : 'sawtooth';
    slot.oscB.type = 'sawtooth';
    slot.oscC.type = 'square';
    slot.gainA.gain.setTargetAtTime(0.44, now, 0.02);
    slot.gainB.gain.setTargetAtTime(0.34, now, 0.02);
    slot.gainC.gain.setTargetAtTime(0.18, now, 0.02);
    slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.25 + instP2 * 0.45);
    slot.dynFilter.frequency.setTargetAtTime(1400 + instP2 * 4200, now, 0.025);
    slot.dynFilter.Q.setTargetAtTime(2.6 + instP2 * 4.0, now, 0.025);
    return;
  }

  // ================= NOVELTY / FUNNY INDIVIDUAL VOICES =================
  switch (r.noveltyMode) {
    case 'cat_meow':
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'triangle';
      slot.oscC.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.55, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.28, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.12, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.22);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(1450, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(2.4, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(6.8, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(13, now, 0.02);
      slot.voiceFormant2.Q.setTargetAtTime(6.2, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(11, now, 0.02);
      break;

    case 'duck_quack':
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'square';
      slot.oscC.type = 'sawtooth';
      slot.gainA.gain.setTargetAtTime(0.48, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.36, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.16, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('kazoo', 0.55);
      // Rapid 28 Hz nasal quack vocal-cord rattle
      slot.amLfo.frequency.setTargetAtTime(28, now, 0.02);
      slot.amDepth.gain.setTargetAtTime(0.45, now, 0.02);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(1350, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(3.6, now, 0.02);
      slot.voiceFormant1.frequency.setTargetAtTime(1120, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(7.2, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(14, now, 0.02);
      slot.voiceFormant2.frequency.setTargetAtTime(2380, now, 0.02);
      slot.voiceFormant2.Q.setTargetAtTime(6.0, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(10, now, 0.02);
      break;

    case 'slide_whistle':
      // Ultra-pure whistle sine + clean air hiss, zero distortion
      slot.oscA.type = 'sine';
      slot.oscB.type = 'sine';
      slot.oscC.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.84, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.05, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.01);
      slot.dynFilter.frequency.setTargetAtTime(6500, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(0, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(0, now, 0.02);
      break;

    case 'kazoo':
      // Buzzing comb-filtered wax-paper mirror membrane
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'square';
      slot.oscC.type = 'sawtooth';
      slot.gainA.gain.setTargetAtTime(0.52, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.38, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.22, now, 0.02);
      slot.combDelay.delayTime.setTargetAtTime(0.0029, now, 0.02);
      slot.combFeedback.gain.setTargetAtTime(0.68, now, 0.02);
      slot.combDamp.frequency.setTargetAtTime(4200, now, 0.02);
      slot.combWet.gain.setTargetAtTime(0.75, now, 0.02);
      slot.directOscMix.gain.setTargetAtTime(0.42, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('kazoo', 0.85);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(1480, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(2.6, now, 0.02);
      slot.voiceFormant1.frequency.setTargetAtTime(1420, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(11, now, 0.02);
      slot.voiceFormant2.frequency.setTargetAtTime(2950, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(8, now, 0.02);
      break;

    case 'clown_horn':
      // Detuned sour brassy 5th / minor-third honk reed
      slot.oscA.type = 'square';
      slot.oscB.type = 'sawtooth';
      slot.oscC.type = 'square'; // pitched at 1.47x sour fifth in trigger/update
      slot.gainA.gain.setTargetAtTime(0.46, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.32, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.44, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.72);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(1120, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(2.8, now, 0.02);
      slot.voiceFormant1.frequency.setTargetAtTime(920, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(5.5, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(12, now, 0.02);
      slot.voiceFormant2.frequency.setTargetAtTime(2150, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(9, now, 0.02);
      break;

    case 'dog_bark':
      // Guttural canine throat impulse + rough growl AM
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'square';
      slot.oscC.type = 'triangle';
      slot.gainA.gain.setTargetAtTime(0.55, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.34, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.22, now, 0.02);
      slot.amLfo.frequency.setTargetAtTime(34, now, 0.02);
      slot.amDepth.gain.setTargetAtTime(0.38, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.65);
      slot.dynFilter.frequency.setTargetAtTime(1350, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(3.2, now, 0.02);
      slot.voiceFormant1.frequency.setTargetAtTime(520, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(4.8, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(12, now, 0.02);
      slot.voiceFormant2.frequency.setTargetAtTime(1240, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(8, now, 0.02);
      break;

    case 'boing_harp':
      // Elastic mouth-harp spring twang + high-Q vowel sweep
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'square';
      slot.oscC.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.58, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.24, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.18, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('sitar', 0.6);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(980, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(7.5, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(8.0, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(13, now, 0.02);
      break;

    case 'laser_chirp':
      // High-index FM sci-fi zap
      slot.oscA.type = 'sine';
      slot.oscB.type = 'triangle';
      slot.oscC.type = 'sine';
      slot.oscMod.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.74, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.18, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.18);
      slot.dynFilter.frequency.setTargetAtTime(5800, now, 0.02);
      break;

    case 'vinyl_beep':
      // Broadcast radio tone burst + narrow AM telephone EQ
      slot.oscA.type = 'square';
      slot.oscB.type = 'sine';
      slot.oscC.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.44, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.42, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0, now, 0.02);
      slot.amLfo.frequency.setTargetAtTime(11.5, now, 0.02);
      slot.amDepth.gain.setTargetAtTime(0.42, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('triode', 0.45);
      slot.dynFilter.type = 'bandpass';
      slot.dynFilter.frequency.setTargetAtTime(1550, now, 0.02);
      slot.dynFilter.Q.setTargetAtTime(3.2, now, 0.02);
      break;

    case 'voice_sing':
    default:
      // Expressive human singing formant ("la-ah-oo")
      slot.oscA.type = 'sawtooth';
      slot.oscB.type = 'triangle';
      slot.oscC.type = 'sine';
      slot.gainA.gain.setTargetAtTime(0.52, now, 0.02);
      slot.gainB.gain.setTargetAtTime(0.28, now, 0.02);
      slot.gainC.gain.setTargetAtTime(0.16, now, 0.02);
      slot.voiceShaper.curve = createWaveShaperCurve('soft', 0.16);
      slot.dynFilter.frequency.setTargetAtTime(3400, now, 0.02);
      slot.voiceFormant1.Q.setTargetAtTime(6.0, now, 0.02);
      slot.voiceFormant1.gain.setTargetAtTime(13, now, 0.02);
      slot.voiceFormant2.Q.setTargetAtTime(5.5, now, 0.02);
      slot.voiceFormant2.gain.setTargetAtTime(11, now, 0.02);
      break;
  }
}

/**
 * Triggers family-specific onset transients, FM index decay, pluck noise bursts,
 * dynamic filter envelopes, and distinctive novelty pitch/vowel contours.
 */
export function triggerSlotOnsetContour(
  slot: MultiStageVoiceSlot,
  voice: VoiceDefinition,
  baseFreq: number,
  now: number,
  instP1: number,
  instP2: number,
  noveltyIntensity: number
): void {
  const arch = resolveSynthArchitecture(voice);
  const r = voice.recipe;
  slot.lastOnsetTime = now;

  // Cancel any stale automation on dynamic modulators cleanly
  slot.pluckNoiseGain.gain.cancelScheduledValues(now);
  slot.modIndexGain.gain.cancelScheduledValues(now);

  if (arch === 'plucked_string' || arch === 'electric_guitar') {
    // Pick / finger noise burst exciting the Karplus-Strong waveguide
    const burstPeak = arch === 'electric_guitar' ? 0.24 : 0.42;
    slot.pluckFilter.frequency.setTargetAtTime(
      Math.min(5800, Math.max(900, baseFreq * (arch === 'electric_guitar' ? 4.2 : 5.5))),
      now,
      0.008
    );
    slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
    slot.pluckNoiseGain.gain.linearRampToValueAtTime(burstPeak, now + 0.004);
    slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);

    // String brightness decay
    slot.dynFilter.frequency.cancelScheduledValues(now);
    slot.dynFilter.frequency.setValueAtTime(Math.min(7200, baseFreq * 8.5), now);
    slot.dynFilter.frequency.exponentialRampToValueAtTime(
      Math.max(850, baseFreq * 2.8),
      now + 0.22
    );
    return;
  }

  if (arch === 'bass_sub') {
    // Dynamic punchy lowpass filter envelope (Finger / Pick / Slap)
    const peakMult = instP1 > 0.66 ? 7.5 : instP1 > 0.33 ? 4.8 : 3.2;
    slot.dynFilter.frequency.cancelScheduledValues(now);
    slot.dynFilter.frequency.setValueAtTime(Math.min(4400, Math.max(420, baseFreq * peakMult)), now);
    slot.dynFilter.frequency.exponentialRampToValueAtTime(
      Math.max(220, baseFreq * 1.9),
      now + 0.14
    );
    // Subtle finger/slap click
    slot.pluckFilter.frequency.setTargetAtTime(1600, now, 0.008);
    slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
    slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.14 + instP1 * 0.22, now + 0.003);
    slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
    return;
  }

  if (arch === 'fm_keys_mallet') {
    // True FM metallic/tine/wood-bar transient index sweep + hammer strike
    const ratio =
      voice.id === 'marimba'
        ? 4.0
        : voice.id === 'vibraphone'
        ? 3.0
        : voice.id === 'celesta_glockenspiel'
        ? 2.76
        : voice.id === 'steel_drum'
        ? 2.0
        : voice.id === 'dulcimer_kalimba'
        ? 2.92
        : voice.id === 'clavinet'
        ? 1.5
        : instP1 > 0.33
        ? 3.0 // E-Piano tine
        : 2.0; // Acoustic Grand hammer

    slot.oscMod.frequency.setTargetAtTime(Math.min(9000, baseFreq * ratio), now, 0.006);
    const fmPeak = baseFreq * (voice.id === 'marimba' ? 1.8 : 2.6 + instP2 * 2.2);
    slot.modIndexGain.gain.setValueAtTime(fmPeak, now);
    slot.modIndexGain.gain.exponentialRampToValueAtTime(Math.max(8, baseFreq * 0.15), now + 0.16);

    // Wood/felt hammer impact burst
    slot.pluckFilter.frequency.setTargetAtTime(
      voice.id === 'marimba' ? 1100 : 2800,
      now,
      0.008
    );
    slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
    slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.28, now + 0.003);
    slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
    return;
  }

  if (arch === 'brass_reed') {
    // Expressive brass/sax lip-swell lowpass filter opening
    slot.dynFilter.frequency.cancelScheduledValues(now);
    slot.dynFilter.frequency.setValueAtTime(Math.max(420, baseFreq * 1.4), now);
    slot.dynFilter.frequency.exponentialRampToValueAtTime(
      Math.min(6200, baseFreq * 6.4),
      now + 0.085
    );
    return;
  }

  if (arch === 'flute_whistle') {
    // Short airy breath chiff burst on note onset
    slot.pluckFilter.frequency.setTargetAtTime(Math.min(5400, baseFreq * 2.4), now, 0.01);
    slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
    slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.24, now + 0.012);
    slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    return;
  }

  if (arch === 'organ_drawbar') {
    // Hammond key-click transient
    slot.pluckFilter.frequency.setTargetAtTime(3400, now, 0.005);
    slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
    slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.16 + instP2 * 0.14, now + 0.002);
    slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.014);
    return;
  }

  if (arch !== 'novelty_custom') return;

  // ================= DISTINCT NOVELTY ONSET CONTOURS =================
  const nScale = 0.65 + noveltyIntensity * 0.6;

  switch (r.noveltyMode) {
    case 'cat_meow': {
      // Unmistakable rising-then-falling "M-EE-AA-OO-W" pitch + dual-formant vowel sweep
      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscB.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(baseFreq * 0.86, now);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * (1.22 + 0.12 * nScale), now + 0.11);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, now + 0.36);

      slot.oscB.frequency.setValueAtTime(baseFreq * 1.72, now);
      slot.oscB.frequency.exponentialRampToValueAtTime(baseFreq * 2.44, now + 0.11);
      slot.oscB.frequency.exponentialRampToValueAtTime(baseFreq * 1.56, now + 0.36);

      slot.voiceFormant1.frequency.cancelScheduledValues(now);
      slot.voiceFormant1.frequency.setValueAtTime(420, now);
      slot.voiceFormant1.frequency.exponentialRampToValueAtTime(860, now + 0.12);
      slot.voiceFormant1.frequency.exponentialRampToValueAtTime(390, now + 0.36);

      slot.voiceFormant2.frequency.cancelScheduledValues(now);
      slot.voiceFormant2.frequency.setValueAtTime(2400, now);
      slot.voiceFormant2.frequency.exponentialRampToValueAtTime(1550, now + 0.15);
      slot.voiceFormant2.frequency.exponentialRampToValueAtTime(820, now + 0.36);
      break;
    }

    case 'duck_quack': {
      // Crisp staccato nasal quack drop + throat noise snap
      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(baseFreq * 1.24, now);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.84, now + 0.12);

      slot.dynFilter.frequency.cancelScheduledValues(now);
      slot.dynFilter.frequency.setValueAtTime(1850, now);
      slot.dynFilter.frequency.exponentialRampToValueAtTime(980, now + 0.13);

      slot.pluckFilter.frequency.setTargetAtTime(1350, now, 0.005);
      slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
      slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.32, now + 0.008);
      slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
      break;
    }

    case 'dog_bark': {
      // Punchy downward canine "WOOF!" pitch drop + husky breath burst
      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(baseFreq * 1.52, now);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.68, now + 0.13);

      slot.voiceFormant1.frequency.cancelScheduledValues(now);
      slot.voiceFormant1.frequency.setValueAtTime(720, now);
      slot.voiceFormant1.frequency.exponentialRampToValueAtTime(360, now + 0.13);

      slot.pluckFilter.frequency.setTargetAtTime(640, now, 0.005);
      slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
      slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.46, now + 0.006);
      slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      break;
    }

    case 'clown_horn': {
      // Squeeze-bulb abrupt brassy honk with sour 1.47x double-reed fifth
      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscC.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(baseFreq * 0.94, now);
      slot.oscA.frequency.linearRampToValueAtTime(baseFreq * 1.03, now + 0.04);
      slot.oscA.frequency.linearRampToValueAtTime(baseFreq * 0.97, now + 0.16);
      slot.oscC.frequency.setValueAtTime(baseFreq * 1.47, now);
      break;
    }

    case 'boing_harp': {
      // Elastic spring-wobble mouth-cavity formant sweep
      slot.dynFilter.frequency.cancelScheduledValues(now);
      slot.dynFilter.frequency.setValueAtTime(420, now);
      slot.dynFilter.frequency.exponentialRampToValueAtTime(2200, now + 0.06);
      slot.dynFilter.frequency.exponentialRampToValueAtTime(520, now + 0.16);
      slot.dynFilter.frequency.exponentialRampToValueAtTime(1650, now + 0.25);
      slot.dynFilter.frequency.exponentialRampToValueAtTime(680, now + 0.36);

      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(baseFreq * 0.72, now);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 1.18, now + 0.07);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.95, now + 0.18);
      slot.oscA.frequency.exponentialRampToValueAtTime(baseFreq * 1.04, now + 0.28);
      break;
    }

    case 'laser_chirp': {
      // Classic sci-fi exponential pitch zap + FM chirp
      slot.oscA.frequency.cancelScheduledValues(now);
      slot.oscA.frequency.setValueAtTime(Math.min(5200, baseFreq * 3.1), now);
      slot.oscA.frequency.exponentialRampToValueAtTime(Math.max(120, baseFreq * 0.55), now + 0.16);
      slot.oscMod.frequency.setTargetAtTime(baseFreq * 2.2, now, 0.005);
      slot.modIndexGain.gain.setValueAtTime(baseFreq * 2.4, now);
      slot.modIndexGain.gain.exponentialRampToValueAtTime(10, now + 0.15);
      break;
    }

    case 'voice_sing': {
      // Singing "da-aa-oo" vowel formant articulation
      slot.voiceFormant1.frequency.cancelScheduledValues(now);
      slot.voiceFormant1.frequency.setValueAtTime(460, now);
      slot.voiceFormant1.frequency.exponentialRampToValueAtTime(740, now + 0.07);
      slot.voiceFormant1.frequency.exponentialRampToValueAtTime(520, now + 0.28);

      slot.voiceFormant2.frequency.cancelScheduledValues(now);
      slot.voiceFormant2.frequency.setValueAtTime(1850, now);
      slot.voiceFormant2.frequency.exponentialRampToValueAtTime(1180, now + 0.08);
      slot.voiceFormant2.frequency.exponentialRampToValueAtTime(1480, now + 0.28);
      break;
    }

    case 'vinyl_beep': {
      // Vinyl pop click transient before radio tone
      slot.pluckFilter.frequency.setTargetAtTime(2900, now, 0.004);
      slot.pluckNoiseGain.gain.setValueAtTime(0.0001, now);
      slot.pluckNoiseGain.gain.linearRampToValueAtTime(0.38, now + 0.002);
      slot.pluckNoiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);
      break;
    }

    default:
      break;
  }
}
