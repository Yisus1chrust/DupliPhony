"""Offline sample preparation. No network access or source media distribution."""
import argparse
import json
import math
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import correlate, find_peaks

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'src/data/voices50_sample_manifest.json'
RATE = 48000


def fundamental(x):
    # Normalized autocorrelation on a strong window after the onset.
    length = min(len(x), 12000)
    start = max(range(0, len(x)-length+1, 2400), key=lambda i: np.mean(x[i:i+length]**2))
    y = x[start:start+length].astype(float)
    y -= y.mean()
    energy = np.r_[0, np.cumsum(y*y)]
    lag = np.arange(min(length//2, 1602))
    ac = correlate(y, y, method='fft')[length-1:][:len(lag)]
    ac /= np.maximum(1e-16, np.sqrt(energy[length-lag]*(energy[-1]-energy[lag])))
    peaks = find_peaks(ac, height=.60)[0]
    peaks = peaks[peaks >= 12]
    if not len(peaks):
        return None
    k = peaks[ac[peaks] >= .95*ac[peaks].max()][0]
    a, b, c = ac[k-1:k+2]
    return RATE/(k + .5*(a-c)/(a-2*b+c)) if a+c != 2*b else RATE/k


def loop_points(audio, hz):
    """Positive crossings on the dominant channel; end is exclusive."""
    if not hz:
        return 0, 0
    x = audio[:, np.argmax(np.sum(audio**2, axis=0))]
    crossings = np.flatnonzero((x[:-1] <= 0) & (x[1:] > 0))+1
    starts = crossings[(crossings >= len(x)*.22) & (crossings < len(x)*.48)]
    ends = crossings[(crossings >= len(x)*.65) & (crossings < len(x)*.92)]
    if not len(starts) or not len(ends):
        return 0, 0
    i = int(starts[0])
    ends = ends[ends-i >= 3*RATE/hz]
    if not len(ends):
        return 0, 0
    period = RATE/hz
    def error(j):
        cycles = (j-i)/period
        return np.mean((audio[i-32:i+32]-audio[j-32:j+32])**2) + .01*(cycles-round(cycles))**2
    return i, int(min(ends[::max(1, len(ends)//512)], key=error))


def decode(path, channels):
    # Restrict protocols; MOV/MP4 may need to seek to the end for the index.
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-protocol_whitelist', 'file',
            '-i', str(path), '-map', '0:a:0', '-t', '10', '-ar', str(RATE), '-ac', str(channels),
            '-f', 'f32le', 'pipe:1'], timeout=60)
    audio = np.frombuffer(raw, '<f4').reshape(-1, channels).astype(float)
    peak = np.max(abs(audio), initial=0)
    if not np.isfinite(peak) or peak < 1e-7:
        raise ValueError(f'{path}: silent or invalid capture')
    active = np.flatnonzero(abs(audio).max(axis=1) > peak*.001)
    audio = audio[max(0, active[0]-48):active[-1]+49]
    if len(audio) < 1024:
        raise ValueError(f'{path}: fewer than 1024 frames after trimming')
    audio -= audio.mean(axis=0)
    if abs(audio).max() < 1e-7:
        raise ValueError(f'{path}: DC only')
    return audio


def main():
    parser = argparse.ArgumentParser(description='Use only local rights-cleared inputs. No downloads. '
        'Layout: INPUT/<voice-id>/<slot-id>/<take>.<wav|flac|mp3|aiff|mov|mp4|mkv>. '
        'One isolated note per take; first 10 seconds. OUTPUT must be outside this repository.')
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--channels', type=int, choices=[1, 2], default=2)
    parser.add_argument('--settled', action='store_true', help='Measure pitch after 500 ms on long synthesized gestures')
    parser.add_argument('--split', action='store_true', help='Write one bank per voice')
    parser.add_argument('--dry-run', action='store_true', help='Analyse and print metadata; write nothing')
    args = parser.parse_args()
    source, dest = args.input.resolve(), args.output.resolve()
    if not source.is_dir() or source.is_relative_to(ROOT) or dest.is_relative_to(ROOT) or dest.is_relative_to(source):
        parser.error('Use separate external input and output directories')
    catalog = json.loads(MANIFEST.read_text(encoding='utf8'))
    banks = {}
    for voice in catalog['voices']:
        for slot in voice['slots']:
            folder = source / voice['id'] / slot['id']
            for path in sorted(folder.glob('*')):
                if not path.is_file() or path.suffix.lower()[1:] not in 'wav flac mp3 aif aiff mov mp4 mkv'.split():
                    continue
                if not path.resolve().is_relative_to(source):
                    parser.error('Media must be inside INPUT')
                output_dir = dest / voice['id'] if args.split else dest
                zones = banks.setdefault(output_dir, [])
                a = decode(path, args.channels)
                channel = a[:, np.argmax(np.sum(a*a, axis=0))]
                if args.settled and len(channel) >= RATE and voice['id'] != 'piano_electric_piano':
                    channel = channel[RATE//2:]
                hz = fundamental(channel)
                start, end = loop_points(a, hz) if slot['loop'] else (0, 0)
                db = {48: -9, 95: -4}.get(slot['velocity'][1], -1)
                a *= min(.89125, 10**(db/20))/abs(a).max()
                name = f'zone_{len(zones):04d}.wav'
                root = 69+12*math.log2(hz/440) if hz else voice['anchorMidi']
                zones.append(dict(file=name, voice=voice['id'], slot=slot['id'], step=slot['step'],
                    velocity=slot['velocity'], root=root, f0=hz, loopStart=start, loopEnd=end,
                    novelty=voice['category']=='funny', gainCap=voice['gainCap'], frames=len(a)))
                if not args.dry_run:
                    output_dir.mkdir(parents=True, exist_ok=True)
                    with (output_dir/name).open('xb') as output:
                        sf.write(output, a, RATE, format='WAV', subtype='PCM_24')
    if not banks:
        parser.error('No matching captures; check voice and slot IDs')
    for folder, zones in banks.items():
        emit(folder, zones, args.dry_run)


def emit(dest, zones, dry_run):
    text = json.dumps(dict(version=1, sampleRate=RATE, zones=zones), indent=2, allow_nan=False)
    if dry_run:
        print(text)
    else:
        with (dest/'sample_map.json').open('x') as out:
            print(text, file=out)
        print(f'Wrote {len(zones)} zones to {dest}')


if __name__ == '__main__':
    main()
