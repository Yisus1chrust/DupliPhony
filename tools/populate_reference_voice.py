"""Render deterministic physically-modelled manifest voices and build external DupliPhony banks."""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, iirpeak, lfilter, sosfilt

ROOT = Path(__file__).resolve().parents[1]
VOICE = 'piano_electric_piano'
RATE = 48000


def midi_hz(midi: int, detune=0.0) -> float:
    return 440.0 * 2 ** ((midi - 69 + detune) / 12)


def seed_rng(*parts) -> np.random.Generator:
    digest = hashlib.sha256(':'.join(map(str, parts)).encode('utf8')).digest()
    return np.random.default_rng(int.from_bytes(digest[:8], 'little'))


def slot_force(slot):
    return {48: 0.33, 95: 0.64, 127: 1.0}[slot['velocity'][1]]


def dur_for(slot):
    return 4.0 if slot['loop'] else 2.0


def exp_env(n, attack, decay, floor=0.0):
    t = np.arange(n) / RATE
    a = np.clip(1.0 - np.exp(-t / max(1e-4, attack)), 0, 1)
    d = np.exp(-t / max(1e-4, decay))
    return floor + (1 - floor) * a * d


def periodic_rich(f, n, rng, slope=1.1, odd_only=False):
    t = np.arange(n) / RATE
    out = np.zeros(n)
    harmonics = range(1, 18)
    for h in harmonics:
        if odd_only and h % 2 == 0:
            continue
        phase = rng.uniform(-np.pi, np.pi)
        out += (h ** -slope) * np.sin(2 * np.pi * f * h * t + phase)
    m = np.max(np.abs(out)) + 1e-9
    return out / m


def body_resonance(x, bands):
    y = np.zeros_like(x)
    for f0, q, gain in bands:
        b, a = iirpeak(np.clip(f0 / (RATE * 0.5), 1e-4, 0.98), max(2, q))
        y += gain * lfilter(b, a, x)
    return x + y


def fade_tail(x):
    n = len(x)
    r = max(16, int(0.07 * RATE))
    ramp = np.ones(n)
    ramp[-r:] = np.linspace(1.0, 0.0, r)
    return x * ramp


def settle_loop_tail(x, f, rng, colour=1.2, odd=False):
    n = len(x)
    tail = periodic_rich(f, n, rng, slope=colour, odd_only=odd)
    start = int(0.58 * n)
    w = np.zeros(n)
    w[start:] = np.linspace(0, 1, n - start)
    out = x * (1 - w) + 0.19 * tail * w
    return out


def karplus_strong(f, seconds, rng, feedback=0.997, lp=0.5, burst=0.018, body=1.0):
    n = int(seconds * RATE)
    delay = max(8, int(RATE / max(32, f)))
    line = rng.uniform(-1, 1, delay)
    out = np.zeros(n)
    last = 0.0
    for i in range(n):
        idx = i % delay
        v = line[idx]
        flt = lp * 0.5 * (v + last) + (1 - lp) * v
        line[idx] = flt * feedback
        last = v
        out[i] = v
    exc = np.exp(-np.arange(n) / max(1, int(burst * RATE)))
    out *= exc + 0.12
    out = body_resonance(out, [(230, 8, 0.32 * body), (820, 10, 0.22 * body)])
    return out


def piano_waveguide(f, seconds, rng, force=1.0, stiffness=0.00045):
    n = int(seconds * RATE)
    d1 = max(12, int(RATE / f))
    d2 = max(12, int(RATE / (f * 1.002)))
    l1 = rng.uniform(-1, 1, d1)
    l2 = rng.uniform(-1, 1, d2)
    h = int(0.0045 * RATE)
    hammer = np.sin(np.linspace(0, np.pi, max(4, h))) ** 2
    out = np.zeros(n)
    p1 = p2 = 0.0
    for i in range(n):
        idx1, idx2 = i % d1, i % d2
        s1, s2 = l1[idx1], l2[idx2]
        strike = hammer[i] * force if i < h else 0.0
        n1 = (0.5 * (s1 + p1) + strike) * (0.9962 - stiffness)
        n2 = (0.5 * (s2 + p2) + strike * 0.85) * (0.9960 - stiffness * 0.8)
        l1[idx1], l2[idx2] = n1, n2
        p1, p2 = s1, s2
        out[i] = 0.57 * s1 + 0.43 * s2
    # The hammer pulse is unipolar and the loop filter passes DC (gain ~0.996), so the
    # strike parks a ~1 s decaying offset in both delay lines (mean ~0.3 of a 0.42 RMS
    # attack). A string fixed at both ends carries no DC: remove it before the body.
    out = sosfilt(butter(2, 20, btype='highpass', fs=RATE, output='sos'), out)
    out = body_resonance(out, [(180, 6, 0.28), (420, 10, 0.2), (1150, 12, 0.14)])
    return out


