import { getVoiceById } from '../data/voices50';
import { PluginState } from '../state/presetSchema';
import { detectMonoPitchYIN, extractPolyHarmonicPeaks } from './pitchTracker';
import {
  configureSlotForVoice,
  createMultiStageVoiceSlot,
  createWaveShaperCurve,
  MultiStageVoiceSlot,
  resolveSynthArchitecture,
  triggerSlotOnsetContour,
} from './voiceSynthesis';

export type AudioInputSourceMode = 'demo' | 'mic' | 'file' | 'pad';

export type DemoRiffId = 'blues_lead' | 'whistle_melody' | 'funk_bass' | 'poly_chords';

export interface EngineTelemetry {
  running: boolean;
  inputRms: number;
  inputPeak: number;
  doublerRms: number;
  doublerPeak: number;
  detectedHz: number;
  polyHz: number[];
  confidence: number;
  latencyMs: number;
  humanizeLagMs: number;
  dryMutedInMix: boolean;
  inputWaveform: Float32Array;
  doublerWaveform: Float32Array;
  activeVoiceHue: number;
  isNoveltyActive: boolean;
  micError: string | null;
  loadedFileName: string | null;
}

function createImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      const ripple = 1 + 0.14 * Math.sin(i * 0.008 + ch * 1.5);
      data[i] = (Math.random() * 2 - 1) * env * ripple;
    }
  }
  return buffer;
}

const WORKLET_CODE = `
class DupliPhonyMeterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._gateThreshold = 0.0;
    this._gateGain = 1.0;
    this._frame = 0;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.gateThreshold === 'number') {
        this._gateThreshold = e.data.gateThreshold;
      }
    };
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;

    const inL = input[0];
    const inR = input[1] || input[0];
    const outL = output[0];
    const outR = output[1] || output[0];

    let sumSq = 0;
    for (let i = 0; i < inL.length; i++) {
      sumSq += inL[i] * inL[i];
    }
    const rms = Math.sqrt(sumSq / inL.length);
    const targetGate = rms >= this._gateThreshold ? 1.0 : 0.0;
    const coeff = targetGate > this._gateGain ? 0.18 : 0.025;

    for (let i = 0; i < inL.length; i++) {
      this._gateGain += (targetGate - this._gateGain) * coeff;
      outL[i] = inL[i] * this._gateGain;
      if (outR !== outL) outR[i] = inR[i] * this._gateGain;
    }

    this._frame++;
    if (this._frame % 3 === 0) {
      this.port.postMessage({ rms, gateGain: this._gateGain });
    }
    return true;
  }
}
registerProcessor('dupliphony-meter-processor', DupliPhonyMeterProcessor);
`;

const DEMO_RIFFS: Record<
  DemoRiffId,
  { bpm: number; notes: Array<{ freqs: number[]; durBeats: number; vel: number }> }
> = {
  blues_lead: {
    bpm: 108,
    notes: [
      { freqs: [220.0], durBeats: 0.75, vel: 0.84 },
      { freqs: [261.63], durBeats: 0.75, vel: 0.8 },
      { freqs: [293.66], durBeats: 0.5, vel: 0.88 },
      { freqs: [311.13], durBeats: 0.5, vel: 0.86 },
      { freqs: [329.63], durBeats: 1.0, vel: 0.9 },
      { freqs: [392.0], durBeats: 0.75, vel: 0.84 },
      { freqs: [329.63], durBeats: 0.75, vel: 0.8 },
      { freqs: [293.66], durBeats: 0.5, vel: 0.84 },
      { freqs: [261.63], durBeats: 0.5, vel: 0.8 },
      { freqs: [220.0], durBeats: 1.5, vel: 0.88 },
      { freqs: [0], durBeats: 0.5, vel: 0 },
    ],
  },
  whistle_melody: {
    bpm: 118,
    notes: [
      { freqs: [329.63], durBeats: 1.0, vel: 0.8 },
      { freqs: [392.0], durBeats: 0.5, vel: 0.84 },
      { freqs: [440.0], durBeats: 1.0, vel: 0.88 },
      { freqs: [493.88], durBeats: 0.5, vel: 0.86 },
      { freqs: [523.25], durBeats: 1.5, vel: 0.9 },
      { freqs: [440.0], durBeats: 0.5, vel: 0.82 },
      { freqs: [392.0], durBeats: 1.0, vel: 0.84 },
      { freqs: [329.63], durBeats: 1.5, vel: 0.78 },
      { freqs: [0], durBeats: 0.5, vel: 0 },
    ],
  },
  funk_bass: {
    bpm: 112,
    notes: [
      { freqs: [110.0], durBeats: 0.5, vel: 0.92 },
      { freqs: [110.0], durBeats: 0.5, vel: 0.76 },
      { freqs: [146.83], durBeats: 0.5, vel: 0.88 },
      { freqs: [164.81], durBeats: 0.75, vel: 0.9 },
      { freqs: [196.0], durBeats: 0.75, vel: 0.86 },
      { freqs: [220.0], durBeats: 0.5, vel: 0.92 },
      { freqs: [196.0], durBeats: 0.5, vel: 0.8 },
      { freqs: [164.81], durBeats: 0.5, vel: 0.84 },
      { freqs: [146.83], durBeats: 0.5, vel: 0.82 },
      { freqs: [130.81], durBeats: 1.0, vel: 0.88 },
    ],
  },
  poly_chords: {
    bpm: 92,
    notes: [
      { freqs: [220.0, 261.63, 329.63], durBeats: 2.0, vel: 0.78 },
      { freqs: [174.61, 220.0, 261.63], durBeats: 2.0, vel: 0.78 },
      { freqs: [196.0, 246.94, 293.66], durBeats: 2.0, vel: 0.8 },
      { freqs: [164.81, 246.94, 329.63], durBeats: 2.0, vel: 0.76 },
    ],
  },
};

export class DupliPhonyEngine {
  private ctx: AudioContext | null = null;
  private state: PluginState;
  private sourceMode: AudioInputSourceMode = 'demo';
  private demoRiffId: DemoRiffId = 'blues_lead';
  private isPlaying = false;

  // Input bus & analysers
  private inputTrimNode: GainNode | null = null;
  private workletGateNode: AudioWorkletNode | null = null;
  private trackerAnalyser: AnalyserNode | null = null;
  private liveVisualAnalyser: AnalyserNode | null = null;
  private doublerVisualAnalyser: AnalyserNode | null = null;

