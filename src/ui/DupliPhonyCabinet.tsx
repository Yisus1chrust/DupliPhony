import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { EngineTelemetry } from '../dsp/dupliphonyEngine';
import {
  APVTS_PARAM_IDS,
  DOUBLER_EFFECT_ORDER,
  DOUBLER_EFFECT_SPECS,
  DoublerEffectId,
  EffectTarget,
  LIVE_EFFECT_ORDER,
  LIVE_EFFECT_SPECS,
  LiveEffectId,
  PluginState,
  PresetRecord,
  resolveSelectedEffectMetadata,
} from '../state/presetSchema';
import { getVoiceById } from '../data/voices50';
import { HardwareKnob } from './HardwareKnob';
import { HardwareToggle } from './HardwareToggle';
import { PresetBar } from './PresetBar';
import { VacuumTubeDisplay } from './VacuumTubeDisplay';
import { VoiceSelectorWindow } from './VoiceSelectorWindow';

export interface DupliPhonyCabinetProps {
  state: PluginState;
  telemetryRef: React.MutableRefObject<EngineTelemetry>;
  telemetrySnapshot: {
    dryMutedInMix: boolean;
    humanizeLagMs: number;
    confidence: number;
    activeVoiceHue: number;
  };
  presets: PresetRecord[];
  activePresetId: string;
  onUpdateState: (updater: (prev: PluginState) => PluginState) => void;
  onSelectPreset: (id: string) => void;
  onSavePreset: (name: string) => void;
  onErasePreset: (id: string) => void;
}

const CornerScrew: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    aria-hidden="true"
    className={`pointer-events-none absolute h-2.5 w-2.5 rounded-full border border-[#3a2a10]/80 ${className}`}
    style={{
      background: 'radial-gradient(circle at 35% 30%, #f0da9d 0%, #a98643 60%, #4b3714 100%)',
      boxShadow: 'inset 0 1px 1px rgba(255,250,225,0.7), 0 1px 2px rgba(0,0,0,0.65)',
    }}
  >
    <span className="absolute left-1/2 top-1/2 h-[1px] w-2 -translate-x-1/2 -translate-y-1/2 rotate-[35deg] bg-[#2a1d0a]" />
  </span>
);

const BrassRivet: React.FC = () => (
  <span
    aria-hidden="true"
    className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
    style={{
      background: 'radial-gradient(circle at 35% 30%, #f6e2ad 0%, #8e6c2f 75%, #3c2b0e 100%)',
      boxShadow: '0 1px 1px rgba(0,0,0,0.65)',
    }}
  />
);

