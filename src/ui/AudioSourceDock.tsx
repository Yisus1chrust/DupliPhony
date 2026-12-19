import React, { useRef } from 'react';
import { Disc3, Mic, Music, Play, Square, Upload } from 'lucide-react';
import { AudioInputSourceMode, DemoRiffId } from '../dsp/dupliphonyEngine';
import { freqToNoteName } from '../dsp/pitchTracker';

export interface AudioSourceDockProps {
  isPlaying: boolean;
  sourceMode: AudioInputSourceMode;
  demoRiffId: DemoRiffId;
  detectedHz: number;
  confidence: number;
  latencyMs: number;
  micError: string | null;
  loadedFileName: string | null;
  onTogglePlay: () => void;
  onChangeSourceMode: (mode: AudioInputSourceMode) => void;
  onChangeDemoRiff: (riff: DemoRiffId) => void;
  onUploadFile: (file: File) => void;
  onTriggerPadNote: (freqHz: number) => void;
}

const AUDITION_NOTES = [
  { label: 'A3', hz: 220.0 },
  { label: 'C4', hz: 261.63 },
  { label: 'D4', hz: 293.66 },
  { label: 'E4', hz: 329.63 },
  { label: 'G4', hz: 392.0 },
  { label: 'A4', hz: 440.0 },
];

export const AudioSourceDock: React.FC<AudioSourceDockProps> = ({
  isPlaying,
  sourceMode,
  demoRiffId,
  detectedHz,
  confidence,
  latencyMs,
  micError,
  loadedFileName,
  onTogglePlay,
  onChangeSourceMode,
  onChangeDemoRiff,
  onUploadFile,
  onTriggerPadNote,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="w-full shrink-0 border-t border-[#c6a764]/25 bg-[#12100d] px-4 py-2">
      <div className="flex items-center justify-between gap-3">
        {/* Left: Input Source Switcher + Transport */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            className={`flex items-center gap-1.5 rounded-[5px] px-3 py-1.5 text-xs font-bold uppercase tracking-wider cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              isPlaying
                ? 'bg-[#b42318] text-white hover:bg-[#d92d20]'
                : 'bg-[#c9a85c] text-[#171108] hover:bg-[#dec17d]'
            }`}
          >
            {isPlaying ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {isPlaying ? 'Stop Input' : 'Start Audio'}
          </button>

          <div className="flex items-center rounded-[5px] bg-[#0c0b09] p-0.5 border border-[#c6a764]/20">
            <button
              type="button"
              onClick={() => onChangeSourceMode('demo')}
              className={`flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap ${
                sourceMode === 'demo'
                  ? 'bg-[#2a2217] text-amber-200'
                  : 'text-amber-100/55 hover:text-amber-100'
              }`}
            >
              <Music className="h-3 w-3" />
              Demo Riff
            </button>
            <button
              type="button"
              onClick={() => onChangeSourceMode('mic')}
              className={`flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap ${
                sourceMode === 'mic'
                  ? 'bg-[#2a2217] text-amber-200'
                  : 'text-amber-100/55 hover:text-amber-100'
              }`}
            >
              <Mic className="h-3 w-3" />
              Live Mic
            </button>
            <button
              type="button"
              onClick={() => {
                onChangeSourceMode('file');
                if (!loadedFileName) fileInputRef.current?.click();
              }}
              className={`flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap ${
                sourceMode === 'file'
                  ? 'bg-[#2a2217] text-amber-200'
                  : 'text-amber-100/55 hover:text-amber-100'
              }`}
            >
              <Disc3 className="h-3 w-3" />
              Audio File
            </button>
          </div>

          {/* Contextual Source Controls */}
          {sourceMode === 'demo' && (
            <select
              aria-label="Demo riff pattern"
              value={demoRiffId}
              onChange={(e) => {
                onChangeDemoRiff(e.target.value as DemoRiffId);
                e.currentTarget.blur();
              }}
              onWheel={(e) => e.currentTarget.blur()}
              className="rounded-[5px] border border-[#c6a764]/25 bg-[#1b1712] px-2.5 py-1 text-xs font-semibold text-amber-100 focus:outline-none focus:ring-1 focus:ring-amber-400 cursor-pointer"
            >
              <option value="blues_lead">Blues Guitar Riff</option>
              <option value="whistle_melody">Melodic Whistle Phrase</option>
              <option value="funk_bass">Funk Bass Groove</option>
              <option value="poly_chords">Polyphonic Chords</option>
            </select>
          )}

          {sourceMode === 'file' && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-[5px] border border-[#c6a764]/30 bg-[#1c1711] px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-[#2a2218] cursor-pointer whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              {loadedFileName ? loadedFileName.slice(0, 22) : 'Load WAV / MP3'}
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onUploadFile(f);
            }}
          />

          {micError && (
            <span className="text-xs text-red-400 font-medium">{micError}</span>
          )}
        </div>

        {/* Center: Quick Test Tone / Note Audition Pad */}
        <div className="flex items-center gap-1">
          <span className="text-[10.5px] font-bold uppercase tracking-wider text-amber-200/50 mr-1 whitespace-nowrap">
            Test Notes
          </span>
          {AUDITION_NOTES.map((n) => (
            <button
              key={n.label}
              type="button"
              onClick={() => onTriggerPadNote(n.hz)}
              className="rounded-[4px] border border-[#c6a764]/25 bg-[#1d1812] px-2 py-1 text-[11px] font-tech text-amber-100 hover:bg-[#c6a764] hover:text-[#161108] active:scale-95 transition-colors cursor-pointer"
            >
              {n.label}
            </button>
          ))}
        </div>

        {/* Right: Clean Unboxed Pitch & Latency Readout */}
        <div className="flex items-center gap-2 text-[11px] font-tech text-amber-200/75 whitespace-nowrap">
          <span>
            Pitch:{' '}
            <strong className="text-amber-100">
              {confidence > 0.25 ? `${freqToNoteName(detectedHz)} (${Math.round(detectedHz)} Hz)` : '—'}
            </strong>
          </span>
          <span aria-hidden="true" className="text-amber-200/30">·</span>
          <span>
            Track: <strong className="text-amber-100">{Math.round(confidence * 100)}%</strong>
          </span>
          <span aria-hidden="true" className="text-amber-200/30">·</span>
          <span>
            Latency: <strong className="text-amber-100">{latencyMs.toFixed(1)} ms</strong>
          </span>
        </div>
      </div>
    </div>
  );
};
