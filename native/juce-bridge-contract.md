# DupliPhony — JUCE 8 Native Bridge Contract

**Product:** DupliPhony // Real-Time Melodic Doubler & Resynthesizer  
**Brand:** Modular Sound Technologies  
**Targets:** VST3, Audio Unit (AU), Standalone (JUCE 8 `WebBrowserComponent`)

---

## 1. Purpose

This document defines the deterministic parameter layout, JSON state serialization, and native WebView messaging contract between the React/TypeScript faceplate (`src/ui/`, `src/state/presetSchema.ts`, `src/data/voices50.ts`) and a JUCE 8 `AudioProcessor` + `AudioProcessorValueTreeState` (APVTS) C++ host.

The React UI renders **zero** web-only export/download/JSON/VST controls and can be bundled directly into JUCE 8 `BinaryData` via `vite build`.

---

## 2. Deterministic APVTS Parameter IDs (`dupliphony.*`)

All continuous parameters are normalized `float` values in `[0.0, 1.0]` unless specified otherwise.

### Global & Tracking Bridge

| Parameter ID | Type | Range / Choices | Default |
| :--- | :--- | :--- | :--- |
| `dupliphony.global.power` | Bool | `false` / `true` | `true` |
| `dupliphony.global.voice_id` | Choice | 50 voice IDs (`src/data/voices50.ts`) | `"whistle"` |
| `dupliphony.global.voice_filter` | Choice | `all`, `serious`, `funny` | `"serious"` |
| `dupliphony.global.tracking_mode` | Choice | `mono`, `poly` | `"mono"` |
| `dupliphony.global.latency_mode` | Choice | `live`, `precision` | `"live"` |
| `dupliphony.global.mix` | Float | `0.0` (0% Dry) – `1.0` (100% Wet, dry muted while tracking stays active) | `0.56` |
| `dupliphony.global.sensitivity` | Float | `0.0` – `1.0` | `0.62` |
| `dupliphony.global.pitch_confidence` | Float | `0.0` – `1.0` | `0.42` |
| `dupliphony.global.input_gain` | Float | `0.0` – `1.0` (`-18 dB` to `+18 dB`) | `0.58` |
| `dupliphony.global.tracking_depth` | Float | `0.0` – `1.0` | `0.72` |
| `dupliphony.global.output_trim` | Float | `0.0` – `1.0` (`-18 dB` to `+12 dB`) | `0.68` |
| `dupliphony.global.live_vol` | Float | `0.0` – `1.0` (post-FX, pre-mix Live bus level; never starves tracker) | `0.78` |
| `dupliphony.global.doubler_vol` | Float | `0.0` – `1.0` (post-FX, pre-mix Doubler voice bus level) | `0.78` |
| `dupliphony.global.live_mute` | Bool | `false` / `true` (mutes Live output bus post-FX; tracker stays active) | `false` |
| `dupliphony.global.doubler_mute` | Bool | `false` / `true` (mutes Doubler output bus post-FX) | `false` |
| `dupliphony.global.ab_test` | Bool | `false` / `true` (clean dry bypass compare) | `false` |
| `dupliphony.global.delta_diff` | Bool | `false` / `true` (Wet minus Dry audition) | `false` |

### Live Instrument Effects Rail (`dupliphony.live.<fx>.<field>`)

`<fx>` ∈ `{ inputGate, tiltEq, compressor, saturation, delay, reverb, width }`  
`<field>` ∈ `{ amount (float 0..1), enabled (bool), p1 (float 0..1), p2 (float 0..1), p3 (float 0..1) }`

### Doubler Voice Effects Rail (`dupliphony.doubler.<fx>.<field>`)

`<fx>` ∈ `{ instrumentFx, octaver, formant, realism, humanize, spread, ducking, novelty }`  
`<field>` ∈ `{ amount (float 0..1), enabled (bool), p1 (float 0..1), p2 (float 0..1), p3 (float 0..1) }`

> Note: `dupliphony.doubler.instrumentFx.{p1,p2,p3}` automatically maps to the active voice family's dedicated 3-knob DSP stage (`DEDICATED_INSTRUMENT_FX` in `src/data/voices50.ts`).

---

## 3. DSP Behavioral Invariants

1. **Pre-Mix Tracker Tap**: The pitch & envelope tracker MUST tap audio before `dupliphony.global.mix` dry attenuation. At `mix >= 0.995`, dry output gain is strictly `0.0` while tracking continues uninterrupted.
2. **Equal-Power Crossfade**:
   - `dryGain = (mix >= 0.995) ? 0.0f : std::cos(mix * halfPi)`
   - `wetGain = std::sin(mix * halfPi)`
3. **Latency Reporting**:
   - `mono` + `live`: lowest lookahead (~4 ms reported via `setLatencySamples`).
   - `poly` or `precision`: harmonic-peak FFT windowing (~16–30 ms reported via `setLatencySamples`).
4. **Novelty Safety Gain Cap**: All 10 voices with `category === "funny"` enforce a conservative gain ceiling (`<= -3 dB`) plus brickwall peak limiting on the Doubler Voice Engine output bus.

---

## 4. Serializable `PluginState` Schema

`src/state/presetSchema.ts` exports `PluginState` (v1) and `flattenStateToApvts(state)` so DAW `getStateInformation` / `setStateInformation` can round-trip presets identically to browser `localStorage`:

```json
{
  "schemaVersion": 1,
  "power": true,
  "voiceId": "whistle",
  "voiceFilter": "serious",
  "mode": "mono",
  "latency": "live",
  "mix": 0.56,
  "sensitivity": 0.62,
  "pitchConfidence": 0.42,
  "inputGain": 0.58,
  "trackingDepth": 0.72,
  "outputTrim": 0.68,
  "liveVol": 0.78,
  "doublerVol": 0.78,
  "liveMute": false,
  "doublerMute": false,
  "abTest": false,
  "deltaDiff": false,
  "selectedTarget": "doubler",
  "selectedEffectId": "instrumentFx",
  "liveFx": { "...": { "amount": 0.5, "enabled": true, "p1": 0.5, "p2": 0.5, "p3": 0.5 } },
  "doublerFx": { "...": { "amount": 0.5, "enabled": true, "p1": 0.5, "p2": 0.5, "p3": 0.5 } }
}
```

---

## 5. JUCE 8 `WebBrowserComponent` Event Channels

| Direction | Event Name | Payload |
| :--- | :--- | :--- |
| UI → JUCE | `dupliphony:setParam` | `{ id: string, value: number \| boolean \| string }` |
| UI → JUCE | `dupliphony:loadState` | `PluginState` |
| JUCE → UI | `dupliphony:syncState` | `PluginState` (on host automation / preset recall) |
| JUCE → UI | `dupliphony:telemetry` | `{ inputRms, inputPeak, doublerRms, doublerPeak, detectedHz, confidence, latencyMs, humanizeLagMs, inputWaveform[256], doublerWaveform[256] }` |

When `window.__JUCE__` is absent (browser prototype mode), `DupliPhonyEngine` (`src/dsp/dupliphonyEngine.ts`) provides the Web Audio API DSP backend automatically.
