import React from 'react';

export interface HardwareToggleProps {
  topLabel?: string;
  bottomLabel?: string;
  position: 'up' | 'mid' | 'down';
  threeWay?: boolean;
  onChange: (next: 'up' | 'mid' | 'down') => void;
  ariaLabel: string;
  compact?: boolean;
}

export const HardwareToggle: React.FC<HardwareToggleProps> = ({
  topLabel,
  bottomLabel,
  position,
  threeWay = false,
  onChange,
  ariaLabel,
  compact = false,
}) => {
  const cycle = () => {
    if (threeWay) {
      if (position === 'up') onChange('mid');
      else if (position === 'mid') onChange('down');
      else onChange('up');
    } else {
      onChange(position === 'up' ? 'down' : 'up');
    }
  };

  const leverTranslate =
    position === 'up' ? '-translate-y-[6px]' : position === 'down' ? 'translate-y-[6px]' : 'translate-y-0';
  const leverGradient =
    position === 'up'
      ? 'linear-gradient(180deg, #ffffff 0%, #c8c5bd 45%, #55524c 100%)'
      : position === 'down'
      ? 'linear-gradient(0deg, #ffffff 0%, #c8c5bd 45%, #55524c 100%)'
      : 'linear-gradient(180deg, #e7e4dc 0%, #9b978f 55%, #484540 100%)';

  return (
    <div className="flex flex-col items-center select-none">
      {topLabel && (
        <button
          type="button"
          onClick={() => onChange('up')}
          className={`mb-1 text-[9.5px] font-extrabold uppercase tracking-[0.04em] leading-[1.08] text-center whitespace-pre-line cursor-pointer transition-colors ${
            position === 'up' ? 'text-[#7c1d15]' : 'text-[#21170b]/85 hover:text-[#1a1208]'
          }`}
        >
          {topLabel}
        </button>
      )}

      <button
        type="button"
        onClick={cycle}
        aria-label={ariaLabel}
        className={`relative flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-950 ${
          compact ? 'h-7 w-7' : 'h-8 w-8'
        }`}
      >
        {/* Outer hex nut collar */}
        <span
          className="absolute inset-0 rounded-full border border-[#2a241b]"
          style={{
            background:
              'radial-gradient(circle at 35% 30%, #eceae4 0%, #9b968d 48%, #3c3832 100%)',
            boxShadow: '0 2px 4px rgba(0,0,0,0.65), inset 0 1px 1px rgba(255,255,255,0.75)',
          }}
        />
        {/* Inner bushing recess */}
        <span
          className="relative z-10 flex h-4 w-4 items-center justify-center rounded-full"
          style={{
            background: 'radial-gradient(circle at 50% 50%, #1a1714 0%, #3d3934 100%)',
            boxShadow: 'inset 0 2px 3px rgba(0,0,0,0.9)',
          }}
        >
          {/* Chrome bat lever */}
          <span
            className={`block h-4.5 w-2.5 rounded-full transition-transform duration-150 ${leverTranslate}`}
            style={{
              background: leverGradient,
              boxShadow: '0 2px 4px rgba(0,0,0,0.85), inset 0 1px 1px rgba(255,255,255,0.9)',
            }}
          />
        </span>
      </button>

      {bottomLabel && (
        <button
          type="button"
          onClick={() => onChange('down')}
          className={`mt-1 text-[9.5px] font-extrabold uppercase tracking-[0.04em] leading-[1.08] text-center whitespace-pre-line cursor-pointer transition-colors ${
            position === 'down' ? 'text-[#7c1d15]' : 'text-[#21170b]/85 hover:text-[#1a1208]'
          }`}
        >
          {bottomLabel}
        </button>
      )}
    </div>
  );
};