  // Live FX Chain
  private liveTiltLow: BiquadFilterNode | null = null;
  private liveTiltHigh: BiquadFilterNode | null = null;
  private liveComp: DynamicsCompressorNode | null = null;
  private liveSatShaper: WaveShaperNode | null = null;
  private liveSatDry: GainNode | null = null;
  private liveSatWet: GainNode | null = null;
  private liveDelayNode: DelayNode | null = null;
  private liveDelayFb: GainNode | null = null;
  private liveDelayWet: GainNode | null = null;
  private liveReverbNode: ConvolverNode | null = null;
  private liveReverbWet: GainNode | null = null;
  private liveWidthDelay: DelayNode | null = null;
  private liveWidthMerge: ChannelMergerNode | null = null;
  private livePostBus: GainNode | null = null;

  // Multi-Stage Doubler Voice Engine
  private voiceSlots: MultiStageVoiceSlot[] = [];
  private breathNoiseGain: GainNode | null = null;
  private breathFilter: BiquadFilterNode | null = null;
  private vibratoLfo: OscillatorNode | null = null;
  private vibratoGain: GainNode | null = null;
  private driftLfo: OscillatorNode | null = null;
  private driftGain: GainNode | null = null;

  private doublerFormant1: BiquadFilterNode | null = null;
  private doublerFormant2: BiquadFilterNode | null = null;
  private doublerInstTone: BiquadFilterNode | null = null;
  private doublerHumanizeDelay: DelayNode | null = null;
  private doublerHumanizeLfo: OscillatorNode | null = null;
  private doublerHumanizeLfoGain: GainNode | null = null;
  private doublerSpreadL: DelayNode | null = null;
  private doublerSpreadR: DelayNode | null = null;
  private doublerDuckGain: GainNode | null = null;
  private doublerSafetyGain: GainNode | null = null;
  private doublerDcBlocker: BiquadFilterNode | null = null;
  private doublerLimiter: DynamicsCompressorNode | null = null;
  private doublerPostBus: GainNode | null = null;

  // Equal-Power Mix, A/B, Delta Diff & Master Conditioning Chain
  private dryMixGain: GainNode | null = null;
  private wetMixGain: GainNode | null = null;
  private dryPhaseInvertGain: GainNode | null = null;
  private masterTrimGain: GainNode | null = null;
  private masterDcBlocker: BiquadFilterNode | null = null;
  private masterSoftClip: WaveShaperNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;

  // Active source handles
  private micStream: MediaStream | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private fileBuffer: AudioBuffer | null = null;
  private fileSourceNode: AudioBufferSourceNode | null = null;
  private loadedFileName: string | null = null;
  private micError: string | null = null;

  // Demo sequencer
  private demoTimerId: number | null = null;
  private demoStepIndex = 0;

  // Analysis buffers & telemetry
  private timeBuf = new Float32Array(2048);
  private freqBuf = new Float32Array(1024);
  private liveWaveBuf = new Float32Array(256);
  private doublerWaveBuf = new Float32Array(256);
  private doublerWaveLagQueue: Float32Array<ArrayBuffer>[] = [];

  private smoothedPitch = 220;
  private smoothedEnv = 0;
  private prevInputRms = 0;
  private activePolyHz: number[] = [];
  private lastConfidence = 0;
  private lastInputRms = 0;
  private lastInputPeak = 0;
  private lastDoublerRms = 0;
  private lastDoublerPeak = 0;
  private trackingIntervalId: number | null = null;

  constructor(initialState: PluginState) {
    this.state = initialState;
  }

  public async ensureInitialized(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    // Input Stage
    this.inputTrimNode = ctx.createGain();
    this.trackerAnalyser = ctx.createAnalyser();
    this.trackerAnalyser.fftSize = 2048;
    this.trackerAnalyser.smoothingTimeConstant = 0.22;

    this.liveVisualAnalyser = ctx.createAnalyser();
    this.liveVisualAnalyser.fftSize = 512;
    this.liveVisualAnalyser.smoothingTimeConstant = 0.45;

    this.doublerVisualAnalyser = ctx.createAnalyser();
    this.doublerVisualAnalyser.fftSize = 512;
    this.doublerVisualAnalyser.smoothingTimeConstant = 0.45;

    let postInputNode: AudioNode = this.inputTrimNode;
    try {
      if (ctx.audioWorklet) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        this.workletGateNode = new AudioWorkletNode(ctx, 'dupliphony-meter-processor');
        this.inputTrimNode.connect(this.workletGateNode);
        postInputNode = this.workletGateNode;
      }
    } catch {
      this.workletGateNode = null;
    }

    // Tracker ALWAYS taps before dry mix attenuation
    postInputNode.connect(this.trackerAnalyser);
    postInputNode.connect(this.liveVisualAnalyser);

    // ================= LIVE INSTRUMENT FX CHAIN =================
    this.liveTiltLow = ctx.createBiquadFilter();
    this.liveTiltLow.type = 'lowshelf';
    this.liveTiltLow.frequency.value = 650;

    this.liveTiltHigh = ctx.createBiquadFilter();
    this.liveTiltHigh.type = 'highshelf';
    this.liveTiltHigh.frequency.value = 1200;

    this.liveComp = ctx.createDynamicsCompressor();
    this.liveSatShaper = ctx.createWaveShaper();
    this.liveSatShaper.oversample = '2x';
    this.liveSatDry = ctx.createGain();
    this.liveSatWet = ctx.createGain();

    const liveSatSum = ctx.createGain();

    this.liveDelayNode = ctx.createDelay(1.2);
    this.liveDelayFb = ctx.createGain();
    this.liveDelayWet = ctx.createGain();
    const liveDelayDamp = ctx.createBiquadFilter();
    liveDelayDamp.type = 'lowpass';
    liveDelayDamp.frequency.value = 3400;

    this.liveReverbNode = ctx.createConvolver();
    this.liveReverbNode.buffer = createImpulseResponse(ctx, 1.85, 2.4);
    this.liveReverbWet = ctx.createGain();

    this.liveWidthDelay = ctx.createDelay(0.04);
    this.liveWidthMerge = ctx.createChannelMerger(2);
    this.livePostBus = ctx.createGain();

