"""JUCE integration: production captures locally, self-contained PCM probes in CI."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import wave

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT/'src/data/voices50_sample_manifest.json'
PIANO = 'piano_electric_piano'
SELECTORS = {'BREATH & EDGE': 'SOURCE', 'AMP VOICING': 'VOICING', 'BODY & STRING': 'STRING / BODY',
             'TECHNIQUE': 'ATTACK', 'ENGINE STAGE': 'TOPOLOGY', 'ACTION & TINE': 'MODEL',
             'DRAWBAR & TAPE': 'ENGINE', 'TRANSIENT BED': 'MALLET / PICK', 'BOW & ROOM': 'ENSEMBLE',
             'EMBOUCHURE': 'VOICING', 'FORMANT STAGE': 'VOWEL / LAYER', 'NOVELTY ENGINE': 'PERSONA / CLIP'}


def probe_bank(folder, voice):
    """Independent playback fixtures, not a replacement for the production extractor."""
    folder.mkdir(parents=True)
    zones = []
    for i, slot in enumerate(voice['slots']):
        seed = hashlib.sha256((voice['id']+slot['id']).encode()).digest()
        hz = 440*2**((voice['anchorMidi']-69)/12)
        frames = round(48000*round(hz)/hz)
        gain = {48: .35, 95: .62, 127: .89}[slot['velocity'][1]]
        colour = .08+.18*int.from_bytes(seed[:4], "little")/2**32
        harmonic = 2 + seed[1] % 7
        # Keep a periodic low-level sustain, like the production strike. A loud
        # asymmetric waveform can acquire DC in nonlinear stages after filtering.
        loop = round(frames*round(hz/2)/round(hz))
        samples = []
        for j in range(frames):
            phase = math.tau*round(hz)*j/frames
            tone = math.sin(phase)+colour*math.sin(phase*harmonic+seed[4]*.01)
            envelope = .095 + .905*max(0, 1-j/18000)**2
            samples.append(round(32767*gain*envelope*tone/(1+colour)))
        name = f'zone_{i:04d}.wav'
        with wave.open(str(folder/name), 'wb') as wav:
            wav.setparams((1, 2, 48000, frames, 'NONE', 'not compressed'))
            wav.writeframes(struct.pack(f'<{frames}h', *samples))
        zones.append(dict(file=name, voice=voice['id'], slot=slot['id'], root=voice['anchorMidi'],
                          f0=hz, loopStart=loop if slot['loop'] else 0, loopEnd=frames if slot['loop'] else 0))
    (folder/'sample_map.json').write_text(json.dumps(dict(version=1, sampleRate=48000, zones=zones)))


def native(executable, index, *args):
    subprocess.run([executable, *args], check=True, env=dict(os.environ, DUPLIPHONY_SAMPLE_MAP=str(index)))


def bank_test(executable, voices, bank, tmp):
    combined, seen = [], set()
    for voice in voices:
        folder = bank/voice['id']
        zones = json.loads((folder/'sample_map.json').read_text())['zones']
        assert SELECTORS[voice['inspector']] == voice['selector']
        names = [s['articulation'] for s in voice['slots'][1::3]]
        assert len(set(names)) == 3 and len(zones) == 10
        for slot, zone in zip(voice['slots'], zones):
            assert zone['voice'] == voice['id'] and zone['slot'] == slot['id']
            assert slot['step'] == (-1 if slot['id'] == 'anchor' else names.index(slot['articulation']))
            path = folder/zone['file']
            with wave.open(str(path)) as wav:
                assert wav.getframerate() == 48000 and wav.getnchannels() == 1
                seen.add(hashlib.sha256(wav.readframes(wav.getnframes())).digest())
            name = f'combined_{len(combined)}.wav'
            os.link(path, tmp/name)
            combined.append(dict(zone, file=name))
    assert len(seen) == len(combined) == 500
    index = tmp/'sample_map.json'
    index.write_text(json.dumps(dict(version=1, sampleRate=48000, zones=combined)))
    print('PASS 500 distinct PCM streams, 50 maps and inspector/selector step mappings', flush=True)
    native(executable, index, '--bank', bank, MANIFEST)
    native(executable, index, '--piano')  # DC step and mono/poly limiter with all zones resident


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('executable')
    parser.add_argument('--stdlib', action='store_true')
    parser.add_argument('--bank', type=Path)
    args = parser.parse_args()
    voices = json.loads(MANIFEST.read_text(encoding='utf8'))['voices']
    voice = next(v for v in voices if v['id'] == PIANO)
    assert (voice['inspector'], voice['selector']) == ('ACTION & TINE', 'MODEL')
    assert [(s['step'], s['articulation']) for s in voice['slots']] == [(-1, 'anchor')] + [
        (step, name) for step, name in enumerate(('Grand', 'Tine', 'Clav')) for _ in range(3)]
    with tempfile.TemporaryDirectory(dir=args.bank.parent if args.bank else None) as work:
        tmp = Path(work).resolve()
        bank = args.bank.resolve() if args.bank else tmp/'bank'
        if args.stdlib:
            print('Offline stdlib wave playback probes (no scientific modules or FFmpeg)', flush=True)
            for v in voices:
                probe_bank(bank/v['id'], v)
        if args.bank or args.stdlib:
            bank_test(args.executable, voices, bank, tmp)
        else:
            subprocess.run([sys.executable, str(ROOT/'tools/populate_reference_voice.py'),
                            str(tmp/'captures'), str(bank)], check=True)
            print('PASS ACTION & TINE / MODEL: 0 Grand, 1 Tine, 2 Clav', flush=True)
            native(args.executable, bank/'sample_map.json', '--piano')


if __name__ == '__main__':
    run()
