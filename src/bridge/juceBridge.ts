import { EngineTelemetry } from '../dsp/dupliphonyEngine';
import { createDefaultPluginState, PluginState } from '../state/presetSchema';

interface JuceBackendApi {
  emitEvent: (eventId: string, payload: unknown) => void;
  addEventListener: (eventId: string, listener: (payload: unknown) => void) => unknown;
  removeEventListener?: (handle: unknown) => void;
}

declare global {
  interface Window {
    __JUCE__?: {
      backend?: JuceBackendApi;
    };
  }
}

export function isJuceNativeRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.__JUCE__?.backend && typeof window.__JUCE__.backend.emitEvent === 'function')
  );
}

export function emitJuceEvent(eventId: string, payload: unknown): void {
  if (!isJuceNativeRuntime()) return;
  try {
    window.__JUCE__?.backend?.emitEvent(eventId, payload);
  } catch {
    // Ignore transient native bridge errors during host teardown
  }
}

export function addJuceEventListener(
  eventId: string,
  handler: (payload: unknown) => void
): () => void {
  const backend = window.__JUCE__?.backend;
  if (!backend || typeof backend.addEventListener !== 'function') {
    return () => {};
  }
  const handle = backend.addEventListener(eventId, handler);
  return () => {
    if (typeof backend.removeEventListener === 'function' && handle !== undefined) {
      try {
        backend.removeEventListener(handle);
      } catch {
        // Ignore teardown errors
      }
    }
  };
}

export function hydrateStateFromJuce(payload: unknown): PluginState | null {
  if (!payload || typeof payload !== 'object') return null;
  return createDefaultPluginState(payload as Partial<PluginState>);
}

export function hydrateTelemetryFromJuce(
  payload: unknown,
  fallback: EngineTelemetry
): EngineTelemetry | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;

  const toWave = (raw: unknown, prev: Float32Array): Float32Array => {
    if (!Array.isArray(raw) || raw.length === 0) return prev;
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const n = Number(raw[i]);
      out[i] = Number.isFinite(n) ? n : 0;
    }
    return out;
  };

  return {
    running: Boolean(p.running ?? true),
    inputRms: Number(p.inputRms ?? 0) || 0,
    inputPeak: Number(p.inputPeak ?? 0) || 0,
    doublerRms: Number(p.doublerRms ?? 0) || 0,
    doublerPeak: Number(p.doublerPeak ?? 0) || 0,
    detectedHz: Number(p.detectedHz ?? 0) || 0,
    polyHz: [],
    confidence: Number(p.confidence ?? 0) || 0,
    latencyMs: Number(p.latencyMs ?? 4.2) || 4.2,
    humanizeLagMs: Number(p.humanizeLagMs ?? 0) || 0,
    dryMutedInMix: Boolean(p.dryMutedInMix),
    inputWaveform: toWave(p.inputWaveform, fallback.inputWaveform),
    doublerWaveform: toWave(p.doublerWaveform, fallback.doublerWaveform),
    activeVoiceHue: Number(p.activeVoiceHue ?? 186) || 186,
    isNoveltyActive: Boolean(p.isNoveltyActive),
    micError: null,
    loadedFileName: null,
  };
}