    postInputNode.connect(this.liveTiltLow);
    this.liveTiltLow.connect(this.liveTiltHigh);
    this.liveTiltHigh.connect(this.liveComp);

    this.liveComp.connect(this.liveSatDry);
    this.liveComp.connect(this.liveSatShaper);
    this.liveSatShaper.connect(this.liveSatWet);
    this.liveSatDry.connect(liveSatSum);
    this.liveSatWet.connect(liveSatSum);

    liveSatSum.connect(this.liveDelayNode);
    this.liveDelayNode.connect(liveDelayDamp);
    liveDelayDamp.connect(this.liveDelayFb);
    this.liveDelayFb.connect(this.liveDelayNode);
    liveDelayDamp.connect(this.liveDelayWet);

    liveSatSum.connect(this.liveReverbNode);
    this.liveReverbNode.connect(this.liveReverbWet);

    const liveTimeSum = ctx.createGain();
    liveSatSum.connect(liveTimeSum);
    this.liveDelayWet.connect(liveTimeSum);
    this.liveReverbWet.connect(liveTimeSum);

    liveTimeSum.connect(this.liveWidthMerge, 0, 0);
    liveTimeSum.connect(this.liveWidthDelay);
    this.liveWidthDelay.connect(this.liveWidthMerge, 0, 1);
    this.liveWidthMerge.connect(this.livePostBus);

    // ================= MULTI-STAGE DOUBLER VOICE ENGINE =================
    const synthSum = ctx.createGain();
    synthSum.gain.value = 0.72; // Clean internal polyphonic headroom margin

    // Shared white/pink noise excitation buffer for pluck, hammer, bow, breath & novelty
    const noiseLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const noiseData = noiseBuf.getChannelData(0);
    let b0 = 0;
    for (let i = 0; i < noiseLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.92 * b0 + white * 0.25;
      noiseData[i] = Math.max(-1, Math.min(1, white * 0.55 + b0 * 0.45));
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;
    noiseSrc.start();

    this.vibratoLfo = ctx.createOscillator();
    this.vibratoLfo.frequency.value = 5.2;
    this.vibratoGain = ctx.createGain();
    this.vibratoGain.gain.value = 14;
    this.vibratoLfo.connect(this.vibratoGain);
    this.vibratoLfo.start();

    this.driftLfo = ctx.createOscillator();
    this.driftLfo.type = 'sine';
    this.driftLfo.frequency.value = 0.67;
    this.driftGain = ctx.createGain();
    this.driftGain.gain.value = 7;
    this.driftLfo.connect(this.driftGain);
    this.driftLfo.start();

    // Create 3 distinct multi-stage polyphonic voice slots
    for (let i = 0; i < 3; i++) {
      const slot = createMultiStageVoiceSlot(
        ctx,
        noiseSrc,
        this.vibratoGain,
        this.driftGain,
        synthSum,
        i
      );
      this.voiceSlots.push(slot);
    }

    // Continuous breath / bow rosin / air jet bus
    this.breathFilter = ctx.createBiquadFilter();
    this.breathFilter.type = 'bandpass';
    this.breathFilter.frequency.value = 1850;
    this.breathFilter.Q.value = 2.4;
    this.breathNoiseGain = ctx.createGain();
    this.breathNoiseGain.gain.value = 0;
    noiseSrc.connect(this.breathFilter);
    this.breathFilter.connect(this.breathNoiseGain);
    this.breathNoiseGain.connect(synthSum);

    // Global Doubler Formant Shaper + Tone + Humanize + Spread + Ducking + Limiter
    this.doublerDcBlocker = ctx.createBiquadFilter();
    this.doublerDcBlocker.type = 'highpass';
    this.doublerDcBlocker.frequency.value = 26;
    this.doublerDcBlocker.Q.value = 0.707;

    this.doublerFormant1 = ctx.createBiquadFilter();
    this.doublerFormant1.type = 'peaking';
    this.doublerFormant1.gain.value = 4;

    this.doublerFormant2 = ctx.createBiquadFilter();
    this.doublerFormant2.type = 'peaking';
    this.doublerFormant2.gain.value = 3;

    this.doublerInstTone = ctx.createBiquadFilter();
    this.doublerInstTone.type = 'lowpass';
    this.doublerInstTone.frequency.value = 7800;

    this.doublerHumanizeDelay = ctx.createDelay(0.12);
    this.doublerHumanizeDelay.delayTime.value = 0.012;
    this.doublerHumanizeLfo = ctx.createOscillator();
    this.doublerHumanizeLfo.frequency.value = 1.45;
    this.doublerHumanizeLfoGain = ctx.createGain();
    this.doublerHumanizeLfoGain.gain.value = 0.0018;
    this.doublerHumanizeLfo.connect(this.doublerHumanizeLfoGain);
    this.doublerHumanizeLfoGain.connect(this.doublerHumanizeDelay.delayTime);
    this.doublerHumanizeLfo.start();

    this.doublerSpreadL = ctx.createDelay(0.05);
    this.doublerSpreadR = ctx.createDelay(0.05);
    this.doublerSpreadL.delayTime.value = 0.004;
    this.doublerSpreadR.delayTime.value = 0.012;
    const spreadMerger = ctx.createChannelMerger(2);

    this.doublerDuckGain = ctx.createGain();
    this.doublerSafetyGain = ctx.createGain();

    this.doublerLimiter = ctx.createDynamicsCompressor();
    this.doublerLimiter.threshold.value = -3.0;
    this.doublerLimiter.knee.value = 4.0;
    this.doublerLimiter.ratio.value = 16;
    this.doublerLimiter.attack.value = 0.002;
    this.doublerLimiter.release.value = 0.085;

    this.doublerPostBus = ctx.createGain();

    synthSum.connect(this.doublerDcBlocker);
    this.doublerDcBlocker.connect(this.doublerFormant1);
    this.doublerFormant1.connect(this.doublerFormant2);
    this.doublerFormant2.connect(this.doublerInstTone);
    this.doublerInstTone.connect(this.doublerHumanizeDelay);

    this.doublerHumanizeDelay.connect(this.doublerSpreadL);
    this.doublerHumanizeDelay.connect(this.doublerSpreadR);
    this.doublerSpreadL.connect(spreadMerger, 0, 0);
    this.doublerSpreadR.connect(spreadMerger, 0, 1);

    spreadMerger.connect(this.doublerDuckGain);
    this.doublerDuckGain.connect(this.doublerSafetyGain);
    this.doublerSafetyGain.connect(this.doublerLimiter);
    this.doublerLimiter.connect(this.doublerPostBus);
    this.doublerPostBus.connect(this.doublerVisualAnalyser);

    // ================= EQUAL-POWER MIX & MASTER CONDITIONING =================
    this.dryMixGain = ctx.createGain();
    this.wetMixGain = ctx.createGain();
    this.dryPhaseInvertGain = ctx.createGain();
    this.dryPhaseInvertGain.gain.value = 0;

    this.masterTrimGain = ctx.createGain();

    // Master DC-blocking high-pass filter (~25 Hz)
    this.masterDcBlocker = ctx.createBiquadFilter();
    this.masterDcBlocker.type = 'highpass';
    this.masterDcBlocker.frequency.value = 25;
    this.masterDcBlocker.Q.value = 0.707;

    // Soft-knee analog cushion saturator before brickwall limiter
    this.masterSoftClip = ctx.createWaveShaper();
    this.masterSoftClip.oversample = '4x';
    this.masterSoftClip.curve = createWaveShaperCurve('master_soft', 0.5);

    // Brickwall output limiter (ceiling at -1.0 dBFS, fast attack 1.5ms, smooth release 85ms)
    this.masterLimiter = ctx.createDynamicsCompressor();
    this.masterLimiter.threshold.value = -1.0;
    this.masterLimiter.knee.value = 1.5;
    this.masterLimiter.ratio.value = 20;
    this.masterLimiter.attack.value = 0.0015;
    this.masterLimiter.release.value = 0.085;

    // Sample-accurate peak ceiling guard (-0.8 dBFS ≈ 0.912 linear) to catch sub-ms attack spikes
    const brickwallCeiling = ctx.createWaveShaper();
    brickwallCeiling.oversample = '4x';
    const ceilingLinear = Math.pow(10, -0.8 / 20); // -0.8 dBFS
    const ceilSamples = 2048;
    const ceilBuf = new ArrayBuffer(ceilSamples * 4);
    const ceilCurve = new Float32Array(ceilBuf);
    const kneeStart = ceilingLinear * 0.85;
    for (let i = 0; i < ceilSamples; i++) {
      const x = (i * 2) / (ceilSamples - 1) - 1;
      const ax = Math.abs(x);
      if (ax <= kneeStart) {
        ceilCurve[i] = x;
      } else {
        const excess = ax - kneeStart;
        const span = ceilingLinear - kneeStart;
        const limited = kneeStart + span * Math.tanh(excess / span);
        ceilCurve[i] = Math.sign(x) * Math.min(ceilingLinear, limited);
      }
    }
    brickwallCeiling.curve = ceilCurve;

    this.livePostBus.connect(this.dryMixGain);
    this.livePostBus.connect(this.dryPhaseInvertGain);
    this.doublerPostBus.connect(this.wetMixGain);

    this.dryMixGain.connect(this.masterTrimGain);
    this.dryPhaseInvertGain.connect(this.masterTrimGain);
    this.wetMixGain.connect(this.masterTrimGain);

    this.masterTrimGain.connect(this.masterDcBlocker);
    this.masterDcBlocker.connect(this.masterSoftClip);
    this.masterSoftClip.connect(this.masterLimiter);
    this.masterLimiter.connect(brickwallCeiling);
    brickwallCeiling.connect(ctx.destination);

    this.applyStateToGraph();
    this.startTrackingLoop();
  }

