"""Run with the CMake-built SamplerTests executable; media is temporary."""
import collections
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]


def run(executable):
    data = json.loads((ROOT/'src/data/voices50_sample_manifest.json').read_text(encoding='utf8'))
    voices = data['voices']
    assert data['version'] == 1 and data['sampleRate'] == 48000
    assert len({v['id'] for v in voices}) == len(voices) == 50
    assert collections.Counter(v['category'] for v in voices) == {'serious':40,'funny':10}
    assert {v['inspector'] for v in voices} == set(('AMP VOICING|BODY & STRING|TECHNIQUE|ACTION & TINE|'
        'DRAWBAR & TAPE|BOW & ROOM|EMBOUCHURE|BREATH & EDGE|TRANSIENT BED|ENGINE STAGE|FORMANT STAGE|NOVELTY ENGINE').split('|'))
    for v in voices:
        slots = v['slots']
        assert 0 < v['gainCap'] <= (.72 if v['category']=='funny' else 1)
        assert v['selector'] and 0 <= v['anchorMidi'] <= 127
        assert len(slots) == len({s['id'] for s in slots}) == 10
        assert slots[0]['id']=='anchor' and slots[0]['step']==-1
        for step in range(3):
            layers = [s for s in slots if s['step']==step]
            assert [s['velocity'] for s in layers] == [[1,48],[49,95],[96,127]]
            assert layers[1]['loop'] and all(s['articulation'] for s in layers)
    print('PASS manifest: 40 Serious + 10 Funny; 500 slots; 12 inspectors', flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        src, dest = Path(tmp)/'captures', Path(tmp)/'bank'
        for name in ['whistle/anchor/a','electric_guitar/soft_0/a','electric_guitar/sustain_0/a',
                     'electric_guitar/sustain_0/b','electric_guitar/sustain_0/high','electric_guitar/accent_0/a',
                     'electric_guitar/sustain_1/a','dog_bark/sustain_0/a','dog_bark/accent_0/a']:
            path = src/(name+'.wav')
            path.parent.mkdir(exist_ok=True,parents=True)
            hz = 587.33 if name.endswith('high') else 440
            wave = np.sin(2*np.pi*hz*np.arange(17640)/44100)
            sf.write(path,np.pad(.4*wave,(4410,4410)),44100)
        # Exercise actual video demux as well as mono and stereo audio paths.
        video = src/'electric_guitar/soft_0/a.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=size=32x32:duration=0.6',
                        '-i',str(video.with_suffix('.wav')),'-c:v','mpeg4','-c:a','aac',str(video)],check=True)
        video.with_suffix('.wav').unlink()
        cmd = [sys.executable,str(ROOT/'tools/extract_samples.py'),str(src),str(dest)]
        dry = json.loads(subprocess.check_output(cmd+['--dry-run']))
        assert not dest.exists()
        mono = json.loads(subprocess.check_output(cmd+['--channels','1','--dry-run']))
        assert len(mono['zones'])==len(dry['zones']) and not dest.exists()
        subprocess.run(cmd,check=True)
        assert dry == json.loads((dest/'sample_map.json').read_text()) and len(dry['zones'])==9
        for z in dry['zones']:
            a, rate = sf.read(dest/z['file'],always_2d=True)
            # AAC may include one extra frame of codec pre-echo around the tone.
            tolerance = 1120 if z["slot"] == "soft_0" else 300
            assert rate==48000 and a.shape[1]==2 and abs(len(a)-19200) < tolerance
            assert np.max(abs(a)) <= 10**(-1/20)
            assert abs(z['f0']-(587.33 if z['root']>72 else 440)) < 1
            if not z['slot'].startswith('accent'):
                assert 0 < z['loopStart'] < z['loopEnd'] < len(a)
                for i in (z['loopStart'],z['loopEnd']):
                    assert a[i-1,0] <= 0 <= a[i,0]
        print('PASS MP4 + WAV, mono/stereo dry-run, trim, 48 kHz, f0, crossing pairs and -1 dBFS ceiling',flush=True)
        subprocess.run([executable],check=True,env=dict(os.environ,DUPLIPHONY_SAMPLE_MAP=str(dest/'sample_map.json')))


if __name__ == '__main__':
    run(sys.argv[1])