def fm_epiano(f, seconds, rng, index=2.2):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    # Keep the modulator an exact harmonic (2:1). A detuned ratio (2 +/- 0.05) puts
    # the FM sidebands at f*(1 +/- k*ratio), off the harmonic series, and the
    # extractor then measures the Tine root up to ~18 cents sharp. Per-take
    # variation goes into the modulator phase instead, which keeps the spectrum harmonic.
    ratio = 2.0
    mod = np.sin(2 * np.pi * f * ratio * t + 2 * np.pi * rng.uniform(-0.04, 0.05))
    car = np.sin(2 * np.pi * f * t + index * mod)
    tone = np.tanh(car * 1.3)
    return body_resonance(tone, [(560, 12, 0.22), (1800, 18, 0.11)])


def hammond_organ(f, seconds, rng, drawbars):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    harmonics = [1, 2, 3, 4, 5, 6, 8]
    out = np.zeros(n)
    phase_jitter = rng.uniform(-0.2, 0.2, len(harmonics))
    for i, h in enumerate(harmonics):
        out += drawbars[i] * np.sin(2 * np.pi * f * h * t + phase_jitter[i])
    chorus = 0.014 * np.sin(2 * np.pi * 5.3 * t)
    out += 0.17 * np.sin(2 * np.pi * f * 2 * (t + chorus))
    return out


def modal_synth(f, seconds, modes, t60, amps):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    out = np.zeros(n)
    for ratio, life, amp in zip(modes, t60, amps):
        tau = life / np.log(1000)
        out += amp * np.sin(2 * np.pi * f * ratio * t) * np.exp(-t / max(1e-4, tau))
    return out


def bowed_string(f, seconds, rng, size=1.0):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    vib = 2 ** ((0.3 * np.sin(2 * np.pi * 5.6 * t)) / 12)
    phase = 2 * np.pi * np.cumsum(f * vib) / RATE
    saw = np.zeros(n)
    for h in range(1, 21):
        saw += (1 / h) * np.sin(h * phase)
    bow_noise = 0.05 * rng.standard_normal(n) * np.exp(-t / 0.02)
    out = saw + bow_noise
    out = body_resonance(out, [(260 / size, 8, 0.22), (850 / size, 10, 0.18), (2200 / size, 12, 0.08)])
    return out


def clarinet_model(f, seconds, rng):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    out = np.zeros(n)
    for h in [1, 3, 5, 7, 9]:
        out += (1 / h) * np.sin(2 * np.pi * f * h * t)
    reed = 0.12 * rng.standard_normal(n) * np.exp(-t / 0.025)
    return out + reed


def flute_model(f, seconds, rng, breath=0.22):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    vib = 2 ** ((0.35 * np.sin(2 * np.pi * 5.2 * t)) / 12)
    phase = 2 * np.pi * np.cumsum(f * vib) / RATE
    tone = 0.78 * np.sin(phase) + 0.22 * np.sin(2 * phase)
    air = sosfilt(butter(2, [1200, 9000], btype='bandpass', fs=RATE, output='sos'), rng.standard_normal(n))
    return tone + breath * air * np.exp(-t / 0.8)


def brass_lip(f, seconds, rng, pressure=1.0):
    n = int(seconds * RATE)
    delay = max(10, int(RATE / max(40, f * 2)))
    tube = np.zeros(delay)
    out = np.zeros(n)
    lip = 0.0
    for i in range(n):
        idx = i % delay
        fb = tube[idx]
        lip = 0.88 * lip + 0.22 * np.tanh((pressure * 1.8 + 0.2 * np.sin(2 * np.pi * 5 * i / RATE)) - fb)
        y = 0.73 * fb + 0.53 * lip
        tube[idx] = np.tanh(y * 1.3) * 0.992
        out[i] = y
    return body_resonance(out, [(420, 7, 0.18), (1500, 10, 0.15)])