  public updateState(next: PluginState): void {
    this.state = next;
    if (this.ctx) {
      this.applyStateToGraph();
    }
  }

  private applyStateToGraph(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const s = this.state;
    const voice = getVoiceById(s.voiceId);
    const r = voice.recipe;

    // Input gain (-18dB to +18dB) smoothed
    const inDb = (s.inputGain - 0.5) * 36;
    const inLin = Math.pow(10, inDb / 20);
    this.inputTrimNode?.gain.setTargetAtTime(inLin, now, 0.018);

    // Gate threshold
    if (this.workletGateNode) {
      const gateOn = s.liveFx.inputGate.enabled;
      const thresh = gateOn ? s.liveFx.inputGate.amount * 0.055 * (0.4 + s.liveFx.inputGate.p1) : 0;
      this.workletGateNode.port.postMessage({ gateThreshold: thresh });
    }

    // Live Tilt EQ
    if (this.liveTiltLow && this.liveTiltHigh) {
      const eqOn = s.liveFx.tiltEq.enabled;
      const tilt = eqOn ? (s.liveFx.tiltEq.amount - 0.5) * 14 + (s.liveFx.tiltEq.p1 - 0.5) * 8 : 0;
      const pivot = 350 + s.liveFx.tiltEq.p2 * 1400;
      this.liveTiltLow.frequency.setTargetAtTime(pivot * 0.65, now, 0.025);
      this.liveTiltHigh.frequency.setTargetAtTime(pivot * 1.45, now, 0.025);
      this.liveTiltLow.gain.setTargetAtTime(-tilt, now, 0.025);
      this.liveTiltHigh.gain.setTargetAtTime(
        tilt + (eqOn ? (s.liveFx.tiltEq.p3 - 0.5) * 4 : 0),
        now,
        0.025
      );
    }

    // Live Compressor
    if (this.liveComp) {
      const cOn = s.liveFx.compressor.enabled;
      const cAmt = cOn ? s.liveFx.compressor.amount : 0;
      this.liveComp.threshold.setTargetAtTime(-6 - cAmt * 28 - s.liveFx.compressor.p1 * 10, now, 0.025);
      this.liveComp.ratio.setTargetAtTime(1 + cAmt * 7 + s.liveFx.compressor.p2 * 4, now, 0.025);
    }

    // Live Saturation
    if (this.liveSatShaper && this.liveSatDry && this.liveSatWet) {
      const satOn = s.liveFx.saturation.enabled;
      const satAmt = satOn ? s.liveFx.saturation.amount * (0.5 + s.liveFx.saturation.p1 * 0.8) : 0;
      this.liveSatShaper.curve = createWaveShaperCurve('triode', satAmt);
      this.liveSatDry.gain.setTargetAtTime(1 - satAmt * 0.62, now, 0.025);
      this.liveSatWet.gain.setTargetAtTime(satAmt * 0.82, now, 0.025);
    }

    // Live Delay
    if (this.liveDelayNode && this.liveDelayFb && this.liveDelayWet) {
      const dOn = s.liveFx.delay.enabled;
      const dTime = 0.075 + s.liveFx.delay.p1 * 0.42;
      this.liveDelayNode.delayTime.setTargetAtTime(dTime, now, 0.035);
      this.liveDelayFb.gain.setTargetAtTime(dOn ? Math.min(0.75, s.liveFx.delay.p2 * 0.7) : 0, now, 0.025);
      this.liveDelayWet.gain.setTargetAtTime(dOn ? s.liveFx.delay.amount * 0.52 : 0, now, 0.025);
    }

    // Live Reverb
    if (this.liveReverbWet) {
      const rOn = s.liveFx.reverb.enabled;
      this.liveReverbWet.gain.setTargetAtTime(rOn ? s.liveFx.reverb.amount * 0.55 : 0, now, 0.025);
    }

    // Live Width
    if (this.liveWidthDelay) {
      const wOn = s.liveFx.width.enabled;
      const haas = wOn ? 0.0005 + s.liveFx.width.amount * s.liveFx.width.p2 * 0.018 : 0.0002;
      this.liveWidthDelay.delayTime.setTargetAtTime(haas, now, 0.025);
    }

    // ================= MULTI-STAGE VOICE TIMBRE CONFIGURATION =================
    const instFx = s.doublerFx.instrumentFx;
    const instAmt = instFx.enabled ? instFx.amount : 0.25;
    const octFx = s.doublerFx.octaver;
    const formFx = s.doublerFx.formant;
    const humFx = s.doublerFx.humanize;
    const spreadFx = s.doublerFx.spread;

    const subLvl = octFx.enabled ? octFx.amount * octFx.p2 * 0.58 : 0;
    const upLvl = octFx.enabled ? octFx.amount * octFx.p3 * 0.38 : 0;

    for (let i = 0; i < this.voiceSlots.length; i++) {
      const slot = this.voiceSlots[i];
      configureSlotForVoice(
        slot,
        voice,
        now,
        instAmt,
        instFx.p1,
        instFx.p2,
        instFx.p3,
        subLvl,
        upLvl
      );
      const spreadPan = spreadFx.enabled ? spreadFx.amount * 0.68 : 0.08;
      slot.panner.pan.setTargetAtTime(i === 0 ? 0 : i === 1 ? -spreadPan : spreadPan, now, 0.035);
    }

    // Global Doubler Formant FX shift
    const formantShift = formFx.enabled
      ? Math.pow(2, (formFx.amount - 0.5) * 1.1 + (formFx.p1 - 0.5) * 0.75)
      : 1;
    const formantQ = Math.max(0.7, r.formantQ * (formFx.enabled ? 0.65 + formFx.p2 * 0.95 : 0.85));
    const formGain = formFx.enabled ? 4.5 + (formFx.amount - 0.5) * 4 : 0;
    this.doublerFormant1?.frequency.setTargetAtTime(
      Math.min(7000, Math.max(130, r.formantHz[0] * formantShift)),
      now,
      0.03
    );
    this.doublerFormant1?.Q.setTargetAtTime(formantQ, now, 0.03);
    this.doublerFormant1?.gain.setTargetAtTime(formGain, now, 0.03);

    this.doublerFormant2?.frequency.setTargetAtTime(
      Math.min(9200, Math.max(260, r.formantHz[1] * formantShift)),
      now,
      0.03
    );
    this.doublerFormant2?.Q.setTargetAtTime(formantQ * 0.88, now, 0.03);
    this.doublerFormant2?.gain.setTargetAtTime(formGain * 0.75, now, 0.03);

    const toneCutoff = 1400 + (instFx.enabled ? instFx.p3 * 6800 : 4800);
    this.doublerInstTone?.frequency.setTargetAtTime(toneCutoff, now, 0.03);

    // Vibrato + Organic Drift + Humanize Micro-Delay
    this.vibratoLfo?.frequency.setTargetAtTime(r.vibratoRateHz, now, 0.03);
    const vibDepth =
      r.vibratoDepthCents * (0.55 + (s.doublerFx.realism.enabled ? s.doublerFx.realism.amount * 0.65 : 0));
    this.vibratoGain?.gain.setTargetAtTime(vibDepth, now, 0.03);

    const humAmt = humFx.enabled ? humFx.amount : 0;
    this.driftGain?.gain.setTargetAtTime(3.5 + humAmt * (6 + humFx.p2 * 22), now, 0.035);
    const baseHumanizeSec = 0.004 + humAmt * (0.012 + humFx.p1 * 0.034);
    this.doublerHumanizeDelay?.delayTime.setTargetAtTime(baseHumanizeSec, now, 0.045);
    this.doublerHumanizeLfoGain?.gain.setTargetAtTime(humAmt * 0.0045, now, 0.035);

    // Stereo Spread
    const spAmt = spreadFx.enabled ? spreadFx.amount : 0;
    this.doublerSpreadL?.delayTime.setTargetAtTime(0.002 + spAmt * 0.006, now, 0.035);
    this.doublerSpreadR?.delayTime.setTargetAtTime(0.003 + spAmt * (0.012 + spreadFx.p2 * 0.014), now, 0.035);

    // Conservative Safety Gain Cap for Funny / Novelty voices
    const noveltyCap =
      voice.category === 'funny'
        ? r.safetyGainCap * (0.72 + s.doublerFx.novelty.p3 * 0.25)
        : 0.94;
    this.doublerSafetyGain?.gain.setTargetAtTime(noveltyCap, now, 0.025);

    // ================= EQUAL-POWER MIX, A/B BYPASS & DELTA DIFF =================
    if (!s.power) {
      this.dryMixGain?.gain.setTargetAtTime(0, now, 0.02);
      this.wetMixGain?.gain.setTargetAtTime(0, now, 0.02);
      this.dryPhaseInvertGain?.gain.setTargetAtTime(0, now, 0.02);
    } else if (s.abTest) {
      this.dryMixGain?.gain.setTargetAtTime(1.0, now, 0.018);
      this.wetMixGain?.gain.setTargetAtTime(0.0, now, 0.018);
      this.dryPhaseInvertGain?.gain.setTargetAtTime(0.0, now, 0.018);
    } else if (s.deltaDiff) {
      this.dryMixGain?.gain.setTargetAtTime(0.0, now, 0.018);
      this.wetMixGain?.gain.setTargetAtTime(0.9, now, 0.018);
      this.dryPhaseInvertGain?.gain.setTargetAtTime(-0.68, now, 0.018);
    } else {
      const mix = Math.max(0, Math.min(1, s.mix));
      const dryGain = mix >= 0.995 ? 0.0 : Math.cos(mix * Math.PI * 0.5);
      const wetGain = Math.sin(mix * Math.PI * 0.5);
      this.dryMixGain?.gain.setTargetAtTime(dryGain, now, 0.018);
      this.wetMixGain?.gain.setTargetAtTime(wetGain, now, 0.018);
      this.dryPhaseInvertGain?.gain.setTargetAtTime(0.0, now, 0.018);
    }

    // Independent output-stage bus gains & mutes (post-FX, pre-mix) — liveMute/liveVol never starve pre-FX pitch tracker
    const liveVolLin = s.liveMute || s.liveVol <= 0.004 ? 0 : Math.pow(s.liveVol / 0.78, 2.0);
    const doublerVolLin = s.doublerMute || s.doublerVol <= 0.004 ? 0 : Math.pow(s.doublerVol / 0.78, 2.0);
    this.livePostBus?.gain.setTargetAtTime(liveVolLin, now, 0.018);
    this.doublerPostBus?.gain.setTargetAtTime(doublerVolLin, now, 0.018);

    // Master output trim (-18dB to +10dB, safely capped into master soft-clip + brickwall limiter)
    const outDb = -18 + s.outputTrim * 28;
    const outLin = Math.pow(10, outDb / 20);
    this.masterTrimGain?.gain.setTargetAtTime(outLin, now, 0.018);
  }

