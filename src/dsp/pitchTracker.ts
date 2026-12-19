export interface PitchEstimate {
  frequency: number; // Primary fundamental Hz (0 if unvoiced)
  confidence: number; // 0..1
  rms: number; // 0..1
  peak: number; // 0..1
  polyFrequencies: number[]; // Up to 3 simultaneous fundamentals in POLY mode
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function freqToNoteName(freq: number): string {
  if (!Number.isFinite(freq) || freq < 27.5 || freq > 4500) return '—';
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

/**
 * Fast YIN-inspired cumulative mean normalized difference (CMND) mono pitch tracker.
 * Designed for low-latency real-time tracking in browser AudioWorklet/Analyser frames.
 */
export function detectMonoPitchYIN(
  buffer: Float32Array,
  sampleRate: number,
  sensitivity: number,
  confidenceThreshold: number
): PitchEstimate {
  const n = buffer.length;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = buffer[i];
    sumSq += v * v;
    const absV = Math.abs(v);
    if (absV > peak) peak = absV;
  }
  const rms = Math.sqrt(sumSq / n);

  // Sensitivity scales gate threshold from -54dB (sens=1) to -24dB (sens=0)
  const rmsFloor = 0.002 + (1 - sensitivity) * 0.045;
  if (rms < rmsFloor) {
    return {
      frequency: 0,
      confidence: 0,
      rms,
      peak,
      polyFrequencies: [],
    };
  }

  const maxLag = Math.min(Math.floor(n / 2), Math.floor(sampleRate / 58)); // down to ~58 Hz (B1)
  const minLag = Math.max(16, Math.floor(sampleRate / 1400)); // up to ~1400 Hz (F6)

  const diff = new Float32Array(maxLag);
  for (let tau = minLag; tau < maxLag; tau++) {
    let sum = 0;
    // Stride by 2 for fast real-time browser CPU budget while keeping precision
    for (let i = 0; i < maxLag; i += 2) {
      const d = buffer[i] - buffer[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference
  const cmnd = new Float32Array(maxLag);
  cmnd[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau < maxLag; tau++) {
    runningSum += diff[tau];
    cmnd[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Threshold tightens as pitchConfidence knob rises
  const yinThreshold = 0.42 - confidenceThreshold * 0.3; // 0.42 (loose) -> 0.12 (strict)
  let bestTau = -1;
  let bestVal = 1.0;

  for (let tau = minLag; tau < maxLag - 1; tau++) {
    if (cmnd[tau] < yinThreshold) {
      while (tau + 1 < maxLag && cmnd[tau + 1] < cmnd[tau]) {
        tau++;
      }
      bestTau = tau;
      bestVal = cmnd[tau];
      break;
    }
    if (cmnd[tau] < bestVal) {
      bestVal = cmnd[tau];
      bestTau = tau;
    }
  }

  if (bestTau <= minLag || bestTau >= maxLag - 1) {
    return { frequency: 0, confidence: 0, rms, peak, polyFrequencies: [] };
  }

  // Parabolic interpolation around bestTau
  const x0 = cmnd[bestTau - 1];
  const x1 = cmnd[bestTau];
  const x2 = cmnd[bestTau + 1];
  const denom = 2 * (2 * x1 - x2 - x0);
  const shift = denom !== 0 ? (x2 - x0) / denom : 0;
  const refinedTau = bestTau + Math.max(-0.5, Math.min(0.5, shift));

  const frequency = sampleRate / refinedTau;
  const confidence = Math.max(0, Math.min(1, 1 - bestVal));

  const minConf = 0.25 + confidenceThreshold * 0.55;
  if (confidence < minConf || frequency < 55 || frequency > 1500) {
    return { frequency: 0, confidence, rms, peak, polyFrequencies: [] };
  }

  return {
    frequency,
    confidence,
    rms,
    peak,
    polyFrequencies: [frequency],
  };
}

/**
 * Polyphonic harmonic-peak estimator using FFT magnitude bins.
 * Extracts up to 3 distinct harmonic roots for POLY tracking mode.
 */
export function extractPolyHarmonicPeaks(
  freqDataDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  primaryFreq: number,
  sensitivity: number
): number[] {
  const binHz = sampleRate / fftSize;
  const minBin = Math.max(2, Math.floor(70 / binHz));
  const maxBin = Math.min(freqDataDb.length - 2, Math.floor(1400 / binHz));

  const floorDb = -74 + (1 - sensitivity) * 26;
  const candidates: Array<{ freq: number; mag: number }> = [];

  for (let i = minBin; i < maxBin; i++) {
    const m = freqDataDb[i];
    if (m > floorDb && m > freqDataDb[i - 1] && m >= freqDataDb[i + 1]) {
      // Harmonic product reinforcement (check 2nd harmonic bin)
      const h2Bin = Math.min(freqDataDb.length - 1, i * 2);
      const score = m + Math.max(0, (freqDataDb[h2Bin] - floorDb) * 0.35);
      // Quadratic bin interpolation
      const alpha = freqDataDb[i - 1];
      const beta = freqDataDb[i];
      const gamma = freqDataDb[i + 1];
      const p = 0.5 * (alpha - gamma) / (alpha - 2 * beta + gamma || 1);
      const freq = (i + Math.max(-0.5, Math.min(0.5, p))) * binHz;
      candidates.push({ freq, mag: score });
    }
  }

  candidates.sort((a, b) => b.mag - a.mag);

  const roots: number[] = [];
  if (primaryFreq > 55) roots.push(primaryFreq);

  for (const c of candidates) {
    if (roots.length >= 3) break;
    // Skip near-unisons and exact integer overtones of already-accepted roots
    const isDuplicateOrOvertone = roots.some((r) => {
      const ratio = c.freq > r ? c.freq / r : r / c.freq;
      const nearestInt = Math.round(ratio);
      return Math.abs(ratio - nearestInt) < 0.055;
    });
    if (!isDuplicateOrOvertone) {
      roots.push(c.freq);
    }
  }

  return roots;
}