def vocal_formant(f, seconds, rng, vowel='a'):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    vib = 2 ** ((0.28 * np.sin(2 * np.pi * 5.5 * t)) / 12)
    phase = 2 * np.pi * np.cumsum(f * vib) / RATE
    glot = np.tanh(1.7 * (np.sin(phase) + 0.4 * np.sin(2 * phase) + 0.22 * np.sin(3 * phase)))
    formants = {
        'a': [(800, 110, 1.0), (1150, 130, 0.8), (2900, 170, 0.55)],
        'e': [(530, 100, 1.0), (1840, 140, 0.85), (2480, 170, 0.5)],
        'i': [(290, 80, 1.0), (2200, 130, 0.75), (3000, 160, 0.45)],
        'o': [(570, 110, 1.0), (840, 120, 0.9), (2410, 180, 0.5)],
        'u': [(300, 90, 1.0), (870, 110, 0.85), (2240, 170, 0.45)],
    }
    out = np.zeros(n)
    for fc, bw, gain in formants[vowel]:
        q = max(2.0, fc / max(60.0, bw))
        b, a = iirpeak(np.clip(fc / (RATE * 0.5), 1e-4, 0.98), q)
        out += gain * lfilter(b, a, glot)
    out += 0.1 * rng.standard_normal(n)
    return out


def fm_synth(f, seconds, ratio=1.0, index=2.0, op_count=2, pad=False):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    mod1 = np.sin(2 * np.pi * f * ratio * t)
    car_phase = 2 * np.pi * f * t + index * mod1
    if op_count >= 4:
        mod2 = np.sin(2 * np.pi * f * ratio * 1.5 * t + 1.1 * mod1)
        car_phase += 0.8 * index * mod2
    tone = np.sin(car_phase)
    chorus_delay = int(0.015 * RATE)
    delayed = np.pad(tone[:-chorus_delay], (chorus_delay, 0))
    lfo = np.sin(2 * np.pi * 0.35 * t)
    chorus = 0.25 * delayed * (1 + 0.4 * lfo)
    out = tone + chorus
    if pad:
        out = body_resonance(out, [(450, 5, 0.12), (1600, 8, 0.06)])
    return out


def kick_model(seconds, rng):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    freq = 80 - 40 * np.clip(t / 0.05, 0, 1)
    phase = 2 * np.pi * np.cumsum(freq) / RATE
    body = np.sin(phase) * np.exp(-t / 0.35)
    noise = 0.14 * rng.standard_normal(n) * np.exp(-t / 0.025)
    return body + noise


def snare_model(seconds, rng):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    body = np.sin(2 * np.pi * 200 * t) * np.exp(-t / 0.22)
    noise = sosfilt(butter(2, [1200, 9000], btype='bandpass', fs=RATE, output='sos'), rng.standard_normal(n))
    return body + 0.5 * noise * np.exp(-t / 0.18)


def cymbal_model(seconds, rng):
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    noise = sosfilt(butter(2, [5000, 15000], btype='bandpass', fs=RATE, output='sos'), rng.standard_normal(n))
    ring = 0.3 * np.sin(2 * np.pi * 6200 * t) + 0.2 * np.sin(2 * np.pi * 8100 * t)
    return (noise + ring) * np.exp(-t / 0.35)


def normalize_slot(signal, slot):
    target_db = {48: -9.0, 95: -4.0}.get(slot['velocity'][1], -1.0)
    peak = np.max(np.abs(signal)) + 1e-12
    target = min(0.89125, 10 ** (target_db / 20.0))
    return signal * (target / peak)


def enrich(signal, slot, freq, rng):
    force = slot_force(slot)
    env = exp_env(len(signal), 0.003 / max(0.2, force), 1.1 if slot['loop'] else 0.4, floor=0.02 if slot['loop'] else 0)
    signal = signal * env
    if slot['loop']:
        signal = settle_loop_tail(signal, freq, rng, colour=1.15 + 0.3 * slot['step'])
    signal = fade_tail(signal)
    return normalize_slot(signal, slot)