  private startTrackingLoop(): void {
    if (this.trackingIntervalId !== null) return;
    this.trackingIntervalId = window.setInterval(() => {
      this.processTrackingTick();
    }, 16);
  }

  private processTrackingTick(): void {
    if (!this.ctx || !this.trackerAnalyser || !this.liveVisualAnalyser || !this.doublerVisualAnalyser) {
      return;
    }
    const now = this.ctx.currentTime;
    const s = this.state;
    const voice = getVoiceById(s.voiceId);
    const r = voice.recipe;
    const arch = resolveSynthArchitecture(voice);

    // 1. Pre-mix pitch & envelope detection
    this.trackerAnalyser.getFloatTimeDomainData(this.timeBuf);
    const mono = detectMonoPitchYIN(
      this.timeBuf,
      this.ctx.sampleRate,
      s.sensitivity,
      s.pitchConfidence
    );

    const isEnergyOnset = mono.rms > this.prevInputRms * 1.42 + 0.012;
    this.prevInputRms = mono.rms;

    this.lastInputRms = mono.rms;
    this.lastInputPeak = mono.peak;
    this.lastConfidence = mono.confidence;

    let targetFreqs: number[] = [];
    if (s.mode === 'poly' && mono.rms > 0.005) {
      this.trackerAnalyser.getFloatFrequencyData(this.freqBuf);
      targetFreqs = extractPolyHarmonicPeaks(
        this.freqBuf,
        this.ctx.sampleRate,
        this.trackerAnalyser.fftSize,
        mono.frequency,
        s.sensitivity
      );
    } else if (mono.frequency > 0) {
      targetFreqs = [mono.frequency];
    }

    this.activePolyHz = targetFreqs;

    // 2. Smooth envelope & per-voice 1 / sqrt(N) polyphonic gain scaling
    const activeCount = Math.max(1, targetFreqs.length);
    const polyHeadroomScale = 1 / Math.sqrt(activeCount);

    const depth = 0.25 + s.trackingDepth * 0.75;
    const targetEnv =
      s.power && targetFreqs.length > 0
        ? Math.min(0.85, mono.rms * 3.1 * depth)
        : 0;

    const attackAlpha = Math.min(1, 16 / Math.max(8, r.attackMs));
    const releaseAlpha = Math.min(1, 16 / Math.max(30, r.releaseMs));
    const envAlpha = targetEnv > this.smoothedEnv ? attackAlpha : releaseAlpha;
    this.smoothedEnv += (targetEnv - this.smoothedEnv) * envAlpha;

    const baseGlide =
      r.noveltyMode === 'slide_whistle'
        ? 0.095 // Expressive continuous slide-whistle portamento
        : s.latency === 'precision'
        ? 0.028
        : 0.012;

    const formantLagSec = s.doublerFx.humanize.enabled
      ? 0.012 + s.doublerFx.humanize.amount * s.doublerFx.humanize.p3 * 0.05
      : 0.012;

    const noveltyIntensity =
      voice.category === 'funny'
        ? 0.45 + (s.doublerFx.instrumentFx.enabled ? s.doublerFx.instrumentFx.p1 * 0.55 : 0.25)
        : s.doublerFx.novelty.enabled
        ? s.doublerFx.novelty.amount * 0.7
        : 0;

    const octaveMult = Math.pow(2, r.octaveOffset);

    for (let i = 0; i < this.voiceSlots.length; i++) {
      const slot = this.voiceSlots[i];
      const activeFreq = targetFreqs[i];

      // Smooth 1 / sqrt(N) scaling to prevent polyphonic bus clipping
      slot.polyScaleGain.gain.setTargetAtTime(polyHeadroomScale, now, 0.018);

      if (activeFreq && activeFreq > 50 && s.power) {
        const f = Math.max(48, Math.min(3400, activeFreq * octaveMult));
        const semitoneJump =
          slot.currentFreq > 0 ? Math.abs(12 * Math.log2(f / slot.currentFreq)) : 12;
        const isNoteChange = !slot.active || semitoneJump > 0.75 || isEnergyOnset;

        // Clean voice stealing: if an active poly slot jumps sharply to a new note, apply an 8ms de-click dip
        const needsStealFade =
          s.mode === 'poly' &&
          slot.active &&
          semitoneJump > 2.2 &&
          now > slot.stealUntilTime &&
          r.noveltyMode !== 'slide_whistle';

        if (needsStealFade) {
          slot.stealUntilTime = now + 0.012;
          slot.envGain.gain.cancelScheduledValues(now);
          slot.envGain.gain.setTargetAtTime(0.0001, now, 0.0025); // ~8 ms smooth fade-out
        }

        slot.currentFreq = f;
        slot.active = true;
        if (i === 0) this.smoothedPitch = activeFreq;

        // Tune Karplus-Strong waveguide comb delay for plucked strings
        if (arch === 'plucked_string' || arch === 'electric_guitar') {
          const periodSec = Math.max(0.0005, Math.min(0.045, 1 / f));
          slot.combDelay.delayTime.setTargetAtTime(periodSec, now, 0.008);
        }

        // Check if a novelty pitch contour is currently sweeping this slot
        const contourHoldSec =
          r.noveltyMode === 'cat_meow' || r.noveltyMode === 'boing_harp'
            ? 0.34
            : r.noveltyMode === 'dog_bark' ||
              r.noveltyMode === 'duck_quack' ||
              r.noveltyMode === 'laser_chirp'
            ? 0.14
            : 0;
        const inActiveContour = contourHoldSec > 0 && now - slot.lastOnsetTime < contourHoldSec;

        if (isNoteChange && now - slot.lastOnsetTime > 0.075) {
          triggerSlotOnsetContour(
            slot,
            voice,
            f,
            now,
            s.doublerFx.instrumentFx.p1,
            s.doublerFx.instrumentFx.p2,
            noveltyIntensity
          );
        }

        if (!inActiveContour) {
          // Family-specific harmonic oscillator frequency ratios
          const bMult =
            arch === 'organ_drawbar'
              ? 2.0 // 4' drawbar
              : arch === 'bowed_strings' || arch === 'vocal_choir' || arch === 'synth_hybrid'
              ? 1.0045 // lush chorus detune
              : arch === 'bass_sub'
              ? 0.5 // thick sub sine
              : 2.0;

          const cMult =
            r.noveltyMode === 'clown_horn'
              ? 1.47 // sour brassy fifth
              : arch === 'organ_drawbar'
              ? 2.996 // 2-2/3' quint drawbar
              : arch === 'bowed_strings' || arch === 'vocal_choir'
              ? 0.9955
              : 1.5;

          const slotSpread = i === 0 ? 1 : i === 1 ? 0.998 : 1.002;
          slot.oscA.frequency.setTargetAtTime(f * slotSpread, now, baseGlide);
          slot.oscB.frequency.setTargetAtTime(Math.min(7200, f * bMult * slotSpread), now, baseGlide);
          slot.oscC.frequency.setTargetAtTime(Math.min(7200, f * cMult * slotSpread), now, baseGlide);
          slot.oscSub.frequency.setTargetAtTime(Math.max(32, f * 0.5), now, baseGlide);
          slot.oscOctUp.frequency.setTargetAtTime(Math.min(7400, f * 2), now, baseGlide);
        }

        if (!needsStealFade) {
          const voiceWeight = i === 0 ? 0.72 : 0.58;
          slot.envGain.gain.setTargetAtTime(
            this.smoothedEnv * voiceWeight,
            now,
            Math.max(0.01, formantLagSec)
          );
        }
      } else {
        // Smooth 8ms+ de-click release when voice drops
        if (slot.active) {
          slot.active = false;
          slot.envGain.gain.cancelScheduledValues(now);
          slot.envGain.gain.setTargetAtTime(0, now, 0.008);
        } else {
          slot.envGain.gain.setTargetAtTime(0, now, 0.025);
        }
      }
    }

    // Continuous breath / bow air layer tuned around pitch
    if (this.breathFilter && this.breathNoiseGain) {
      const realismLvl = s.doublerFx.realism.enabled
        ? s.doublerFx.realism.amount * s.doublerFx.realism.p2
        : 0.16;
      const breathCenter =
        arch === 'flute_whistle' || r.noveltyMode === 'slide_whistle'
          ? Math.min(5200, Math.max(900, this.smoothedPitch * 2.2))
          : r.formantHz[1];
      this.breathFilter.frequency.setTargetAtTime(breathCenter, now, 0.035);
      const breathAmt = s.power ? this.smoothedEnv * (r.breathNoise * 0.28 + realismLvl * 0.1) : 0;
      this.breathNoiseGain.gain.setTargetAtTime(breathAmt, now, 0.028);
    }

    // Sidechain Ducking
    const duckFx = s.doublerFx.ducking;
    if (this.doublerDuckGain) {
      const duckTarget =
        duckFx.enabled && s.power
          ? Math.max(0.18, 1 - mono.rms * duckFx.amount * (2.5 + duckFx.p1 * 3))
          : 1.0;
      this.doublerDuckGain.gain.setTargetAtTime(duckTarget, now, 0.03 + duckFx.p3 * 0.08);
    }

    // 3. Tube visualizer waveforms + humanize lag queue
    this.liveVisualAnalyser.getFloatTimeDomainData(this.liveWaveBuf);
    const freshDoublerWave = new Float32Array(256);
    this.doublerVisualAnalyser.getFloatTimeDomainData(freshDoublerWave);

    let dSum = 0;
    let dPeak = 0;
    for (let i = 0; i < freshDoublerWave.length; i++) {
      const v = freshDoublerWave[i];
      dSum += v * v;
      const av = Math.abs(v);
      if (av > dPeak) dPeak = av;
    }
    this.lastDoublerRms = Math.sqrt(dSum / freshDoublerWave.length);
    this.lastDoublerPeak = dPeak;

    const humFrames = s.doublerFx.humanize.enabled
      ? Math.round(1 + s.doublerFx.humanize.amount * 5)
      : 1;
    this.doublerWaveLagQueue.push(freshDoublerWave);
    while (this.doublerWaveLagQueue.length > humFrames) {
      const shifted = this.doublerWaveLagQueue.shift();
      if (shifted) this.doublerWaveBuf = shifted;
    }
    if (this.doublerWaveLagQueue.length === 1) {
      this.doublerWaveBuf = freshDoublerWave;
    }
  }

