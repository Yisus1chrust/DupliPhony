import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { getVoiceById, VOICES_50, VoiceDefinition } from '../data/voices50';
import { VoiceFilterMode } from '../state/presetSchema';

export interface VoiceSelectorWindowProps {
  voiceId: string;
  filterMode: VoiceFilterMode;
  onSelectVoice: (voiceId: string) => void;
  onChangeFilter: (mode: VoiceFilterMode) => void;
}

const FILTER_ORDER: VoiceFilterMode[] = ['all', 'serious', 'funny'];

export const VoiceSelectorWindow: React.FC<VoiceSelectorWindowProps> = ({
  voiceId,
  filterMode,
  onSelectVoice,
  onChangeFilter,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeVoice = getVoiceById(voiceId);

  const filteredVoices = useMemo(() => {
    const byCat =
      filterMode === 'all'
        ? VOICES_50
        : VOICES_50.filter((v) => v.category === filterMode);
    if (!query.trim()) return byCat;
    const q = query.toLowerCase();
    return byCat.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.shortName.toLowerCase().includes(q) ||
        v.family.replace('_', ' ').includes(q)
    );
  }, [filterMode, query]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const stepVoice = (delta: number) => {
    const list =
      filterMode === 'all'
        ? VOICES_50
        : VOICES_50.filter((v) => v.category === filterMode);
    if (list.length === 0) return;
    const idx = list.findIndex((v) => v.id === activeVoice.id);
    const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    onSelectVoice(list[nextIdx].id);
  };

  // Chicken-head pointer angle: ALL = -42deg, SERIOUS = 0deg, FUNNY = +42deg
  const rotaryAngle = filterMode === 'all' ? -44 : filterMode === 'serious' ? 0 : 44;

  const cycleFilter = () => {
    const idx = FILTER_ORDER.indexOf(filterMode);
    onChangeFilter(FILTER_ORDER[(idx + 1) % FILTER_ORDER.length]);
  };

  return (
    <div ref={containerRef} className="relative flex items-center gap-2.5 sm:gap-3 w-full">
      {/* Left: 3-position vintage chicken-head filter selector (ALL / SERIOUS / FUNNY) */}
      <div className="flex flex-col items-center shrink-0 w-[68px]">
        <div className="flex items-end justify-between w-full text-[8.5px] font-extrabold tracking-tight text-[#1e1509] leading-none mb-0.5">
          <button
            type="button"
            onClick={() => onChangeFilter('all')}
            className={`cursor-pointer ${filterMode === 'all' ? 'text-[#7c1d15] underline' : 'hover:text-[#7c1d15]'}`}
          >
            ALL
          </button>
          <button
            type="button"
            onClick={() => onChangeFilter('serious')}
            className={`-translate-y-1 cursor-pointer ${
              filterMode === 'serious' ? 'text-[#7c1d15] underline' : 'hover:text-[#7c1d15]'
            }`}
          >
            SERIOUS
          </button>
          <button
            type="button"
            onClick={() => onChangeFilter('funny')}
            className={`cursor-pointer ${filterMode === 'funny' ? 'text-[#7c1d15] underline' : 'hover:text-[#7c1d15]'}`}
          >
            FUNNY
          </button>
        </div>

        {/* 3 Tick Marks + Bakelite Chicken-Head Knob */}
        <button
          type="button"
          onClick={cycleFilter}
          aria-label={`Voice catalog filter: ${filterMode}. Click to switch between All, Serious, and Funny voices.`}
          className="relative flex h-11 w-11 items-center justify-center rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-950"
        >
          {/* Rotary Skirt */}
          <span
            className="absolute inset-0.5 rounded-full"
            style={{
              background:
                'radial-gradient(circle at 35% 28%, #34302b 0%, #141210 65%, #070605 100%)',
              boxShadow: '0 4px 6px rgba(0,0,0,0.7), inset 0 1px 1px rgba(255,255,255,0.2)',
            }}
          />
          {/* Raised tapered chicken-head bar */}
          <span
            className="relative z-10 block h-8 w-2.5 rounded-t-full rounded-b-[3px] transition-transform duration-150"
            style={{
              transform: `rotate(${rotaryAngle}deg)`,
              background:
                'linear-gradient(90deg, #0d0c0a 0%, #3b3630 45%, #161411 100%)',
              boxShadow: '0 2px 3px rgba(0,0,0,0.85)',
            }}
          >
            <span className="absolute top-1 left-1/2 -translate-x-1/2 h-2.5 w-[2px] rounded-full bg-[#f0dfad]" />
          </span>
        </button>

        <span className="mt-0.5 text-[8.5px] font-tech text-[#2b1f0e]/85">
          {filterMode === 'all' ? '50 VOICES' : filterMode === 'serious' ? '40 SERIOUS' : '10 FUNNY'}
        </span>
      </div>

      {/* Right: Warm backlit vintage VU-style active voice window */}
      <div className="relative flex-1 min-w-0">
        <div className="rounded-[5px] border-[2.5px] border-[#1f1911] bg-[#16120c] p-[2px] shadow-[inset_0_2px_4px_rgba(0,0,0,0.85)]">
          <div className="vu-window relative rounded-[3px] px-2 pt-1.5 pb-1 flex flex-col justify-between min-h-[60px]">
            {/* Top row: Prev / Active Voice Name / Next */}
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => stepVoice(-1)}
                aria-label="Previous voice"
                className="p-0.5 text-[#382711]/75 hover:text-[#1a1106] cursor-pointer rounded"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                aria-haspopup="listbox"
                className="flex-1 min-w-0 flex items-center justify-center gap-1 cursor-pointer group"
              >
                <span className="truncate text-[15px] sm:text-[17px] font-extrabold tracking-[0.04em] text-[#1c1308] uppercase leading-none">
                  {activeVoice.shortName}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[#3c2a12] transition-transform ${
                    open ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => stepVoice(1)}
                aria-label="Next voice"
                className="p-0.5 text-[#382711]/75 hover:text-[#1a1106] cursor-pointer rounded"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Bottom vintage engraved silhouette icon strip */}
            <div className="mt-1 flex items-center justify-between px-1.5 border-t border-[#4b381d]/20 pt-1">
              <EngravedInstrumentIcons activeGroup={activeVoice.iconGroup} />
              <span className="text-[9px] font-tech font-semibold text-[#3f2c13]/85 shrink-0">
                #{String(activeVoice.index).padStart(2, '0')}
              </span>
            </div>
          </div>
        </div>

        {/* Hardware-styled 50-Voice Popover Browser */}
        {open && (
          <div
            role="listbox"
            aria-label="Voice catalog"
            className="absolute right-0 top-[calc(100%+6px)] z-50 w-[270px] sm:w-[300px] rounded-[6px] border-2 border-[#c6a764] bg-[#16130f] shadow-[0_18px_40px_rgba(0,0,0,0.92)] overflow-hidden"
          >
            {/* Search input */}
            <div className="flex items-center gap-1.5 border-b border-[#c6a764]/30 bg-[#1f1a13] px-2.5 py-2">
              <Search className="h-3.5 w-3.5 text-amber-300/70 shrink-0" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search 50 voices..."
                autoFocus
                className="w-full bg-transparent text-xs text-amber-100 placeholder:text-amber-200/40 focus:outline-none font-panel tracking-wide"
              />
              <span className="text-[10px] font-tech text-amber-300/60 shrink-0">
                {filteredVoices.length}
              </span>
            </div>

            {/* Scrollable Voice Catalog */}
            <div className="amp-scroll max-h-[250px] overflow-y-auto divide-y divide-[#c6a764]/12">
              {filteredVoices.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-amber-200/55">
                  No voices match &ldquo;{query}&rdquo;
                </div>
              ) : (
                filteredVoices.map((v: VoiceDefinition) => {
                  const isActive = v.id === activeVoice.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onClick={() => {
                        onSelectVoice(v.id);
                        setOpen(false);
                        setQuery('');
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#c6a764]/25 text-amber-100'
                          : 'hover:bg-amber-500/10 text-amber-100/85'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-bold tracking-wide truncate leading-tight">
                          <span className="font-tech text-[10px] text-amber-400/70 mr-1.5">
                            {String(v.index).padStart(2, '0')}
                          </span>
                          {v.name}
                        </div>
                        <div className="text-[10px] text-amber-200/55 tracking-wide">
                          {v.category === 'funny' ? 'Novelty · Safety Cap' : v.family.replace(/_/g, ' ')}
                        </div>
                      </div>
                      {isActive && (
                        <span className="text-[9.5px] font-tech uppercase text-amber-300 shrink-0">
                          ACTIVE
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const EngravedInstrumentIcons: React.FC<{ activeGroup: VoiceDefinition['iconGroup'] }> = ({
  activeGroup,
}) => {
  const iconTone = (match: boolean) =>
    match ? 'text-[#7c1d15] opacity-100' : 'text-[#3a2811] opacity-65';

  return (
    <div className="flex items-center gap-2" aria-hidden="true">
      {/* Horn / Wind */}
      <svg viewBox="0 0 24 14" className={`h-3.5 w-5 ${iconTone(activeGroup === 'wind' || activeGroup === 'brass')}`} fill="currentColor">
        <path d="M2 8.5h12l5 3.5V2l-5 3.5H2v3zm3-4.5h5v1.5H5V4z" />
      </svg>
      {/* Acoustic Guitar */}
      <svg viewBox="0 0 24 14" className={`h-3.5 w-5 ${iconTone(activeGroup === 'guitar' || activeGroup === 'strings')}`} fill="currentColor">
        <path d="M19 2l-6 5.2a3.6 3.6 0 0 0-4.4 0.3A3.5 3.5 0 0 0 4 11c1.3 1.4 3.6 1.5 5 .3a3.3 3.3 0 0 0 1-2l1.6-1.4L20.5 3.2 19 2z" />
      </svg>
      {/* Keys / Synth */}
      <svg viewBox="0 0 24 14" className={`h-3.5 w-5 ${iconTone(activeGroup === 'keys' || activeGroup === 'synth')}`} fill="currentColor">
        <path d="M2 2h20v10H2V2zm2 2v6h2.5V7.5H5.5V4H4zm4.5 0v3.5h-1V10H10V7.5H9V4h-.5zm3.5 0v6h2.5V4H12zm4.5 0v6H20V4h-3.5z" />
      </svg>
      {/* Perc / Novelty / Vocal */}
      <svg viewBox="0 0 24 14" className={`h-3.5 w-5 ${iconTone(activeGroup === 'perc' || activeGroup === 'novelty' || activeGroup === 'vocal')}`} fill="currentColor">
        <path d="M5 5h14v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5zm1-3l5 2.5L16 2l.7 1.2-4.2 2.1h-1L7.3 3.2 6 2z" />
      </svg>
    </div>
  );
};