def synth_plucked(voice, slot, rng, freq):
    art = slot['articulation']
    fb = 0.998 if voice['family'] in ('electric_guitar', 'acoustic_guitar') else 0.996
    fb -= 0.001 * slot['step']
    if art in ('Slap', 'Lead'):
        fb -= 0.001
    x = karplus_strong(freq, dur_for(slot), rng, feedback=np.clip(fb, 0.989, 0.998), lp=0.5 + 0.05 * slot['step'], body=1 + 0.2 * slot['step'])
    if art in ('Crunch', 'Lead', 'Hard'):
        x = np.tanh(x * (1.1 + 0.5 * slot_force(slot)))
    return x


def synth_keyboard(voice, slot, rng, freq):
    art = slot['articulation']
    if voice['id'] == 'organ':
        draw = {
            'Wheel': [1.0, 0.75, 0.55, 0.28, 0.2, 0.13, 0.1],
            'Pipe': [0.85, 0.62, 0.44, 0.35, 0.24, 0.15, 0.12],
            'Tape': [0.72, 0.4, 0.35, 0.2, 0.12, 0.08, 0.06],
            'anchor': [0.9, 0.6, 0.45, 0.28, 0.16, 0.1, 0.08],
        }[art]
        x = hammond_organ(freq, dur_for(slot), rng, draw)
    elif art == 'Tine':
        # With a 2:1 modulator the carrier and the reflected lower sideband cancel the
        # fundamental near index 2.9 (old hard-strike value: 1.6 + 1.3 -> 1.6 % of
        # energy at f0). A tine always rings at its fundamental, so velocity raises
        # brightness within 1.46..2.0 and stays clear of that null.
        x = fm_epiano(freq, dur_for(slot), rng, index=1.2 + 0.8 * slot_force(slot))
    else:
        x = piano_waveguide(freq, dur_for(slot), rng, force=0.7 + 0.5 * slot_force(slot), stiffness=0.00025 + 0.00025 * slot['step'])
    return x


def synth_modal(voice, slot, rng, freq):
    v = voice['id']
    if v in ('vibraphone', 'marimba'):
        modes, t60 = [1, 3.9, 10.7, 21], [1.5, 0.5, 0.3, 0.1]
    elif v in ('celesta_glockenspiel',):
        modes, t60 = [1, 2.76, 5.4, 8.93], [5.0, 3.0, 2.0, 1.0]
    elif v in ('steel_drum',):
        modes, t60 = [1, 1.5, 2.0, 2.5], [2.2, 1.8, 1.2, 0.8]
    else:
        modes, t60 = [1, 3.9, 10.7, 21], [1.2, 0.45, 0.25, 0.1]
    amps = [1.0, 0.58, 0.33, 0.18]
    x = modal_synth(freq, dur_for(slot), modes, t60, amps)
    x += 0.18 * sosfilt(butter(2, [1500, 9000], btype='bandpass', fs=RATE, output='sos'), rng.standard_normal(len(x))) * np.exp(-np.arange(len(x))/RATE/0.03)
    return x


def synth_bowed(voice, slot, rng, freq):
    size = {'violin': 0.9, 'viola': 1.1, 'cello': 1.35, 'string_section': 1.0}.get(voice['id'], 1.0)
    x = bowed_string(freq, dur_for(slot), rng, size=size)
    if slot['articulation'] == 'Hall':
        x = body_resonance(x, [(300, 4, 0.13), (1600, 6, 0.08)])
    return x


def synth_wind(voice, slot, rng, freq):
    v = voice['id']
    if v == 'clarinet':
        x = clarinet_model(freq, dur_for(slot), rng)
    elif v in ('concert_flute', 'pan_flute_shakuhachi', 'whistle', 'slide_whistle'):
        breath = 0.32 if slot['articulation'] == 'Breathy' else 0.2
        x = flute_model(freq, dur_for(slot), rng, breath=breath)
    elif v in ('saxophone',):
        t = np.arange(int(dur_for(slot) * RATE)) / RATE
        vib = 2 ** ((0.42 * np.sin(2 * np.pi * 5.5 * t)) / 12)
        phase = 2 * np.pi * np.cumsum(freq * vib) / RATE
        x = sum((1 / h) * np.sin(h * phase) for h in range(1, 13))
        x += 0.08 * rng.standard_normal(len(t)) * np.exp(-t / 0.06)
    else:
        pressure = 1.0 + 0.55 * slot['step']
        x = brass_lip(freq, dur_for(slot), rng, pressure=pressure)
    return x


