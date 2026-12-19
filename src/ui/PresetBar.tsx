import React, { useState } from 'react';
import { Check, Save, Trash2, X } from 'lucide-react';
import { PresetRecord } from '../state/presetSchema';

export interface PresetBarProps {
  presets: PresetRecord[];
  activePresetId: string;
  onSelectPreset: (id: string) => void;
  onSavePreset: (name: string) => void;
  onErasePreset: (id: string) => void;
}

/**
 * Compact hardware-integrated Preset bar supporting Save and Erase (with confirmation)
 * synced to localStorage + PluginState schema. Zero VST/JSON/Export/Download buttons.
 */
export const PresetBar: React.FC<PresetBarProps> = ({
  presets,
  activePresetId,
  onSelectPreset,
  onSavePreset,
  onErasePreset,
}) => {
  const [mode, setMode] = useState<'idle' | 'saving' | 'confirmErase'>('idle');
  const [draftName, setDraftName] = useState('');

  const activePreset = presets.find((p) => p.id === activePresetId) ?? presets[0];

  const handleStartSave = () => {
    setDraftName(activePreset && !activePreset.factory ? activePreset.name : '');
    setMode('saving');
  };

  const handleConfirmSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    onSavePreset(trimmed);
    setDraftName('');
    setMode('idle');
  };

  const handleConfirmErase = () => {
    if (!activePreset) return;
    onErasePreset(activePreset.id);
    setMode('idle');
  };

  if (mode === 'saving') {
    return (
      <form
        onSubmit={handleConfirmSave}
        className="flex items-center gap-1.5 rounded-[4px] border border-[#2a1f0f] bg-[#1a140d] px-1.5 py-1"
      >
        <input
          type="text"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          placeholder="Preset name..."
          maxLength={28}
          autoFocus
          className="flex-1 min-w-0 bg-transparent text-[11px] font-semibold text-amber-100 placeholder:text-amber-200/45 focus:outline-none px-1"
        />
        <button
          type="submit"
          aria-label="Confirm save preset"
          className="flex items-center gap-0.5 rounded bg-[#c6a764] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#171108] hover:bg-[#dec17f] cursor-pointer whitespace-nowrap shrink-0"
        >
          <Check className="h-3 w-3" />
          Save
        </button>
        <button
          type="button"
          onClick={() => setMode('idle')}
          aria-label="Cancel save"
          className="rounded p-0.5 text-amber-200/70 hover:text-amber-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>
    );
  }

  if (mode === 'confirmErase') {
    const isFactory = activePreset?.factory;
    return (
      <div className="flex items-center justify-between gap-1.5 rounded-[4px] border border-[#7c1d15] bg-[#24120e] px-2 py-1">
        <span className="text-[10.5px] font-bold text-amber-100 truncate">
          {isFactory ? 'Reset factory preset?' : `Erase "${activePreset?.name}"?`}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleConfirmErase}
            className="rounded bg-[#b42318] px-2 py-0.5 text-[10px] font-extrabold uppercase text-white hover:bg-[#d92d20] cursor-pointer whitespace-nowrap"
          >
            {isFactory ? 'Reset' : 'Erase'}
          </button>
          <button
            type="button"
            onClick={() => setMode('idle')}
            className="rounded bg-[#3b2c1a] px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-200 hover:bg-[#4e3a22] cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5 w-full">
      <div className="relative flex-1 min-w-0">
        <select
          aria-label="Select preset"
          value={activePresetId}
          onChange={(e) => {
            onSelectPreset(e.target.value);
            e.currentTarget.blur();
          }}
          onWheel={(e) => {
            e.currentTarget.blur();
          }}
          className="w-full appearance-none rounded-[4px] border border-[#2a1f0f] bg-[#1b150d] px-2 py-1 pr-6 text-[11px] font-bold tracking-wide text-[#f2dfb0] focus:outline-none focus:ring-1 focus:ring-amber-400 cursor-pointer truncate"
        >
          <optgroup label="Factory Defaults">
            {presets
              .filter((p) => p.factory)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </optgroup>
          {presets.some((p) => !p.factory) && (
            <optgroup label="User Presets">
              {presets
                .filter((p) => !p.factory)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-amber-300/75">
          ▼
        </span>
      </div>

      <button
        type="button"
        onClick={handleStartSave}
        title="Save current settings as preset"
        className="flex items-center gap-1 rounded-[4px] border border-[#2a1f0f] bg-[#1f180e] px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-[#edd79f] hover:bg-[#2d2315] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
      >
        <Save className="h-3 w-3" />
        Save
      </button>

      <button
        type="button"
        onClick={() => setMode('confirmErase')}
        title={activePreset?.factory ? 'Reset factory default' : 'Erase selected user preset'}
        className="flex items-center gap-1 rounded-[4px] border border-[#3a1a14] bg-[#26140f] px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-[#f4b4a6] hover:bg-[#3a1c14] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
      >
        <Trash2 className="h-3 w-3" />
        Erase
      </button>
    </div>
  );
};