  // ================= SOURCE CONTROLS =================

  public async setSourceMode(mode: AudioInputSourceMode): Promise<void> {
    this.stopAllSources();
    this.sourceMode = mode;
    this.micError = null;
    if (mode === 'mic' && this.isPlaying) {
      await this.startMic();
    } else if (mode === 'demo' && this.isPlaying) {
      this.startDemoRiff();
    } else if (mode === 'file' && this.isPlaying && this.fileBuffer) {
      this.startFileLoop();
    }
  }

  public setDemoRiff(riff: DemoRiffId): void {
    this.demoRiffId = riff;
    this.demoStepIndex = 0;
    if (this.isPlaying && this.sourceMode === 'demo') {
      this.stopDemoRiff();
      this.startDemoRiff();
    }
  }

  public async start(): Promise<void> {
    await this.ensureInitialized();
    this.isPlaying = true;
    this.micError = null;
    if (this.sourceMode === 'demo') {
      this.startDemoRiff();
    } else if (this.sourceMode === 'mic') {
      await this.startMic();
    } else if (this.sourceMode === 'file' && this.fileBuffer) {
      this.startFileLoop();
    }
  }

  public stop(): void {
    this.isPlaying = false;
    this.stopAllSources();
  }

  public async loadAudioFile(file: File): Promise<void> {
    await this.ensureInitialized();
    if (!this.ctx) return;
    const arrayBuf = await file.arrayBuffer();
    this.fileBuffer = await this.ctx.decodeAudioData(arrayBuf);
    this.loadedFileName = file.name;
    this.sourceMode = 'file';
    this.stopAllSources();
    this.isPlaying = true;
    this.startFileLoop();
  }