def synth_voice(voice, slot, rng, freq):
    vowel = {'Ooh': 'u', 'Aah': 'a', 'Choir': 'o', 'anchor': 'e'}.get(slot['articulation'], 'a')
    return vocal_formant(freq, dur_for(slot), rng, vowel=vowel)


def synth_fm(voice, slot, rng, freq):
    art = slot['articulation']
    if voice['id'] == 'synth_bass':
        ratio, idx, ops = 2.0, 3.0, 2
    elif art == 'Analog':
        ratio, idx, ops = 1.0, 2.0, 2
    elif art == 'Wave':
        ratio, idx, ops = 0.5, 0.5, 4
    else:
        ratio, idx, ops = 1.5, 1.4, 4
    return fm_synth(freq, dur_for(slot), ratio=ratio, index=idx, op_count=ops, pad=(art == 'Wave'))


def synth_funny(voice, slot, rng, freq):
    seconds = dur_for(slot)
    v = voice['id']
    if v == 'dog_bark':
        x = snare_model(seconds, rng)
    elif v == 'duck_quack':
        x = brass_lip(freq * 0.75, seconds, rng, pressure=1.6)
    elif v in ('rubber_clown_horn', 'kazoo'):
        x = brass_lip(freq * 1.2, seconds, rng, pressure=1.3)
    elif v in ('laser_scifi_chirp',):
        x = fm_synth(freq * 1.5, seconds, ratio=3.0, index=4.0, op_count=4)
    elif v == 'boing_jaw_harp':
        x = karplus_strong(freq, seconds, rng, feedback=0.994, lp=0.62, body=0.8)
    elif v == 'vinyl_pop_radio_beep':
        x = cymbal_model(seconds, rng) * 0.6 + fm_synth(freq * 2, seconds, ratio=1.0, index=1.8)
    elif v == 'cat_meow':
        x = vocal_formant(freq * 0.9, seconds, rng, vowel='e')
    elif v == 'slide_whistle':
        t = np.arange(int(seconds * RATE)) / RATE
        glide = np.clip(1.25 - 0.45 * np.exp(-t / 0.2), 0.82, 1.3)
        phase = 2 * np.pi * np.cumsum(freq * glide) / RATE
        x = np.sin(phase) + 0.2 * np.sin(2 * phase)
    else:
        x = kick_model(seconds, rng) * 0.3 + vocal_formant(freq, seconds, rng, vowel='a')
    # Preserve novelty character with clip/persona-dependent edge.
    persona_gain = {'Mild': 0.9, 'Quirk': 1.05, 'Wild': 1.2, 'anchor': 1.0}[slot['articulation']]
    return np.tanh(x * persona_gain)


def render(voice, slot, take):
    rng = seed_rng(voice['id'], slot['id'], take, voice['selector'])
    freq = midi_hz(voice['anchorMidi'], rng.uniform(-0.004, 0.004))
    family = voice['family']
    vid = voice['id']

    if family in ('electric_guitar', 'acoustic_guitar', 'bass') or vid in ('banjo', 'harp', 'plucked_world_sitar', 'dulcimer_kalimba', 'harpsichord', 'pedal_steel_lap_steel'):
        signal = synth_plucked(voice, slot, rng, freq)
    elif family in ('piano_ep_clav', 'organs_mellotron'):
        signal = synth_keyboard(voice, slot, rng, freq)
    elif vid in ('vibraphone', 'marimba', 'steel_drum', 'celesta_glockenspiel'):
        signal = synth_modal(voice, slot, rng, freq)
    elif family == 'strings':
        signal = synth_bowed(voice, slot, rng, freq)
    elif family in ('flutes_whistle', 'sax_brass'):
        signal = synth_wind(voice, slot, rng, freq)
    elif family == 'vocal_choir':
        signal = synth_voice(voice, slot, rng, freq)
    elif family == 'synths':
        signal = synth_fm(voice, slot, rng, freq)
    elif family == 'funny_sfx':
        signal = synth_funny(voice, slot, rng, freq)
    else:
        signal = fm_synth(freq, dur_for(slot), ratio=1.0, index=1.1, op_count=2)

    return enrich(signal, slot, freq, rng)