export const DupliPhonyCabinet: React.FC<DupliPhonyCabinetProps> = ({
  state,
  telemetryRef,
  telemetrySnapshot,
  presets,
  activePresetId,
  onUpdateState,
  onSelectPreset,
  onSavePreset,
  onErasePreset,
}) => {
  const activeVoice = getVoiceById(state.voiceId);
  const selectedMeta = resolveSelectedEffectMetadata(
    state.selectedTarget,
    state.selectedEffectId,
    state.voiceId
  );

  const selectedSlot =
    state.selectedTarget === 'live'
      ? state.liveFx[state.selectedEffectId as LiveEffectId] ?? state.liveFx.compressor
      : state.doublerFx[state.selectedEffectId as DoublerEffectId] ?? state.doublerFx.instrumentFx;

  const setGlobal = <K extends keyof PluginState>(key: K, value: PluginState[K]) => {
    onUpdateState((prev) => ({ ...prev, [key]: value }));
  };

  const selectEffect = (target: EffectTarget, id: LiveEffectId | DoublerEffectId) => {
    onUpdateState((prev) => ({
      ...prev,
      selectedTarget: target,
      selectedEffectId: id,
    }));
  };

  const stepSelectedEffect = (delta: -1 | 1) => {
    onUpdateState((prev) => {
      if (prev.selectedTarget === 'live') {
        const idx = LIVE_EFFECT_ORDER.indexOf(prev.selectedEffectId as LiveEffectId);
        const safeIdx = idx >= 0 ? idx : 0;
        const nextId =
          LIVE_EFFECT_ORDER[(safeIdx + delta + LIVE_EFFECT_ORDER.length) % LIVE_EFFECT_ORDER.length];
        return { ...prev, selectedEffectId: nextId };
      }
      const idx = DOUBLER_EFFECT_ORDER.indexOf(prev.selectedEffectId as DoublerEffectId);
      const safeIdx = idx >= 0 ? idx : 0;
      const nextId =
        DOUBLER_EFFECT_ORDER[
          (safeIdx + delta + DOUBLER_EFFECT_ORDER.length) % DOUBLER_EFFECT_ORDER.length
        ];
      return { ...prev, selectedEffectId: nextId };
    });
  };

  const updateLiveFx = (
    id: LiveEffectId,
    patch: Partial<PluginState['liveFx'][LiveEffectId]>
  ) => {
    onUpdateState((prev) => ({
      ...prev,
      liveFx: {
        ...prev.liveFx,
        [id]: { ...prev.liveFx[id], ...patch },
      },
    }));
  };

  const updateDoublerFx = (
    id: DoublerEffectId,
    patch: Partial<PluginState['doublerFx'][DoublerEffectId]>
  ) => {
    onUpdateState((prev) => ({
      ...prev,
      doublerFx: {
        ...prev.doublerFx,
        [id]: { ...prev.doublerFx[id], ...patch },
      },
    }));
  };

  const updateSelectedSlot = (patch: Partial<typeof selectedSlot>) => {
    if (state.selectedTarget === 'live') {
      updateLiveFx(state.selectedEffectId as LiveEffectId, patch);
    } else {
      updateDoublerFx(state.selectedEffectId as DoublerEffectId, patch);
    }
  };

  // A/B Test & Delta Diff 3-position switch mapping
  const abDeltaPos: 'up' | 'mid' | 'down' = state.abTest
    ? 'up'
    : state.deltaDiff
    ? 'down'
    : 'mid';

  const handleAbDeltaChange = (pos: 'up' | 'mid' | 'down') => {
    onUpdateState((prev) => ({
      ...prev,
      abTest: pos === 'up',
      deltaDiff: pos === 'down',
    }));
  };

  return (
    <div className="relative flex-1 min-h-0 flex flex-col w-full select-none">
      {/* Pebbled Black Tolex Cabinet Outer Housing — dense edge-to-edge hardware fit */}
      <div className="tolex-cabinet relative flex-1 min-h-0 flex flex-col rounded-[8px] px-2.5 pb-2 pt-1.5 border border-[#2a2723]">
        {/* Integrated Vintage Leather & Brass Top Carry Handle */}
        <div
          aria-hidden="true"
          className="pointer-events-none mx-auto mb-1 flex items-end justify-center w-[320px] h-3.5 relative z-10 shrink-0"
        >
          <div
            className="h-2 w-11 rounded-t-[3px] border border-[#3c2d14]"
            style={{
              background: 'linear-gradient(180deg, #ecd392 0%, #a98640 70%, #5e471a 100%)',
            }}
          />
          <div
            className="h-3.5 flex-1 -mx-1.5 rounded-t-[18px] border-t-[4px] border-x-[3px] border-[#26231f]"
            style={{
              background: 'linear-gradient(180deg, #1b1917 0%, #090807 75%, transparent 100%)',
              boxShadow: 'inset 0 2px 3px rgba(255,255,255,0.16), 0 -2px 6px rgba(0,0,0,0.65)',
            }}
          />
          <div
            className="h-2 w-11 rounded-t-[3px] border border-[#3c2d14]"
            style={{
              background: 'linear-gradient(180deg, #ecd392 0%, #a98640 70%, #5e471a 100%)',
            }}
          />
        </div>

        {/* Four Marshall-style Metallic Corner Protectors */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-[1px] -left-[1px] h-7 w-7 rounded-tl-[8px] border-t-[3px] border-l-[3px] border-[#3d3934] bg-gradient-to-br from-[#2b2824] via-[#171513] to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-[1px] -right-[1px] h-7 w-7 rounded-tr-[8px] border-t-[3px] border-r-[3px] border-[#3d3934] bg-gradient-to-bl from-[#2b2824] via-[#171513] to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-[1px] -left-[1px] h-7 w-7 rounded-bl-[8px] border-b-[3px] border-l-[3px] border-[#3d3934] bg-gradient-to-tr from-[#2b2824] via-[#171513] to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-[1px] -right-[1px] h-7 w-7 rounded-br-[8px] border-b-[3px] border-r-[3px] border-[#3d3934] bg-gradient-to-tl from-[#2b2824] via-[#171513] to-transparent"
        />

        {/* Inner Chassis — Strict 70 / 30 Hardware Proportions */}
        <div className="relative flex-1 min-h-0 flex flex-col rounded-[7px] bg-[#0e0d0b] border border-[#28241e] p-2 shadow-[inset_0_4px_16px_rgba(0,0,0,0.9)]">
          <div className="grid flex-1 min-h-0 grid-cols-[minmax(0,69.5fr)_minmax(0,30.5fr)] gap-2 items-stretch">
            {/* ==================== LEFT 70% — DUAL-TUBE STAGE & FX RAILS ==================== */}
            <div className="flex flex-col justify-between gap-1.5 min-w-0 min-h-0">
              {/* Top Brand & Power Header */}
              <div className="flex items-center justify-between gap-2 px-1.5 py-0.5 shrink-0">
                {/* Power Toggle + Ruby Faceted Pilot Lamp */}
                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="flex flex-col items-center">
                    <HardwareToggle
                      position={state.power ? 'up' : 'down'}
                      onChange={(pos) => setGlobal('power', pos === 'up')}
                      ariaLabel="Master Power Switch"
                      compact
                    />
                    <span className="mt-1 text-[9.5px] font-bold tracking-[0.14em] text-[#c7b17e] uppercase">
                      POWER
                    </span>
                  </div>

                  {/* Faceted Ruby Jewel Pilot Lamp */}
                  <button
                    type="button"
                    onClick={() => setGlobal('power', !state.power)}
                    aria-label={state.power ? 'Power is On' : 'Power is Off'}
                    className="relative -mt-3 h-7 w-7 rounded-full border-[2px] border-[#787166] cursor-pointer flex items-center justify-center"
                    style={{
                      background: state.power
                        ? 'radial-gradient(circle at 38% 35%, #ffccc4 0%, #ff3b24 38%, #a61108 75%, #4a0602 100%)'
                        : 'radial-gradient(circle at 38% 35%, #5c2b26 0%, #33100d 65%, #170604 100%)',
                      boxShadow: state.power
                        ? '0 0 18px rgba(255, 58, 32, 0.85), 0 0 6px rgba(255, 160, 120, 0.7), inset 0 1px 3px rgba(255,255,255,0.65)'
                        : 'inset 0 2px 4px rgba(0,0,0,0.85)',
                    }}
                  >
                    <span className="h-2 w-2 rounded-full bg-white/45 -translate-x-0.5 -translate-y-0.5" />
                  </button>
                </div>

                {/* Cursive Vintage Brand Signature + DupliPhony Subtitle */}
                <div className="flex-1 text-center min-w-0 pr-2 sm:pr-8">
                  <h1
                    className="font-script text-[28px] sm:text-[36px] lg:text-[42px] leading-[1.02] tracking-wide truncate"
                    style={{
                      background:
                        'linear-gradient(180deg, #fff1c2 0%, #dfc078 55%, #b18c43 100%)',
                      WebkitBackgroundClip: 'text',
                      WebkitTextFillColor: 'transparent',
                      filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.85))',
                    }}
                  >
                    Modular Sound Technologies
                  </h1>
                  <p className="text-[10.5px] sm:text-[12px] lg:text-[13px] font-bold tracking-[0.14em] text-[#d6be86]/90 uppercase mt-0.5 truncate">
                    DUPLIPHONY // REAL-TIME MELODIC DOUBLER &amp; RESYNTHESIZER
                  </p>
                </div>
              </div>

              {/* Dual-Tube Recessed Stage + Sculpted Brass Bridge */}
              <div className="brass-bezel relative flex-1 min-h-0 flex flex-col rounded-[12px] p-[4px]">
                <div className="tube-chamber relative flex-1 min-h-0 flex flex-col rounded-[8px] px-2.5 py-2 overflow-hidden">
                  <div className="grid flex-1 min-h-0 grid-cols-[minmax(0,1.62fr)_minmax(232px,1fr)] gap-2.5 items-stretch">
                    {/* Left Column inside Bay: Tightly Stacked Twin Horizontal Vacuum Tubes */}
                    <div className="flex flex-col justify-between gap-1 min-w-0 min-h-0">
                      {/* Top Tube: LIVE INPUT / DAW */}
                      <div className="relative flex-1 min-h-0 flex flex-col justify-center">
                        <div className="brass-plate inline-flex self-start items-center gap-1.5 rounded-[4px] border border-[#5e471c] px-2 py-0.5 mb-0.5 shrink-0">
                          <BrassRivet />
                          <span className="text-[11px] font-extrabold tracking-[0.06em] text-[#1a1208] uppercase leading-none">
                            LIVE INPUT / DAW
                          </span>
                          <BrassRivet />
                        </div>
                        <div className="flex-1 min-h-0 flex items-center">
                          <VacuumTubeDisplay
                            variant="live"
                            power={state.power}
                            telemetryRef={telemetryRef}
                            mutedInMix={telemetrySnapshot.dryMutedInMix}
                            muted={state.liveMute}
                            onToggleMute={() => setGlobal('liveMute', !state.liveMute)}
                          />
                        </div>
                      </div>

                      {/* Divider Brass Bar + Bottom Tube: DOUBLER VOICE ENGINE */}
                      <div className="relative flex-1 min-h-0 flex flex-col justify-center">
                        <div className="flex items-center gap-1.5 mb-0.5 shrink-0">
                          <div className="brass-plate inline-flex items-center gap-1.5 rounded-[4px] border border-[#5e471c] px-2 py-0.5 shrink-0">
                            <BrassRivet />
                            <span className="text-[11px] font-extrabold tracking-[0.06em] text-[#1a1208] uppercase leading-none">
                              DOUBLER VOICE ENGINE
                            </span>
                            <BrassRivet />
                          </div>
                          <div className="h-[3px] flex-1 rounded-full bg-gradient-to-r from-[#c8a862] via-[#e2c683] to-[#c8a862] opacity-85" />
                        </div>
                        <div className="flex-1 min-h-0 flex items-center">
                          <VacuumTubeDisplay
                            variant="doubler"
                            power={state.power}
                            telemetryRef={telemetryRef}
                            muted={state.doublerMute}
                            onToggleMute={() => setGlobal('doublerMute', !state.doublerMute)}
                            voiceHueDeg={telemetrySnapshot.activeVoiceHue}
                            humanizeLagMs={telemetrySnapshot.humanizeLagMs}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Right Column inside Bay: Compact Preamp Mini-Tubes + Tight Brass Center Bridge */}
                    <div className="flex flex-col justify-between min-w-0 min-h-0">
                      {/* Upper dark recess showing twin vertical preamp mini-tubes */}
                      <div
                        aria-hidden="true"
                        className="flex items-end justify-center gap-5 h-7 pb-0.5 px-3 shrink-0"
                      >
                        <div className="relative h-6 w-6 rounded-t-[8px] border border-[#968973]/30 bg-gradient-to-r from-[#3a3630] via-[#7c766b] to-[#24211d] shadow-[inset_0_2px_5px_rgba(255,255,255,0.2)]" />
                        <div className="relative h-7 w-7 rounded-t-[10px] border border-[#b49d74]/35 bg-gradient-to-b from-[#2b221a]/75 via-[#18120c]/85 to-[#2e1b0f]/90 overflow-hidden">
                          <div
                            className={`absolute inset-x-1 bottom-0.5 h-3.5 rounded-full blur-[3px] transition-opacity ${
                              state.power ? 'bg-amber-500/80 opacity-100' : 'opacity-10'
                            }`}
                          />
                        </div>
                      </div>

                      {/* Brushed Brass Center Bridge Island */}
                      <div className="brass-plate relative flex-1 rounded-[8px] border border-[#6e5322] px-2 py-1.5 flex flex-col justify-evenly gap-1">
                        <CornerScrew className="top-1 left-1" />
                        <CornerScrew className="top-1 right-1" />
                        <CornerScrew className="bottom-1 left-1" />
                        <CornerScrew className="bottom-1 right-1" />

                        {/* Row 1: MODE Toggle | MIX Big Knob | LATENCY Toggle */}
                        <div className="flex items-center justify-between gap-1 pt-0.5">
                          <HardwareToggle
                            topLabel={'MODE:\nMONO'}
                            bottomLabel="POLY"
                            position={state.mode === 'mono' ? 'up' : 'down'}
                            onChange={(pos) => setGlobal('mode', pos === 'up' ? 'mono' : 'poly')}
                            ariaLabel="Tracking Mode Mono or Poly"
                            compact
                          />

                          <div className="flex flex-col items-center">
                            <HardwareKnob
                              label="MIX"
                              value={state.mix}
                              defaultValue={0.56}
                              size="xl"
                              leftTag={'0%\nDRY / LIVE'}
                              rightTag={'100%\nWET / DOUBLER'}
                              paramId={APVTS_PARAM_IDS.mix}
                              onChange={(v) => setGlobal('mix', v)}
                              formatValue={(v) =>
                                v >= 0.995
                                  ? '100% WET'
                                  : v <= 0.005
                                  ? '0% DRY'
                                  : `${Math.round(v * 100)}% WET`
                              }
                            />
                          </div>

                          <HardwareToggle
                            topLabel={'LATENCY:\nLIVE'}
                            bottomLabel="PRECISION"
                            position={state.latency === 'live' ? 'up' : 'down'}
                            onChange={(pos) =>
                              setGlobal('latency', pos === 'up' ? 'live' : 'precision')
                            }
                            ariaLabel="Latency Mode Live or Precision"
                            compact
                          />
                        </div>

                        {/* Row 2: SENSITIVITY & PITCH CONFIDENCE */}
                        <div className="flex items-center justify-around gap-2 pt-1 border-t border-[#423012]/20">
                          <HardwareKnob
                            label="SENSITIVITY"
                            value={state.sensitivity}
                            defaultValue={0.62}
                            size="sm"
                            paramId={APVTS_PARAM_IDS.sensitivity}
                            onChange={(v) => setGlobal('sensitivity', v)}
                          />
                          <div className="relative flex flex-col items-center">
                            <HardwareKnob
                              label="PITCH CONFIDENCE"
                              value={state.pitchConfidence}
                              defaultValue={0.42}
                              size="sm"
                              paramId={APVTS_PARAM_IDS.pitchConfidence}
                              onChange={(v) => setGlobal('pitchConfidence', v)}
                            />
                            {/* Subtle live pitch lock indicator */}
                            <span
                              title={`Live Pitch Confidence: ${Math.round(telemetrySnapshot.confidence * 100)}%`}
                              className={`pointer-events-none absolute top-0 right-1 h-1.5 w-1.5 rounded-full transition-colors ${
                                state.power && telemetrySnapshot.confidence >= state.pitchConfidence
                                  ? 'bg-[#e33223] shadow-[0_0_5px_rgba(239,68,68,0.95)]'
                                  : 'bg-[#463620]/50'
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom Rail 1 — LIVE INSTRUMENT EFFECTS + LIVE VOL */}
              <div className="brass-plate relative shrink-0 rounded-[5px] border border-[#6e5322] px-3 py-1">
                <CornerScrew className="top-1 left-1" />
                <CornerScrew className="top-1 right-1" />
                <CornerScrew className="bottom-1 left-1" />
                <CornerScrew className="bottom-1 right-1" />

                <div className="flex flex-row items-center gap-1.5">
                  <div className="w-[82px] shrink-0 text-left pl-1.5">
                    <div className="text-[10.5px] font-extrabold tracking-[0.04em] leading-[1.08] text-[#1a1208] uppercase">
                      LIVE INSTRUMENT
                      <br /> EFFECTS
                    </div>
                  </div>
                  <div className="grid grid-cols-7 gap-1 flex-1 w-full items-center">
                    {LIVE_EFFECT_ORDER.map((fxId) => {
                      const spec = LIVE_EFFECT_SPECS[fxId];
                      const slot = state.liveFx[fxId];
                      const isSelected =
                        state.selectedTarget === 'live' && state.selectedEffectId === fxId;
                      return (
                        <HardwareKnob
                          key={fxId}
                          label={spec.shortLabel}
                          value={slot.amount}
                          defaultValue={0.4}
                          size="sm"
                          selected={isSelected}
                          recessedPad
                          bypassed={!slot.enabled}
                          paramId={APVTS_PARAM_IDS.liveFx(fxId, 'amount')}
                          onSelect={() => selectEffect('live', fxId)}
                          onToggleBypass={() => updateLiveFx(fxId, { enabled: !slot.enabled })}
                          onChange={(val) => updateLiveFx(fxId, { amount: val })}
                        />
                      );
                    })}
                  </div>
                  {/* Aligned LIVE VOL output-stage gain knob (post-FX, pre-mix) */}
                  <div className="shrink-0 pl-1.5 ml-0.5 border-l border-[#3e2c10]/35 w-[74px] flex justify-center">
                    <HardwareKnob
                      label="LIVE VOL"
                      value={state.liveVol}
                      defaultValue={0.78}
                      size="sm"
                      paramId={APVTS_PARAM_IDS.liveVol}
                      onChange={(v) => setGlobal('liveVol', v)}
                      formatValue={(v) => {
                        if (v <= 0.004) return '-∞ dB';
                        const db = 20 * Math.log10(Math.pow(v / 0.78, 2));
                        return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Bottom Rail 2 — DOUBLER VOICE EFFECTS + DOUBLER VOL */}
              <div className="brass-plate relative shrink-0 rounded-[5px] border border-[#6e5322] px-3 py-1">
                <CornerScrew className="top-1 left-1" />
                <CornerScrew className="top-1 right-1" />
                <CornerScrew className="bottom-1 left-1" />
                <CornerScrew className="bottom-1 right-1" />

                <div className="flex flex-row items-center gap-1.5">
                  <div className="w-[82px] shrink-0 text-left pl-1.5">
                    <div className="text-[10.5px] font-extrabold tracking-[0.04em] leading-[1.08] text-[#1a1208] uppercase">
                      DOUBLER VOICE
                      <br /> EFFECTS
                    </div>
                  </div>
                  <div className="grid grid-cols-8 gap-1 flex-1 w-full items-center">
                    {DOUBLER_EFFECT_ORDER.map((fxId) => {
                      const slot = state.doublerFx[fxId];
                      const label =
                        fxId === 'instrumentFx'
                          ? 'INSTRUMENT FX'
                          : DOUBLER_EFFECT_SPECS[fxId].shortLabel;
                      const isSelected =
                        state.selectedTarget === 'doubler' && state.selectedEffectId === fxId;
                      return (
                        <HardwareKnob
                          key={fxId}
                          label={label}
                          value={slot.amount}
                          defaultValue={0.5}
                          size="sm"
                          selected={isSelected}
                          recessedPad
                          bypassed={!slot.enabled}
                          paramId={APVTS_PARAM_IDS.doublerFx(fxId, 'amount')}
                          onSelect={() => selectEffect('doubler', fxId)}
                          onToggleBypass={() => updateDoublerFx(fxId, { enabled: !slot.enabled })}
                          onChange={(val) => updateDoublerFx(fxId, { amount: val })}
                        />
                      );
                    })}
                  </div>
                  {/* Aligned DOUBLER VOL output-stage gain knob (post-FX, pre-mix) */}
                  <div className="shrink-0 pl-1.5 ml-0.5 border-l border-[#3e2c10]/35 w-[74px] flex justify-center">
                    <HardwareKnob
                      label="DOUBLER VOL"
                      value={state.doublerVol}
                      defaultValue={0.78}
                      size="sm"
                      paramId={APVTS_PARAM_IDS.doublerVol}
                      onChange={(v) => setGlobal('doublerVol', v)}
                      formatValue={(v) => {
                        if (v <= 0.004) return '-∞ dB';
                        const db = 20 * Math.log10(Math.pow(v / 0.78, 2));
                        return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* ==================== RIGHT 30% — GLOBAL SELECTOR & SELECTED EFFECT INSPECTOR ==================== */}
            <div className="flex flex-col gap-1.5 min-w-0 min-h-0">
              {/* Top Brass Plate — GLOBAL / VOICE SELECTOR */}
              <div className="brass-plate relative rounded-[7px] border border-[#6e5322] p-2 flex flex-col justify-between">
                <CornerScrew className="top-1 left-1" />
                <CornerScrew className="top-1 right-1" />
                <CornerScrew className="bottom-1 left-1" />
                <CornerScrew className="bottom-1 right-1" />

                {/* Vintage Double-Border Inner Frame */}
                <div className="rounded-[4px] border-[1.5px] border-[#1f160a]/85 p-2 flex flex-col gap-2">
                  {/* Pinstriped Section Header */}
                  <div className="flex items-center gap-2 -mt-0.5">
                    <div className="flex-1 flex flex-col gap-[2px]">
                      <span className="h-[2px] bg-[#1e1509]" />
                      <span className="h-[1px] bg-[#1e1509]" />
                    </div>
                    <h2 className="text-[12px] font-extrabold tracking-[0.06em] text-[#1a1208] uppercase whitespace-nowrap">
                      GLOBAL / VOICE SELECTOR
                    </h2>
                    <div className="flex-1 flex flex-col gap-[2px]">
                      <span className="h-[2px] bg-[#1e1509]" />
                      <span className="h-[1px] bg-[#1e1509]" />
                    </div>
                  </div>

                  {/* Rotary ALL/SERIOUS/FUNNY + Backlit Voice Window */}
                  <VoiceSelectorWindow
                    voiceId={state.voiceId}
                    filterMode={state.voiceFilter}
                    onSelectVoice={(id) => {
                      const nextVoice = getVoiceById(id);
                      onUpdateState((prev) => ({
                        ...prev,
                        voiceId: nextVoice.id,
                      }));
                    }}
                    onChangeFilter={(mode) => setGlobal('voiceFilter', mode)}
                  />

                  {/* Row: INPUT GAIN | TRACKING DEPTH | OUTPUT TRIM | A/B TEST & DELTA DIFF */}
                  <div className="flex items-center justify-between gap-1 pt-0.5">
                    <HardwareKnob
                      label="INPUT GAIN"
                      value={state.inputGain}
                      defaultValue={0.58}
                      size="md"
                      paramId={APVTS_PARAM_IDS.inputGain}
                      onChange={(v) => setGlobal('inputGain', v)}
                      formatValue={(v) => {
                        const db = (v - 0.5) * 36;
                        return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
                      }}
                    />
                    <HardwareKnob
                      label="TRACKING DEPTH"
                      value={state.trackingDepth}
                      defaultValue={0.72}
                      size="md"
                      paramId={APVTS_PARAM_IDS.trackingDepth}
                      onChange={(v) => setGlobal('trackingDepth', v)}
                    />
                    <HardwareKnob
                      label="OUTPUT TRIM"
                      value={state.outputTrim}
                      defaultValue={0.68}
                      size="md"
                      paramId={APVTS_PARAM_IDS.outputTrim}
                      onChange={(v) => setGlobal('outputTrim', v)}
                      formatValue={(v) => {
                        const db = -18 + v * 30;
                        return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
                      }}
                    />
                    <div className="flex flex-col items-center pl-0.5">
                      <HardwareToggle
                        topLabel="A/B TEST"
                        bottomLabel={'DELTA\nDIFF'}
                        position={abDeltaPos}
                        threeWay
                        onChange={handleAbDeltaChange}
                        ariaLabel="A/B Test and Delta Diff Audition Switch"
                        compact
                      />
                    </div>
                  </div>

                  {/* Compact Preset Selector + Save & Erase (No Export/Download buttons) */}
                  <div className="pt-1 border-t border-[#1e1509]/25">
                    <PresetBar
                      presets={presets}
                      activePresetId={activePresetId}
                      onSelectPreset={onSelectPreset}
                      onSavePreset={onSavePreset}
                      onErasePreset={onErasePreset}
                    />
                  </div>
                </div>
              </div>

              {/* Bottom Brass Plate — SELECTED EFFECT INSPECTOR */}
              <div className="brass-plate relative flex-1 min-h-0 rounded-[7px] border border-[#6e5322] p-2 flex flex-col justify-between">
                <CornerScrew className="top-1 left-1" />
                <CornerScrew className="top-1 right-1" />
                <CornerScrew className="bottom-1 left-1" />
                <CornerScrew className="bottom-1 right-1" />

                <div className="rounded-[4px] border-[1.5px] border-[#1f160a]/85 p-2 flex-1 min-h-0 flex flex-col justify-between gap-1.5">
                  {/* Pinstriped Section Header */}
                  <div className="flex items-center gap-2 -mt-0.5">
                    <div className="flex-1 flex flex-col gap-[2px]">
                      <span className="h-[2px] bg-[#1e1509]" />
                      <span className="h-[1px] bg-[#1e1509]" />
                    </div>
                    <h2 className="text-[12px] font-extrabold tracking-[0.06em] text-[#1a1208] uppercase whitespace-nowrap">
                      SELECTED EFFECT INSPECTOR
                    </h2>
                    <div className="flex-1 flex flex-col gap-[2px]">
                      <span className="h-[2px] bg-[#1e1509]" />
                      <span className="h-[1px] bg-[#1e1509]" />
                    </div>
                  </div>

                  {/* Recessed Effect Name Plaque + EFFECT ON / OFF Toggle */}
                  <div className="flex items-center gap-2.5">
                    <div
                      className="relative flex-1 min-w-0 rounded-[4px] border border-[#3d2c12] px-1.5 py-1.5 flex items-center gap-1"
                      style={{
                        background:
                          'linear-gradient(180deg, #dfca91 0%, #c9ab67 60%, #b79651 100%)',
                        boxShadow:
                          'inset 0 1px 0 rgba(255,248,220,0.65), inset 0 -1px 2px rgba(64,44,14,0.45), 0 1px 3px rgba(0,0,0,0.35)',
                      }}
                    >
                      <span className="pointer-events-none absolute top-1 left-1">
                        <BrassRivet />
                      </span>
                      <span className="pointer-events-none absolute top-1 right-1">
                        <BrassRivet />
                      </span>
                      <span className="pointer-events-none absolute bottom-1 left-1">
                        <BrassRivet />
                      </span>
                      <span className="pointer-events-none absolute bottom-1 right-1">
                        <BrassRivet />
                      </span>

                      <button
                        type="button"
                        onClick={() => stepSelectedEffect(-1)}
                        aria-label={`Previous ${state.selectedTarget} effect`}
                        title={`Previous ${state.selectedTarget.toUpperCase()} effect`}
                        className="relative z-10 h-8 w-6 shrink-0 flex items-center justify-center rounded-[3px] border border-[#4a3615]/55 bg-gradient-to-b from-[#e7d49c]/85 to-[#b4924c]/85 text-[#1c1308] hover:from-[#f0dfa9] hover:to-[#c29f57] active:translate-y-[0.5px] active:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] shadow-[inset_0_1px_0_rgba(255,248,220,0.6),0_1px_1px_rgba(0,0,0,0.25)] transition-all cursor-pointer"
                      >
                        <ChevronLeft className="h-4 w-4 stroke-[2.5]" />
                      </button>

                      <div className="flex-1 min-w-0 text-center px-0.5 py-0.5">
                        <div className="text-[9.5px] font-extrabold tracking-[0.08em] text-[#2c1e0c] uppercase leading-none">
                          SELECTED EFFECT:
                        </div>
                        <div className="mt-0.5 text-[17px] sm:text-[19px] font-extrabold tracking-[0.03em] text-[#160f06] uppercase leading-tight truncate">
                          {selectedMeta.title}
                        </div>
                        <div className="text-[10px] font-extrabold tracking-[0.08em] text-[#281b0a] uppercase leading-none mt-0.5">
                          [{state.selectedTarget.toUpperCase()}]
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => stepSelectedEffect(1)}
                        aria-label={`Next ${state.selectedTarget} effect`}
                        title={`Next ${state.selectedTarget.toUpperCase()} effect`}
                        className="relative z-10 h-8 w-6 shrink-0 flex items-center justify-center rounded-[3px] border border-[#4a3615]/55 bg-gradient-to-b from-[#e7d49c]/85 to-[#b4924c]/85 text-[#1c1308] hover:from-[#f0dfa9] hover:to-[#c29f57] active:translate-y-[0.5px] active:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] shadow-[inset_0_1px_0_rgba(255,248,220,0.6),0_1px_1px_rgba(0,0,0,0.25)] transition-all cursor-pointer"
                      >
                        <ChevronRight className="h-4 w-4 stroke-[2.5]" />
                      </button>
                    </div>

                    {/* Effect Status Jewel + ON/OFF Bat Toggle */}
                    <div className="flex flex-col items-center shrink-0 w-[52px]">
                      <span
                        className={`mb-1.5 h-3 w-3 rounded-full border border-[#3a2a12] transition-all ${
                          selectedSlot.enabled && state.power
                            ? 'bg-[#ea3826] shadow-[0_0_9px_rgba(239,68,68,0.95)]'
                            : 'bg-[#3d2520]'
                        }`}
                      />
                      <HardwareToggle
                        bottomLabel={'EFFECT\nON / OFF'}
                        position={selectedSlot.enabled ? 'up' : 'down'}
                        onChange={(pos) => updateSelectedSlot({ enabled: pos === 'up' })}
                        ariaLabel={`Toggle ${selectedMeta.title} on or off`}
                        compact
                      />
                    </div>
                  </div>

                  {/* 3 Context-Mapped Inspector Knobs */}
                  <div className="grid grid-cols-3 gap-1.5 items-end pt-1 pb-0.5">
                    <HardwareKnob
                      label={selectedMeta.knobs[0].label}
                      value={selectedSlot.p1}
                      defaultValue={selectedMeta.knobs[0].defaultValue}
                      size="lg"
                      steppedLabels={selectedMeta.knobs[0].steppedLabels}
                      showNumbers={!selectedMeta.knobs[0].steppedLabels}
                      disabled={!selectedSlot.enabled}
                      onChange={(v) => updateSelectedSlot({ p1: v })}
                    />
                    <HardwareKnob
                      label={selectedMeta.knobs[1].label}
                      value={selectedSlot.p2}
                      defaultValue={selectedMeta.knobs[1].defaultValue}
                      size="lg"
                      showNumbers
                      disabled={!selectedSlot.enabled}
                      onChange={(v) => updateSelectedSlot({ p2: v })}
                    />
                    <HardwareKnob
                      label={selectedMeta.knobs[2].label}
                      value={selectedSlot.p3}
                      defaultValue={selectedMeta.knobs[2].defaultValue}
                      size="lg"
                      showNumbers
                      disabled={!selectedSlot.enabled}
                      onChange={(v) => updateSelectedSlot({ p3: v })}
                    />
                  </div>

                  {/* Bottom Riveted Status Nameplate */}
                  <div
                    className="flex items-center justify-between gap-2 rounded-[3px] border border-[#4a3615]/75 px-2.5 py-1"
                    style={{
                      background:
                        'linear-gradient(180deg, #d7be81 0%, #bd9c58 100%)',
                    }}
                  >
                    <BrassRivet />
                    <span className="text-[9.5px] font-extrabold tracking-[0.06em] text-[#1c1308] uppercase truncate text-center">
                      TARGET: {state.selectedTarget.toUpperCase()} · {selectedMeta.familyContext} ·{' '}
                      {selectedSlot.enabled ? 'ACTIVE' : 'BYPASSED'}
                      {activeVoice.category === 'funny' && state.selectedTarget === 'doubler'
                        ? ' · SAFE CAP'
                        : ''}
                    </span>
                    <BrassRivet />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
