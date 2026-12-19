import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface HardwareKnobProps {
  label: string;
  value: number; // 0..1
  onChange: (value: number) => void;
  defaultValue?: number;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  steppedLabels?: [string, string, string];
  showNumbers?: boolean;
  leftTag?: string;
  rightTag?: string;
  selected?: boolean;
  recessedPad?: boolean;
  bypassed?: boolean;
  onSelect?: () => void;
  onToggleBypass?: () => void;
  paramId?: string;
  disabled?: boolean;
  formatValue?: (val: number) => string;
}

const SIZE_PX: Record<NonNullable<HardwareKnobProps['size']>, number> = {
  sm: 36,
  md: 44,
  lg: 54,
  xl: 68,
};

/**
 * Maps a screen pointer position relative to the dial ring rect into a
 * normalized potentiometer angle [0..1] spanning -135 deg (7:30) to +135 deg (4:30).
 */
function coordsToDialValue(
  clientX: number,
  clientY: number,
  rect: DOMRect
): { value: number; distRatio: number } {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const radius = Math.max(1, Math.min(rect.width, rect.height) / 2);
  const distRatio = Math.hypot(dx, dy) / radius;

  // 12 o'clock = 0 deg, 3 o'clock = +90 deg, 9 o'clock = -90 deg
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  if (deg > 180) deg -= 360;

  if (deg <= -135) return { value: 0, distRatio };
  if (deg >= 135) return { value: 1, distRatio };
  return { value: (deg + 135) / 270, distRatio };
}

