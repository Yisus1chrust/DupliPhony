"""Render original C4 strikes and prepare an external DupliPhony bank. No network."""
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
        if (z['voice'] != VOICE or rate != RATE or x.ndim != 1 or not z['f0']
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
    parser.add_argument('captures', type=Path, help='fresh external capture root')
    parser.add_argument('bank', type=Path, help='fresh external output bank')
    args = parser.parse_args()
    source, bank = args.captures.resolve(), args.bank.resolve()
    if any(p.is_relative_to(ROOT) or p.exists() for p in (source, bank)) or any(
            a.is_relative_to(b) for a, b in ((source, bank), (bank, source))):
        parser.error('use two new, separate directories outside the repository')
    catalog = json.loads((ROOT/'src/data/voices50_sample_manifest.json').read_text(encoding='utf8'))
    voice = next(v for v in catalog['voices'] if v['id'] == VOICE)
    for i, slot in enumerate(voice['slots']):
        folder = source/VOICE/slot['id']
        folder.mkdir(parents=True)
        sf.write(folder/'C4.wav', strike(slot, voice['anchorMidi'], i), RATE, subtype='PCM_24')
    subprocess.run([sys.executable, str(ROOT/'tools/extract_samples.py'), str(source), str(bank),
                    '--channels', '1'], check=True)
    measure(bank, voice)


if __name__ == '__main__':
    main()
