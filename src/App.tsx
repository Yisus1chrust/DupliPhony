import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioInputSourceMode,
  DemoRiffId,
  DupliPhonyEngine,
  EngineTelemetry,
} from './dsp/dupliphonyEngine';
import {
  FACTORY_PRESETS,
  loadActivePluginState,
  loadStoredPresets,
  persistActivePluginState,
  PluginState,
  PresetRecord,
  saveStoredPresets,
} from './state/presetSchema';
import {
  addJuceEventListener,
  emitJuceEvent,
  hydrateStateFromJuce,
  hydrateTelemetryFromJuce,
  isJuceNativeRuntime,
} from './bridge/juceBridge';
import { AudioSourceDock } from './ui/AudioSourceDock';
import { DupliPhonyCabinet } from './ui/DupliPhonyCabinet';

const INITIAL_TELEMETRY: EngineTelemetry = {
  running: false,
  inputRms: 0,
  inputPeak: 0,
  doublerRms: 0,
  doublerPeak: 0,
  detectedHz: 0,
  polyHz: [],
  confidence: 0,
  latencyMs: 4.2,
  humanizeLagMs: 12,
  dryMutedInMix: false,
  inputWaveform: new Float32Array(256),
  doublerWaveform: new Float32Array(256),
  activeVoiceHue: 186,
  isNoveltyActive: false,
  micError: null,
  loadedFileName: null,
};

