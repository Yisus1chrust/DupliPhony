"""Render original manifest voices and prepare an external DupliPhony bank. No network."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

ROOT = Path(__file__).resolve().parents[1]
VOICE = 'piano_electric_piano'
RATE = 48000


def strike(slot, midi, seed):
    rng = np.random.default_rng(73100 + seed)
    model = slot['articulation']
    force = {'soft': .3, 'sustain': .62, 'accent': 1., 'anchor': .71}[slot['id'].split('_')[0]]
    # Strike point, stiffness, damping, hammer contact duration and pickup colour.
    point, stiff, decay, contact, colour = {
        'Grand': (.126, .000105, .76, .003, .87),
        'Tine': (.21, .000032, 1.12, .0015, 1.25),
        'Clav': (.086, .000068, .39, .0007, .67),
        'anchor': (.16, .000077, .88, .002, 1.)}[model]
    point *= rng.uniform(.97, 1.03)
    contact *= (1.22 - .51*force) * rng.uniform(.93, 1.07)
    hz = 440 * 2**((midi-69+rng.uniform(-.012, .012))/12)
    t = np.arange(RATE * (4 if slot['loop'] else 2)) / RATE
    phase = 2*np.pi*hz*(t + .000045*force*(1-np.exp(-t/.032)))
    # The quiet, fundamental-dominated tail settles before the loop search window.
    body = np.zeros_like(t)
    for n in range(1, 27):
        ratio = n*np.sqrt(1+stiff*(n*n-1))
        weight = np.sin(np.pi*point*n)/np.sin(np.pi*point) * n**(-colour)
        weight *= np.exp(-(n-1)/(.95+force*5))
        if model == 'Clav':
            weight *= np.cos(.185*n)
        envelope = np.exp(-t*(1+(n-1)*1.9)/decay)
        if n == 1 and slot['loop']:
            envelope = .18 + .82*np.exp(-t*7/decay)
        elif slot['loop']:
            envelope *= np.exp(-t*6)
        mode = np.sin(phase*ratio)
        if model == 'Grand':  # coupled unison string
            mode = mode + .28*np.exp(-t*6)*(np.sin(phase*ratio*1.0015)-mode)
        body += weight * envelope * mode
    if model == 'Tine':
        body += .26*force*np.sin(phase*5.02)*np.exp(-t/.075)
        body = np.tanh(body*(.82+force*.6))
    # Filtered mallet/key impact and a short soundboard resonance.
    noise = sosfilt(butter(2, [400, 3400+4200*force], fs=RATE, btype='band', output='sos'),
                    rng.standard_normal(len(t)))
    hit = (.32*noise + .16*np.sin(2*np.pi*132*t))*np.exp(-t/(3*contact))
    signal = body*(-np.expm1(-t/contact)) + force*hit
    signal *= np.minimum(1, (t[-1]-t)/.09)
    return signal * (.8*force / np.max(np.abs(signal)))


# Attack (ms), decay (s), spectral slope, onset noise and amplitude modulation rate.
PROFILES = {
    'BREATH & EDGE': (31, 2, 2.1, .16, 5), 'AMP VOICING': (3, .89, .85, .04, 4),
    'BODY & STRING': (2, .52, 1.2, .1, 2), 'TECHNIQUE': (6, .71, 1.4, .08, 3),
    'ENGINE STAGE': (14, 1.4, .9, .01, 3), 'DRAWBAR & TAPE': (9, 4, 1.1, .05, 6),
    'BOW & ROOM': (62, 3, 1., .09, 5), 'EMBOUCHURE': (24, 2, 1.12, .08, 5),
    'TRANSIENT BED': (1, .38, 1.45, .13, 1), 'FORMANT STAGE': (110, 4, 1.3, .07, 4),
    'ACTION & TINE': (1.5, .27, .78, .09, 2), 'NOVELTY ENGINE': (5, .66, 1., .05, 8)
}

# Dominant partial, decay multiplier, and optional non-harmonic strike mode.
COLOUR = {
    'violin': (7, 1, 0), 'viola': (4, .8, 0), 'cello': (2, 1.3, 0),
    'string_section': (5, 2, 3.02), 'trumpet': (6, 1, 0), 'trombone': (3, .85, 0),
    'french_horn': (2, 1.5, 0), 'tuba': (2, .62, 0), 'saxophone': (4, 1, 0),
    'clarinet': (3, 1.3, 0), 'oboe': (7, .9, 0), 'bassoon': (5, .65, 0),
    'harmonica': (8, 1.1, 0), 'brass_section': (4, 2, 2.02),
    'harpsichord': (8, 1.7, 5.03), 'vibraphone': (4, 3, 9.2), 'marimba': (4, .65, 10.2),
    'steel_drum': (2, 1.4, 3.11), 'harp': (3, 2.6, 4.01), 'plucked_world_sitar': (9, 2, 6.07),
    'banjo': (6, .6, 4.18), 'dulcimer_kalimba': (3, 1, 6.3), 'celesta_glockenspiel': (5, 3, 2.72),
    'whistle': (2, 1, 0), 'concert_flute': (3, 1.5, 0), 'pan_flute_shakuhachi': (5, .6, 0),
    'organ': (4, 1, 0), 'accordion': (6, .45, 3.04), 'mellotron_tape_keys': (3, .8, 2.01),
    'bass_guitar': (3, 1, 0), 'upright_double_bass': (2, .62, 3.01),
    'synth_bass': (2, .45, 0), 'analog_poly_synth': (4, 2, 2.03),
    'wavetable_hybrid_lead': (7, 1, 5.12), 'pedal_steel_lap_steel': (5, 2, 3.02)
}


def render(voice, slot, take):
    key, midi = voice['id'], voice['anchorMidi']
    if key == VOICE:
        return strike(slot, midi, take)
    art = slot['articulation']
    seed = ':'.join((key, voice['selector'], art, slot['id']))
    rng = np.random.default_rng(int.from_bytes(seed.encode(), 'little'))
    attack, decay, slope, air, rate = PROFILES[voice['inspector']]
    focus, length, bell = COLOUR.get(key, (3, 1, 0))
    force = {48: .32, 95: .64, 127: 1.}[slot['velocity'][1]]
    edge = {'anchor': .48, 'Breathy': .25, 'Growl': .82, 'Felt': .3,
            'Slap': 1.3, 'Ooh': .1}.get(art, .15 + .42*slot['step'])
    attack *= .001*rng.uniform(.72, 1.3)/(force+.45*edge+.32)
    decay *= length*rng.uniform(.82, 1.2)
    slope *= rng.uniform(.88, 1.15)/(force*.4+.45*edge+.55)
    t = np.arange(RATE*(4 if slot['loop'] else 2))/RATE
    phase = 2*np.pi*440*2**((midi-69+rng.uniform(-.014,.014))/12)*t
    mod = np.sin(2*np.pi*rate*rng.uniform(.8, 1.2)*t)
    burst = np.exp(-t/.09)
    shape = 1 + (.26 if art in ('Growl','Tape','Hall','Choir') else .08)*mod
    if voice['category'] == 'funny':
        # Persona gestures: vowel wobble, yelp, mew, double quack, glissando,
        # reed buzz, honk, spring twang, zap and radio gate, settling to pitch.
        focus, sweep, pulse, depth = {
            'voice_singing_instrument': (3, .3, 5, .35), 'dog_bark': (4, 2, 9, .85),
            'cat_meow': (5, -3, 3, .45), 'duck_quack': (7, 1, 6, .95),
            'slide_whistle': (2, -6, 2, .12), 'kazoo': (9, .1, 31, .42),
            'rubber_clown_horn': (3, -1, 4, .87), 'boing_jaw_harp': (6, 3, 13, .72),
            'laser_scifi_chirp': (8, 8, 17, .3), 'vinyl_pop_radio_beep': (2, 0, 12, 1)
        }[key]
        wobble = np.cos(2*np.pi*pulse*t)
        shape = 1-depth*.48*(1-wobble)
        if key == 'vinyl_pop_radio_beep':
            air, shape = .6, np.where(wobble > -.3, 1., .08)
        if key == 'boing_jaw_harp':
            sweep *= wobble
        phase -= sweep*(.5+edge)*burst
    body = np.sin(phase)
    for n in range(2, 16):
        weight = n**(-slope)*rng.uniform(.45, 1.) + (.18+.22*edge if n == focus else 0)
        if key == 'clarinet' and n % 2 == 0:
            weight *= .08
        if key in ('whistle', 'slide_whistle'):
            weight *= .15
        body += weight*np.sin(n*phase+rng.uniform(-1, 1))*np.exp(-t*n*.16/decay)
    if bell:
        body += .38*force*np.sin(bell*phase)*burst
    if art in ('Crunch','Lead','Wild','Hybrid') or key == 'kazoo':
        body = np.tanh(body*(1+edge*1.6))
    body *= shape*(-np.expm1(-t/attack))*np.exp(-t/decay)
    body += air*force*rng.standard_normal(len(t))*np.exp(-t/(.08 if art == 'Breathy' else .009))
    body /= np.max(abs(body))
    if slot['loop']:
        # Crossfade into a quiet periodic sustain before the extractor's 22% window.
        fade = np.clip((t-.55)/.28, 0, 1)
        body = body*(1-fade) + fade*.135*np.sin(phase)
    return body*force*.8*np.minimum(1, (t[-1]-t)/.07)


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
    for voice in voices:
        print(voice['id'])
        measure(bank/voice['id'] if args.all else bank, voice)


if __name__ == '__main__':
    main()
