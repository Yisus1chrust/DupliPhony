"""Run the actual capture, extraction and JUCE playback chain in a fresh directory."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def run(executable):
    catalog = json.loads((ROOT/'src/data/voices50_sample_manifest.json').read_text(encoding='utf8'))
    voice = next(v for v in catalog['voices'] if v['id'] == 'piano_electric_piano')
    assert (voice['inspector'], voice['selector']) == ('ACTION & TINE', 'MODEL')
    assert [(s['step'], s['articulation']) for s in voice['slots']] == [(-1, 'anchor')] + [
        (step, name) for step, name in enumerate(('Grand', 'Tine', 'Clav')) for _ in range(3)]
    with tempfile.TemporaryDirectory() as tmp:
        captures, bank = Path(tmp)/'captures', Path(tmp)/'bank'
        subprocess.run([sys.executable, str(ROOT/'tools/populate_reference_voice.py'),
                        str(captures), str(bank)], check=True)
        print('PASS ACTION & TINE / MODEL: 0 Grand, 1 Tine, 2 Clav', flush=True)
        subprocess.run([executable, '--piano'], check=True,
                       env=dict(os.environ, DUPLIPHONY_SAMPLE_MAP=str(bank/'sample_map.json')))


if __name__ == '__main__':
    if '--available-only' in sys.argv:
        from importlib.util import find_spec
        if not shutil.which('ffmpeg') or not all(find_spec(m) for m in ('numpy', 'scipy', 'soundfile')):
            print('::warning::Piano integration requires NumPy, SciPy, SoundFile and FFmpeg. No downloads allowed.')
            sys.exit(77)
    run(sys.argv[1])