export const HardwareKnob: React.FC<HardwareKnobProps> = ({
  label,
  value,
  onChange,
  defaultValue = 0.5,
  size = 'md',
  steppedLabels,
  showNumbers = false,
  leftTag,
  rightTag,
  selected = false,
  recessedPad = false,
  bypassed = false,
  onSelect,
  onToggleBypass,
  paramId,
  disabled = false,
  formatValue,
}) => {
  const [dragging, setDragging] = useState(false);
  const dialRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<'ring' | 'vertical'>('vertical');
  const startYRef = useRef(0);
  const startValRef = useRef(value);
  const lastValRef = useRef(value);

  const px = SIZE_PX[size];
  const clamped = Math.max(0, Math.min(1, value));
  // -135 deg (7:30) to +135 deg (4:30)
  const angleDeg = -135 + clamped * 270;

  const commit = useCallback(
    (next: number) => {
      const c = Math.max(0, Math.min(1, next));
      lastValRef.current = c;
      onChange(c);
    },
    [onChange]
  );

  const cancelDrag = useCallback(() => {
    setDragging(false);
  }, []);

  // Cleanly terminate drag on window pointerup or window blur (zero sticky state)
  useEffect(() => {
    if (!dragging) return;
    window.addEventListener('pointerup', cancelDrag);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('pointerup', cancelDrag);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('blur', cancelDrag);
    };
  }, [dragging, cancelDrag]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    if (onSelect) onSelect();

    const rect = dialRef.current?.getBoundingClientRect();
    let initialVal = clamped;

    if (rect) {
      const { value: dialVal, distRatio } = coordsToDialValue(e.clientX, e.clientY, rect);
      // Tapping on the outer ring / tick marks / outer rim immediately snaps to that angle
      // Tapping dead-center on the brass cap initiates smooth vertical DAW plugin drag
      if (distRatio >= 0.34) {
        initialVal = dialVal;
        commit(dialVal);
        dragModeRef.current = 'ring';
      } else {
        dragModeRef.current = 'vertical';
      }
    } else {
      dragModeRef.current = 'vertical';
    }

    startYRef.current = e.clientY;
    startValRef.current = initialVal;
    lastValRef.current = initialVal;
    // Intentionally omit setPointerCapture so leaving the knob hitbox immediately cancels drag
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    if (e.buttons === 0) {
      setDragging(false);
      return;
    }

    const rect = dialRef.current?.getBoundingClientRect();
    if (!rect) return;

    if (dragModeRef.current === 'ring') {
      const { value: dialVal, distRatio } = coordsToDialValue(e.clientX, e.clientY, rect);
      if (distRatio >= 0.22) {
        // Prevent accidental wrap-around across the 6 o'clock dead zone during circular drag
        if (Math.abs(dialVal - lastValRef.current) < 0.72) {
          commit(dialVal);
        }
      } else {
        // If user slides into the center cap while holding, transition smoothly to vertical drag
        dragModeRef.current = 'vertical';
        startYRef.current = e.clientY;
        startValRef.current = lastValRef.current;
      }
    } else {
      // Scale-invariant vertical DAW plugin drag inside the hitbox
      const dy = startYRef.current - e.clientY;
      const travelPx = Math.max(40, rect.height * (e.shiftKey ? 3.2 : 1.15));
      commit(startValRef.current + dy / travelPx);
    }
  };

  // Leaving the active knob hitbox cancels drag immediately (no sticky state)
  const handleHitboxExit = () => {
    if (dragging) {
      setDragging(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      commit(clamped + step);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      commit(clamped - step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commit(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      commit(1);
    }
  };

  const displayReadout = formatValue
    ? formatValue(clamped)
    : steppedLabels
    ? steppedLabels[clamped < 0.33 ? 0 : clamped < 0.67 ? 1 : 2]
    : `${Math.round(clamped * 100)}%`;

  // Tick marks around the dial
  const tickCount = 11;
  const ringSize = px + (showNumbers ? 28 : 18);
  const center = ringSize / 2;
  const tickRadius = px / 2 + 4.5;
  const numRadius = px / 2 + 11;

  const padClasses = recessedPad
    ? selected
      ? 'w-full rounded-[5px] px-1 py-1 bg-[#938262]/80 saturate-[0.52] brightness-[0.86] border border-[#4a3718]/85 border-b-[#e8d297]/45 shadow-[inset_0_2px_5px_rgba(15,10,3,0.75),inset_0_1px_1px_rgba(0,0,0,0.55)] translate-y-[1.5px] transition-all duration-100 cursor-pointer'
      : 'w-full rounded-[5px] px-1 py-1 bg-gradient-to-b from-[#e4ca89]/35 to-[#b6954f]/25 border border-[#f5e3ad]/45 border-b-[#6c4f1c]/70 border-r-[#6c4f1c]/55 shadow-[0_1.5px_2px_rgba(28,18,6,0.45),inset_0_1px_0_rgba(255,248,220,0.4)] hover:brightness-[1.03] active:translate-y-[1px] transition-all duration-100 cursor-pointer'
    : '';

  return (
    <div
      onClick={recessedPad && onSelect ? onSelect : undefined}
      className={`group relative flex flex-col items-center select-none ${padClasses} ${
        disabled ? 'opacity-50' : ''
      }`}
      data-param-id={paramId}
    >
      {/* Top stepped label (e.g., Crunch) — clickable to jump to 50% */}
      {steppedLabels && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (onSelect) onSelect();
            commit(0.5);
          }}
          className="text-[10px] font-bold tracking-tight text-[#23190c] hover:text-[#7c1d15] leading-none mb-0.5 whitespace-nowrap cursor-pointer"
        >
          {steppedLabels[1]}
        </button>
      )}

      {/* Full Dial Ring Hitbox: tap ring to jump + circular/vertical drag; releases on exit */}
      <div
        ref={dialRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        aria-valuetext={displayReadout}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={cancelDrag}
        onPointerCancel={cancelDrag}
        onPointerLeave={handleHitboxExit}
        onMouseLeave={handleHitboxExit}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => {
          if (!disabled) commit(defaultValue);
        }}
        title={`${label}: ${displayReadout} (tap dial tick to jump, drag vertically or around ring, double-click to reset)`}
        className="relative flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-950 focus-visible:outline-offset-2"
        style={{ width: ringSize, height: ringSize, touchAction: 'none' }}
      >
        {/* Radial ticks & optional 0..10 markings */}
        <svg
          width={ringSize}
          height={ringSize}
          viewBox={`0 0 ${ringSize} ${ringSize}`}
          className="pointer-events-none absolute inset-0"
          aria-hidden="true"
        >
          {Array.from({ length: tickCount }).map((_, idx) => {
            const deg = -135 + (idx / (tickCount - 1)) * 270;
            const rad = ((deg - 90) * Math.PI) / 180;
            const r1 = tickRadius;
            const r2 = tickRadius + (idx % 2 === 0 ? 3.5 : 2.2);
            const x1 = center + Math.cos(rad) * r1;
            const y1 = center + Math.sin(rad) * r1;
            const x2 = center + Math.cos(rad) * r2;
            const y2 = center + Math.sin(rad) * r2;

            const nx = center + Math.cos(rad) * numRadius;
            const ny = center + Math.sin(rad) * numRadius;

            return (
              <g key={idx}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="#1c140a"
                  strokeWidth={idx % 5 === 0 ? 1.4 : 0.9}
                  strokeLinecap="round"
                  opacity={0.85}
                />
                {showNumbers && (
                  <text
                    x={nx}
                    y={ny + 2.5}
                    textAnchor="middle"
                    fontSize="7.5"
                    fontWeight="700"
                    fill="#1d1409"
                    className="font-tech"
                  >
                    {idx}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {/* Left/Right stepped labels (e.g., Clean / Lead) */}
        {steppedLabels && (
          <>
            <button
              type="button"
              disabled={disabled}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (onSelect) onSelect();
                commit(0);
              }}
              className="absolute -left-2.5 bottom-0.5 z-10 text-[9.5px] font-bold text-[#23190c] hover:text-[#7c1d15] leading-none cursor-pointer"
            >
              {steppedLabels[0]}
            </button>
            <button
              type="button"
              disabled={disabled}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (onSelect) onSelect();
                commit(1);
              }}
              className="absolute -right-2 bottom-0.5 z-10 text-[9.5px] font-bold text-[#23190c] hover:text-[#7c1d15] leading-none cursor-pointer"
            >
              {steppedLabels[2]}
            </button>
          </>
        )}

        {/* Fluted black skirt + brushed gold cap knob */}
        <div
          style={{ width: px, height: px }}
          className={`pointer-events-none relative rounded-full transition-shadow ${
            selected && !recessedPad
              ? 'ring-2 ring-[#9b1c1c] shadow-[0_0_10px_rgba(180,35,24,0.45)]'
              : ''
          }`}
        >
          {/* Outer fluted dark bakelite skirt */}
          <div
            className="absolute inset-0 rounded-full"
            style={{
              background:
                'repeating-conic-gradient(from 0deg, #1b1815 0deg 10deg, #0b0a08 10deg 18deg)',
              boxShadow:
                '0 4px 7px rgba(0,0,0,0.68), 0 1px 2px rgba(0,0,0,0.85), inset 0 1px 1px rgba(255,255,255,0.18)',
            }}
          />

          {/* Inner spun brushed gold cap */}
          <div
            className="absolute rounded-full flex items-center justify-center transition-transform duration-75 ease-out"
            style={{
              inset: Math.max(4, Math.round(px * 0.14)),
              background:
                'conic-gradient(from 40deg, #e7cf93, #b9964f, #f0da9f, #9e7c39, #e5cc8c, #b59148, #e7cf93)',
              boxShadow:
                'inset 0 1px 2px rgba(255,248,220,0.8), inset 0 -1px 2px rgba(68,46,12,0.75), 0 1px 3px rgba(0,0,0,0.8)',
              transform: `rotate(${angleDeg}deg)`,
            }}
          >
            {/* Indicator notch */}
            <div
              className="absolute top-[2px] w-[2.5px] rounded-full bg-[#151009]"
              style={{
                height: Math.max(7, Math.round(px * 0.24)),
                boxShadow: '0 0 1px rgba(255,240,190,0.45)',
              }}
            />
          </div>

          {/* Subtle bypass scrim when effect is off */}
          {bypassed && (
            <div className="pointer-events-none absolute inset-0 rounded-full bg-black/35" />
          )}
        </div>

        {/* Floating precision value tooltip while actively dragging */}
        {dragging && (
          <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 z-30 rounded bg-[#14110d] px-1.5 py-0.5 text-[10px] font-tech text-amber-200 border border-amber-500/40 shadow-md whitespace-nowrap">
            {displayReadout}
          </div>
        )}
      </div>

      {/* Optional left/right endpoints (e.g. 0% DRY / 100% WET on MIX knob) */}
      {(leftTag || rightTag) && (
        <div className="flex items-center justify-between w-full gap-2 -mt-1 px-0.5 text-[9px] font-bold leading-tight text-[#21170b]">
          <button
            type="button"
            disabled={disabled}
            onClick={() => commit(0)}
            className="text-left whitespace-pre-line hover:text-[#7c1d15] cursor-pointer"
          >
            {leftTag}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => commit(1)}
            className="text-right whitespace-pre-line hover:text-[#7c1d15] cursor-pointer"
          >
            {rightTag}
          </button>
        </div>
      )}

      {/* Label + optional bypass indicator button */}
      <div className="mt-0.5 flex items-center gap-1 max-w-full">
        {onToggleBypass && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleBypass();
              if (onSelect) onSelect();
            }}
            aria-label={`${bypassed ? 'Enable' : 'Bypass'} ${label}`}
            title={bypassed ? `${label} bypassed — click to enable` : `${label} active — click to bypass`}
            className="flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-[#2a1f0f] bg-[#1a140d] cursor-pointer focus-visible:outline-1 focus-visible:outline-amber-900"
          >
            <span
              className={`block h-1.5 w-1.5 rounded-full transition-colors ${
                bypassed
                  ? 'bg-[#463b2d]'
                  : 'bg-[#e33223] shadow-[0_0_5px_rgba(239,68,68,0.95)]'
              }`}
            />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (onSelect) onSelect();
          }}
          className={`text-[9.5px] sm:text-[10px] font-extrabold tracking-[0.025em] uppercase leading-tight text-center transition-colors truncate ${
            onSelect ? 'cursor-pointer hover:text-[#5c160f]' : 'cursor-default'
          } ${
            selected && recessedPad
              ? 'text-[#1c1308]'
              : selected
              ? 'text-[#7c1d15] underline decoration-[#7c1d15]/60 underline-offset-2'
              : 'text-[#1c1409]'
          }`}
        >
          {label}
        </button>
      </div>
    </div>
  );
};