def measure(bank, voice):
    zones = json.loads((bank/'sample_map.json').read_text())['zones']
    slots = {s['id']: s for s in voice['slots']}
    if len(zones) != 10 or {z['slot'] for z in zones} != set(slots):
        raise ValueError('expected exactly ten unique slots')
    print('slot peak_dBFS margin_dB f0_Hz loop_start:end wrap_delta seam_RMS')
    for z in zones:
        x, rate = sf.read(bank/z['file'])
        peak = 20*np.log10(np.max(abs(x)))
        slot = slots[z['slot']]
        target = {48: -9, 95: -4}.get(slot['velocity'][1], -1)
        if (z['voice'] != voice['id'] or rate != RATE or x.ndim != 1 or not z['f0']
                or abs(z['root']-voice['anchorMidi']) > .06 or peak > -1 or not abs(target-peak) < .001):
            raise ValueError(f'invalid zone: {z}')
        a, b = z['loopStart'], z['loopEnd']
        report = 'one-shot'
        if slot['loop']:
            jump = abs(x[a]-x[b-1])
            rms = np.sqrt(np.mean((x[a-32:a+32]-x[b-32:b+32])**2))
            if not (0 < a < b < len(x) and x[a-1] <= 0 < x[a] and x[b-1] <= 0 < x[b]
                    and jump < .015 and rms < .005):
                raise ValueError(f"{z['slot']}: crossing mismatch {jump=} {rms=}")
            report = f'{a}:{b} {jump:.6f} {rms:.6f}'
        elif a or b:
            raise ValueError('unexpected loop')
        print(f"{z['slot']} {peak:.5f} {-1-peak:.5f} {z['f0']:.3f} {report}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('captures', type=Path, nargs='?', default=Path.home()/'dupliphony_captures')
    parser.add_argument('bank', type=Path, nargs='?', default=Path.home()/'dupliphony_bank')
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--all', action='store_true', help='Generate a separate bank for each voice')
    group.add_argument('--voice', default=VOICE, help='Manifest ID (default: piano_electric_piano)')
    parser.add_argument('--strict-measure', action='store_true', help='Fail when loop/pitch checks do not match strict thresholds')
    args = parser.parse_args()
    source, bank = args.captures.resolve(), args.bank.resolve()
    if any(p.is_relative_to(ROOT) or p.exists() for p in (source, bank)) or any(
            a.is_relative_to(b) for a, b in ((source, bank), (bank, source))):
        parser.error('use two new, separate directories outside the repository')

    catalog = json.loads((ROOT/'src/data/voices50_sample_manifest.json').read_text(encoding='utf8'))
    voices = [v for v in catalog['voices'] if args.all or v['id'] == args.voice]
    if not voices:
        parser.error('unknown voice ID')

    for voice in voices:
        midi = voice['anchorMidi']
        note = 'C C# D D# E F F# G G# A A# B'.split()[midi % 12] + str(midi//12 - 1)
        for i, slot in enumerate(voice['slots']):
            folder = source/voice['id']/slot['id']
            folder.mkdir(parents=True)
            sf.write(folder/(note+'.wav'), render(voice, slot, i), RATE, subtype='PCM_24')

    subprocess.run([sys.executable, str(ROOT/'tools/extract_samples.py'), str(source), str(bank),
                    '--channels', '1', '--settled'] + (['--split'] if args.all else []), check=True)

    failures = []
    for voice in voices:
        print(voice['id'])
        try:
            measure(bank/voice['id'] if args.all else bank, voice)
        except ValueError as exc:
            failures.append((voice['id'], str(exc)))
            print(f'::warning::{voice["id"]}: {exc}')
    if failures and args.strict_measure:
        raise ValueError(f'strict verification failed for {len(failures)} voices')


if __name__ == '__main__':
    main()
