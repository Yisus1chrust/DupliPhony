import React, { useEffect, useRef } from 'react';
import { EngineTelemetry } from '../dsp/dupliphonyEngine';

export interface VacuumTubeDisplayProps {
  variant: 'live' | 'doubler';
  power: boolean;
  telemetryRef: React.MutableRefObject<EngineTelemetry>;
  mutedInMix?: boolean;
  muted?: boolean;
  onToggleMute?: () => void;
  voiceHueDeg?: number;
  humanizeLagMs?: number;
}

export const VacuumTubeDisplay: React.FC<VacuumTubeDisplayProps> = ({
  variant,
  power,
  telemetryRef,
  mutedInMix = false,
  muted = false,
  onToggleMute,
  voiceHueDeg = 186,
  humanizeLagMs = 0,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    let phase = variant === 'live' ? 0 : 1.7;

    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          const t = telemetryRef.current;
          const wave = variant === 'live' ? t.inputWaveform : t.doublerWaveform;
          const rms = variant === 'live' ? t.inputRms : t.doublerRms;
          const peak = variant === 'live' ? t.inputPeak : t.doublerPeak;
          const conf = t.confidence;

          ctx.clearRect(0, 0, w, h);

          const isDimmed = muted || mutedInMix;
          const dimFactor = !power ? 0.14 : muted ? 0.32 : mutedInMix ? 0.42 : 1.0;
          const energy = power ? Math.min(1, rms * 5.2 + peak * 0.45) : 0;

          // Internal glowing vacuum heater filaments (warm orange base + optional doubler cyan/voice hue)
          const glowAlpha = (0.16 + energy * 0.48) * dimFactor;
          const leftGlow = ctx.createRadialGradient(w * 0.34, h * 0.5, 4, w * 0.34, h * 0.5, w * 0.46);
          leftGlow.addColorStop(0, `rgba(255, 168, 72, ${glowAlpha * 1.15})`);
          leftGlow.addColorStop(0.55, `rgba(220, 96, 28, ${glowAlpha * 0.55})`);
          leftGlow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = leftGlow;
          ctx.fillRect(0, 0, w, h);

          if (variant === 'doubler' && power) {
            const hue = t.activeVoiceHue || voiceHueDeg;
            const rightGlow = ctx.createRadialGradient(w * 0.68, h * 0.5, 4, w * 0.68, h * 0.5, w * 0.36);
            rightGlow.addColorStop(0, `hsla(${hue}, 88%, 62%, ${glowAlpha * 0.95})`);
            rightGlow.addColorStop(0.6, `hsla(${hue}, 78%, 45%, ${glowAlpha * 0.38})`);
            rightGlow.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = rightGlow;
            ctx.fillRect(0, 0, w, h);
          }

          // Subtle internal cathode wire & vertical anode posts
          ctx.strokeStyle = `rgba(255, 198, 128, ${0.14 * dimFactor})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(14, h * 0.5);
          ctx.lineTo(w - 22, h * 0.5);
          ctx.stroke();

          // Draw live animated symmetric waveform bars + filament trace inside glass tube
          const padLeft = 18;
          const padRight = 28;
          const usableW = w - padLeft - padRight;
          const bars = 68;
          const stepX = usableW / bars;
          const cy = h * 0.5;
          phase += 0.055;

          const waveGrad = ctx.createLinearGradient(padLeft, 0, w - padRight, 0);
          if (variant === 'live') {
            waveGrad.addColorStop(0, `rgba(255, 145, 58, ${0.95 * dimFactor})`);
            waveGrad.addColorStop(0.5, `rgba(255, 224, 152, ${1.0 * dimFactor})`);
            waveGrad.addColorStop(1, `rgba(255, 138, 48, ${0.92 * dimFactor})`);
          } else {
            const hue = t.activeVoiceHue || voiceHueDeg;
            waveGrad.addColorStop(0, `rgba(255, 152, 60, ${0.95 * dimFactor})`);
            waveGrad.addColorStop(0.45, `rgba(255, 222, 148, ${1.0 * dimFactor})`);
            waveGrad.addColorStop(0.72, `hsla(${hue}, 92%, 68%, ${0.98 * dimFactor})`);
            waveGrad.addColorStop(1, `hsla(${hue}, 85%, 56%, ${0.88 * dimFactor})`);
          }

          ctx.strokeStyle = waveGrad;
          ctx.shadowColor =
            variant === 'live'
              ? `rgba(255, 150, 52, ${0.85 * dimFactor})`
              : `hsla(${t.activeVoiceHue || voiceHueDeg}, 90%, 62%, ${0.8 * dimFactor})`;
          ctx.shadowBlur = (power ? 8 + energy * 8 : 2) * (muted ? 0.35 : 1);
          ctx.lineWidth = 2.0;
          ctx.lineCap = 'round';

          for (let i = 0; i < bars; i++) {
            const normX = i / (bars - 1);
            // Taper envelope cleanly at the tube ends
            const taper = Math.sin(normX * Math.PI);
            const sampleIdx = Math.min(wave.length - 1, Math.floor(normX * wave.length));
            const rawSample = Math.abs(wave[sampleIdx] || 0);

            // Organic warm heater idle shimmer when powered on even at silence
            const idleFilament = power
              ? (0.04 + 0.03 * Math.sin(phase * 1.1 + i * 0.42) * Math.cos(i * 0.19 - phase * 0.6)) *
                (isDimmed ? 0.55 : 1)
              : 0.01;

            const amp = Math.min(
              h * 0.41,
              (idleFilament + rawSample * 2.65 + (variant === 'live' ? conf * rms * 0.9 : 0)) *
                h *
                0.48 *
                Math.pow(taper, 0.55)
            );

            const x = padLeft + i * stepX;
            ctx.beginPath();
            ctx.moveTo(x, cy - amp);
            ctx.lineTo(x, cy + amp);
            ctx.stroke();
          }

          // Bright incandescent center filament core line
          ctx.shadowBlur = 4;
          ctx.strokeStyle = `rgba(255, 244, 214, ${(0.35 + energy * 0.55) * dimFactor})`;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          for (let i = 0; i < bars; i++) {
            const normX = i / (bars - 1);
            const taper = Math.sin(normX * Math.PI);
            const sampleIdx = Math.min(wave.length - 1, Math.floor(normX * wave.length));
            const sVal = (wave[sampleIdx] || 0) * h * 0.34 * taper;
            const x = padLeft + i * stepX;
            const y = cy + (power ? sVal : 0);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.shadowBlur = 0;
        }
      }
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [variant, power, telemetryRef, mutedInMix, muted, voiceHueDeg]);

  return (
    <div className="relative flex items-center w-full h-full min-h-[86px] max-h-[146px] select-none">
      {/* Left Metallic Octal Tube Socket Base with Integrated Subtle Mute Switch */}
      <div
        className="relative z-10 h-[70%] min-h-[54px] w-[50px] shrink-0 rounded-l-[4px] border-y border-l border-[#3e3a34] flex items-center justify-center pr-1"
        style={{
          background:
            'linear-gradient(180deg, #1b1a18 0%, #575249 18%, #26231f 45%, #0e0d0b 78%, #2f2c27 100%)',
          boxShadow: 'inset -4px 0 8px rgba(0,0,0,0.85), 3px 0 8px rgba(0,0,0,0.75)',
        }}
      >
        {onToggleMute && (
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={muted}
            aria-label={
              variant === 'live'
                ? muted
                  ? 'Unmute Live Input output bus'
                  : 'Mute Live Input output bus (keeps tracker active)'
                : muted
                ? 'Unmute Doubler Voice output bus'
                : 'Mute Doubler Voice output bus'
            }
            title={
              variant === 'live'
                ? muted
                  ? 'Live bus muted (tracking active) — click to unmute'
                  : 'Mute Live bus (tracker stays active)'
                : muted
                ? 'Doubler bus muted — click to unmute'
                : 'Mute Doubler bus'
            }
            className={`group flex flex-col items-center justify-center gap-0.5 w-[38px] py-1 rounded-[3px] border transition-all duration-100 cursor-pointer focus-visible:outline-1 focus-visible:outline-amber-400 ${
              muted
                ? 'bg-[#2a120d]/95 border-[#a83824]/85 shadow-[inset_0_1px_4px_rgba(0,0,0,0.9)] translate-y-[0.5px]'
                : 'bg-[#161411]/80 border-[#6e5b3a]/45 hover:border-[#c6a764]/75 shadow-[0_1px_2px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,244,210,0.12)]'
            }`}
          >
            <span
              className={`h-1.5 w-3.5 rounded-full transition-all ${
                muted
                  ? 'bg-[#e84a32] shadow-[0_0_6px_rgba(239,68,68,0.95)]'
                  : 'bg-[#4f4433] group-hover:bg-[#7d6a49]'
              }`}
            />
            <span
              className={`text-[7.5px] font-tech font-semibold tracking-[0.06em] leading-none uppercase ${
                muted ? 'text-[#ffb4a4]' : 'text-[#c9b484]/75 group-hover:text-[#ebd7a4]'
              }`}
            >
              {muted ? 'MUTED' : 'MUTE'}
            </span>
          </button>
        )}

        {/* Brass flange ring */}
        <div
          className="absolute -right-[4px] top-0.5 bottom-0.5 w-[5px] rounded-r-[2px]"
          style={{
            background: 'linear-gradient(180deg, #8b7955 0%, #e0ca92 25%, #5c4b2b 70%, #998357 100%)',
          }}
        />
      </div>

      {/* Blown Glass Horizontal Vacuum Tube Envelope */}
      <div
        className="relative flex-1 h-[92%] min-h-[76px] -ml-1 rounded-r-[40px] rounded-l-[10px] overflow-hidden border border-[#d6c298]/30"
        style={{
          background:
            'linear-gradient(180deg, rgba(255,244,218,0.16) 0%, rgba(26,20,14,0.68) 18%, rgba(12,10,8,0.82) 52%, rgba(28,19,12,0.75) 84%, rgba(255,232,190,0.14) 100%)',
          boxShadow:
            'inset 0 8px 12px rgba(255,244,215,0.14), inset 0 -7px 12px rgba(0,0,0,0.85), 0 6px 14px rgba(0,0,0,0.72)',
        }}
      >
        {/* Internal dark mica structural spacers */}
        <div className="pointer-events-none absolute inset-y-2 left-[10%] w-[2px] bg-[#b59c74]/20" />
        <div className="pointer-events-none absolute inset-y-2 right-[14%] w-[2px] bg-[#b59c74]/20" />
        <div className="pointer-events-none absolute inset-y-3 left-[10%] right-[14%] border-y border-[#9c8460]/15" />

        {/* Live Reactive Waveform & Filament Canvas */}
        <canvas
          ref={canvasRef}
          width={360}
          height={86}
          className="relative z-10 h-full w-full block"
        />

        {/* Curved Glass Specular Highlights */}
        <div
          className="pointer-events-none absolute inset-x-3 top-[4px] h-[9px] rounded-full opacity-45"
          style={{
            background:
              'linear-gradient(180deg, rgba(255,252,240,0.65) 0%, rgba(255,252,240,0) 100%)',
          }}
        />
        <div
          className="pointer-events-none absolute inset-x-6 bottom-[5px] h-[5px] rounded-full opacity-25"
          style={{
            background:
              'linear-gradient(0deg, rgba(255,220,165,0.55) 0%, rgba(255,220,165,0) 100%)',
          }}
        />

        {/* Muted-in-mix indicator on Top Tube when silenced by 100% wet mix (avoids duplicate badge when socket MUTED is active) */}
        {variant === 'live' && mutedInMix && !muted && power && (
          <div className="pointer-events-none absolute right-3 top-1.5 z-20 text-[9.5px] font-tech tracking-wider text-amber-200/85 bg-black/55 px-1.5 py-0.5 rounded-sm border border-amber-400/25">
            DRY MUTED · TRACKING
          </div>
        )}

        {/* Subtle Humanize lag readout on Bottom Tube when active */}
        {variant === 'doubler' && power && humanizeLagMs > 8 && (
          <div className="pointer-events-none absolute right-3 bottom-1 z-20 text-[9px] font-tech tracking-wider text-amber-100/60">
            LAG {Math.round(humanizeLagMs)}ms
          </div>
        )}
      </div>

      {/* Glass Evacuation Nipple Tip */}
      <div
        className="relative -ml-0.5 h-[14px] w-[10px] shrink-0 rounded-r-full border-y border-r border-[#d6c298]/25"
        style={{
          background:
            'linear-gradient(180deg, rgba(255,244,218,0.28) 0%, rgba(35,28,20,0.72) 55%, rgba(255,232,190,0.16) 100%)',
        }}
      />
    </div>
  );
};