export default function App() {
  const initialBoot = loadActivePluginState();
  const [pluginState, setPluginState] = useState<PluginState>(initialBoot.state);
  const [presets, setPresets] = useState<PresetRecord[]>(() => loadStoredPresets());
  const [activePresetId, setActivePresetId] = useState<string>(initialBoot.presetId);

  const [isPlaying, setIsPlaying] = useState(false);
  const [sourceMode, setSourceMode] = useState<AudioInputSourceMode>('demo');
  const [demoRiffId, setDemoRiffId] = useState<DemoRiffId>('blues_lead');

  const engineRef = useRef<DupliPhonyEngine | null>(null);
  const telemetryRef = useRef<EngineTelemetry>(INITIAL_TELEMETRY);

  const [uiTelemetry, setUiTelemetry] = useState({
    detectedHz: 0,
    confidence: 0,
    latencyMs: 4.2,
    humanizeLagMs: 12,
    dryMutedInMix: false,
    activeVoiceHue: 186,
    micError: null as string | null,
    loadedFileName: null as string | null,
  });

  const nativeJuceRef = useRef<boolean>(isJuceNativeRuntime());
  const suppressNextNativeEmitRef = useRef<boolean>(false);

  // Boot either the native JUCE 8 WebView bridge or the Web Audio DSP engine
  useEffect(() => {
    if (nativeJuceRef.current) {
      const offSync = addJuceEventListener('dupliphony:syncState', (payload) => {
        const nextState = hydrateStateFromJuce(payload);
        if (!nextState) return;
        suppressNextNativeEmitRef.current = true;
        setPluginState(nextState);
      });

      const offTelemetry = addJuceEventListener('dupliphony:telemetry', (payload) => {
        const t = hydrateTelemetryFromJuce(payload, telemetryRef.current);
        if (!t) return;
        telemetryRef.current = t;
        setUiTelemetry({
          detectedHz: t.detectedHz,
          confidence: t.confidence,
          latencyMs: t.latencyMs,
          humanizeLagMs: t.humanizeLagMs,
          dryMutedInMix: t.dryMutedInMix,
          activeVoiceHue: t.activeVoiceHue,
          micError: null,
          loadedFileName: null,
        });
      });

      // Notify C++ editor that JS listeners are active, and push initial UI state
      emitJuceEvent('dupliphony:uiReady', { ready: true });
      emitJuceEvent('dupliphony:syncStateFromUI', pluginState);

      return () => {
        offSync();
        offTelemetry();
      };
    }

    const engine = new DupliPhonyEngine(pluginState);
    engineRef.current = engine;

    const uiInterval = window.setInterval(() => {
      if (!engineRef.current) return;
      const t = engineRef.current.getTelemetry();
      telemetryRef.current = t;
      setUiTelemetry({
        detectedHz: t.detectedHz,
        confidence: t.confidence,
        latencyMs: t.latencyMs,
        humanizeLagMs: t.humanizeLagMs,
        dryMutedInMix: t.dryMutedInMix,
        activeVoiceHue: t.activeVoiceHue,
        micError: t.micError,
        loadedFileName: t.loadedFileName,
      });
    }, 60);

    return () => {
      window.clearInterval(uiInterval);
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push PluginState updates to JUCE C++ host or Web Audio DSP engine + localStorage persistence
  useEffect(() => {
    if (nativeJuceRef.current) {
      if (suppressNextNativeEmitRef.current) {
        suppressNextNativeEmitRef.current = false;
      } else {
        emitJuceEvent('dupliphony:syncStateFromUI', pluginState);
      }
    } else {
      engineRef.current?.updateState(pluginState);
    }
    persistActivePluginState(pluginState, activePresetId);
  }, [pluginState, activePresetId]);

  const handleUpdateState = useCallback((updater: (prev: PluginState) => PluginState) => {
    setPluginState((prev) => updater(prev));
  }, []);

  // Preset Management (Save, Load, Confirmed Erase/Reset)
  const handleSelectPreset = useCallback(
    (id: string) => {
      const target = presets.find((p) => p.id === id);
      if (!target) return;
      setActivePresetId(target.id);
      setPluginState(JSON.parse(JSON.stringify(target.state)) as PluginState);
    },
    [presets]
  );

  const handleSavePreset = useCallback(
    (name: string) => {
      const existingUser = presets.find(
        (p) => !p.factory && p.name.toLowerCase() === name.toLowerCase()
      );
      const nowIso = new Date().toISOString();
      const snapshot = JSON.parse(JSON.stringify(pluginState)) as PluginState;

      let nextPresets: PresetRecord[];
      let nextId: string;

      if (existingUser) {
        nextId = existingUser.id;
        nextPresets = presets.map((p) =>
          p.id === existingUser.id ? { ...p, name, updatedAt: nowIso, state: snapshot } : p
        );
      } else {
        nextId = `user_${Date.now()}`;
        nextPresets = [
          ...presets,
          {
            id: nextId,
            name,
            factory: false,
            updatedAt: nowIso,
            state: snapshot,
          },
        ];
      }

      setPresets(nextPresets);
      saveStoredPresets(nextPresets);
      setActivePresetId(nextId);
    },
    [pluginState, presets]
  );

  const handleErasePreset = useCallback(
    (id: string) => {
      const target = presets.find((p) => p.id === id);
      if (!target) return;

      if (target.factory) {
        // Restore clean built-in factory default
        const pristine = FACTORY_PRESETS.find((f) => f.id === target.id) ?? FACTORY_PRESETS[0];
        setPluginState(JSON.parse(JSON.stringify(pristine.state)) as PluginState);
        setActivePresetId(pristine.id);
        return;
      }

      const nextPresets = presets.filter((p) => p.id !== id);
      setPresets(nextPresets);
      saveStoredPresets(nextPresets);

      const fallback = nextPresets[0] ?? FACTORY_PRESETS[0];
      setActivePresetId(fallback.id);
      setPluginState(JSON.parse(JSON.stringify(fallback.state)) as PluginState);
    },
    [presets]
  );

  // Audio Input Controls
  const handleTogglePlay = async () => {
    const eng = engineRef.current;
    if (!eng) return;
    if (isPlaying) {
      eng.stop();
      setIsPlaying(false);
    } else {
      await eng.start();
      const t = eng.getTelemetry();
      setIsPlaying(t.running);
    }
  };

  const handleChangeSourceMode = async (mode: AudioInputSourceMode) => {
    setSourceMode(mode);
    const eng = engineRef.current;
    if (!eng) return;
    await eng.setSourceMode(mode);
    setIsPlaying(eng.getTelemetry().running);
  };

  const handleChangeDemoRiff = (riff: DemoRiffId) => {
    setDemoRiffId(riff);
    engineRef.current?.setDemoRiff(riff);
  };

  const handleUploadFile = async (file: File) => {
    const eng = engineRef.current;
    if (!eng) return;
    setSourceMode('file');
    await eng.loadAudioFile(file);
    setIsPlaying(true);
  };

  const handleTriggerPadNote = async (freqHz: number) => {
    await engineRef.current?.triggerAuditionNote(freqHz);
  };

  const showPrototypeDemoBar =
    !nativeJuceRef.current &&
    (import.meta.env.DEV || import.meta.env.VITE_PROTOTYPE_DEMO === 'true');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  // Reference logical minimum canvas matching dense vintage Marshall/Orange proportions,
  // while logicalW = vw / scale and logicalH = vh / scale guarantees 0px dead letterbox gaps.
  const refW = 1280;
  const refH = showPrototypeDemoBar ? 708 : 662;
  const scale = Math.max(0.25, Math.min(viewportSize.w / refW, viewportSize.h / refH));
  const logicalW = viewportSize.w / scale;
  const logicalH = viewportSize.h / scale;

  return (
    <main
      ref={viewportRef}
      className="relative h-dvh w-screen overflow-hidden bg-[#11100e]"
    >
      <div
        className="flex flex-col overflow-hidden"
        style={{
          width: `${logicalW}px`,
          height: `${logicalH}px`,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
        }}
      >
        <DupliPhonyCabinet
          state={pluginState}
          telemetryRef={telemetryRef}
          telemetrySnapshot={{
            dryMutedInMix: uiTelemetry.dryMutedInMix,
            humanizeLagMs: uiTelemetry.humanizeLagMs,
            confidence: uiTelemetry.confidence,
            activeVoiceHue: uiTelemetry.activeVoiceHue,
          }}
          presets={presets}
          activePresetId={activePresetId}
          onUpdateState={handleUpdateState}
          onSelectPreset={handleSelectPreset}
          onSavePreset={handleSavePreset}
          onErasePreset={handleErasePreset}
        />

        {showPrototypeDemoBar && (
          <AudioSourceDock
            isPlaying={isPlaying}
            sourceMode={sourceMode}
            demoRiffId={demoRiffId}
            detectedHz={uiTelemetry.detectedHz}
            confidence={uiTelemetry.confidence}
            latencyMs={uiTelemetry.latencyMs}
            micError={uiTelemetry.micError}
            loadedFileName={uiTelemetry.loadedFileName}
            onTogglePlay={handleTogglePlay}
            onChangeSourceMode={handleChangeSourceMode}
            onChangeDemoRiff={handleChangeDemoRiff}
            onUploadFile={handleUploadFile}
            onTriggerPadNote={handleTriggerPadNote}
          />
        )}
      </div>
    </main>
  );
}