  public async triggerAuditionNote(freqHz: number, durationSec = 0.72): Promise<void> {
    await this.ensureInitialized();
    if (!this.ctx || !this.inputTrimNode) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc2.type = 'triangle';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.frequency.setValueAtTime(freqHz * 2, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4000, freqHz * 5.0), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(380, freqHz * 2.0), now + durationSec);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.18, now + durationSec * 0.6);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.inputTrimNode);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.04);
    osc2.stop(now + durationSec + 0.04);
  }

  private startDemoRiff(): void {
    this.stopDemoRiff();
    const playStep = () => {
      if (!this.isPlaying || this.sourceMode !== 'demo' || !this.ctx || !this.inputTrimNode) return;
      const riff = DEMO_RIFFS[this.demoRiffId];
      const step = riff.notes[this.demoStepIndex % riff.notes.length];
      this.demoStepIndex = (this.demoStepIndex + 1) % riff.notes.length;

      const beatSec = 60 / riff.bpm;
      const durSec = step.durBeats * beatSec;

      if (step.freqs[0] > 0 && step.vel > 0) {
        this.scheduleDemoTone(step.freqs, durSec * 0.92, step.vel);
      }

      this.demoTimerId = window.setTimeout(playStep, Math.max(80, durSec * 1000));
    };
    playStep();
  }

  private scheduleDemoTone(freqs: number[], durSec: number, velocity: number): void {
    if (!this.ctx || !this.inputTrimNode) return;
    const now = this.ctx.currentTime;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(920, now + durSec);

    const env = this.ctx.createGain();
    // 1 / sqrt(N) scaling on poly demo chords too
    const peakGain = (0.26 * velocity) / Math.sqrt(Math.max(1, freqs.length));
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + 0.016);
    env.gain.exponentialRampToValueAtTime(peakGain * 0.65, now + durSec * 0.72);
    env.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    filter.connect(env);
    env.connect(this.inputTrimNode);

    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = this.demoRiffId === 'funk_bass' ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(f, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + durSec + 0.03);
    }
  }

  private stopDemoRiff(): void {
    if (this.demoTimerId !== null) {
      window.clearTimeout(this.demoTimerId);
      this.demoTimerId = null;
    }
  }

  private async startMic(): Promise<void> {
    if (!this.ctx || !this.inputTrimNode) return;
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      this.micSourceNode = this.ctx.createMediaStreamSource(this.micStream);
      this.micSourceNode.connect(this.inputTrimNode);
      this.micError = null;
    } catch {
      this.micError = 'Microphone permission unavailable';
      this.isPlaying = false;
    }
  }

  private startFileLoop(): void {
    if (!this.ctx || !this.inputTrimNode || !this.fileBuffer) return;
    this.stopFileLoop();
    const src = this.ctx.createBufferSource();
    src.buffer = this.fileBuffer;
    src.loop = true;
    src.connect(this.inputTrimNode);
    src.start();
    this.fileSourceNode = src;
  }

  private stopFileLoop(): void {
    if (this.fileSourceNode) {
      try {
        this.fileSourceNode.stop();
        this.fileSourceNode.disconnect();
      } catch {
        // already stopped
      }
      this.fileSourceNode = null;
    }
  }

  private stopAllSources(): void {
    this.stopDemoRiff();
    this.stopFileLoop();
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.micSourceNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }

  public getTelemetry(): EngineTelemetry {
    const voice = getVoiceById(this.state.voiceId);
    const baseLatency = this.state.mode === 'poly' ? 18.4 : 4.2;
    const precisionAdd = this.state.latency === 'precision' ? 11.6 : 0;
    const humLagMs = this.state.doublerFx.humanize.enabled
      ? 4 + this.state.doublerFx.humanize.amount * (12 + this.state.doublerFx.humanize.p1 * 34)
      : 0;

    return {
      running: this.isPlaying,
      inputRms: this.lastInputRms,
      inputPeak: this.lastInputPeak,
      doublerRms: this.state.power ? this.lastDoublerRms : 0,
      doublerPeak: this.state.power ? this.lastDoublerPeak : 0,
      detectedHz: this.smoothedPitch,
      polyHz: this.activePolyHz,
      confidence: this.lastConfidence,
      latencyMs: baseLatency + precisionAdd,
      humanizeLagMs: humLagMs,
      dryMutedInMix:
        (this.state.liveMute || this.state.mix >= 0.995 || this.state.liveVol <= 0.004) &&
        !this.state.abTest,
      inputWaveform: this.liveWaveBuf,
      doublerWaveform: this.doublerWaveBuf,
      activeVoiceHue: voice.recipe.tubeHueDeg,
      isNoveltyActive: voice.category === 'funny',
      micError: this.micError,
      loadedFileName: this.loadedFileName,
    };
  }

  public dispose(): void {
    this.stop();
    if (this.trackingIntervalId !== null) {
      window.clearInterval(this.trackingIntervalId);
      this.trackingIntervalId = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
