#!/usr/bin/env python3
import json
import math
import os
import re
import shutil
import urllib.parse
import zipfile
from fractions import Fraction
from pathlib import Path

import numpy as np
import requests
import soundfile as sf
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'src/data/voices50_sample_manifest.json'
CATALOG = Path('/home/ubuntu/mis_catalog.json')
CACHE = Path('/home/ubuntu/dupliphony_real_cache')
BANK = ROOT / 'bank'
TARGET_SR = 44100
TARGET_PEAK = 10 ** (-3/20)
NOTE = {'C':0,'C#':1,'Db':1,'D':2,'D#':3,'Eb':3,'E':4,'F':5,'F#':6,'Gb':6,'G':7,'G#':8,'Ab':8,'A':9,'A#':10,'Bb':10,'B':11}

SESSION = requests.Session()
SESSION.headers['User-Agent'] = 'DupliPhony-real-bank/1.0'


def midi_from_name(name: str):
    m = re.search(r'([A-G](?:#|b)?)(-?\d)', name)
    if not m:
        return None
    return (int(m.group(2)) + 1) * 12 + NOTE[m.group(1)]


def quoted(url: str) -> str:
    p = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit((p.scheme, p.netloc, urllib.parse.quote(p.path), p.query, p.fragment))


def download(url: str, dest: Path):
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    with SESSION.get(quoted(url), timeout=120, stream=True) as r:
        r.raise_for_status()
        with dest.open('wb') as f:
            for chunk in r.iter_content(1024 * 256):
                if chunk:
                    f.write(chunk)
    return dest


def pool_from_zip(url: str, key: str):
    zpath = download(url, CACHE / 'zips' / f'{key}.zip')
    out = CACHE / 'extracted' / key
    if not out.exists():
        out.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(out)
    files = [p for p in out.rglob('*')
             if p.suffix.lower() in ('.wav', '.aif', '.aiff')
             and '/__MACOSX/' not in str(p)
             and not p.name.startswith('._')]
    return sorted(files)


def pool_from_links(links, key):
    out = CACHE / 'links' / key
    out.mkdir(parents=True, exist_ok=True)
    files = []
    for url in links:
        name = Path(urllib.parse.urlsplit(url).path).name
        path = out / name
        try:
            files.append(download(url, path))
        except Exception:
            continue
    return sorted(files)


def pick_urls(catalog, page, contains=None, prefer='zip'):
    block = catalog[page]
    links = block['zip'] if prefer == 'zip' and block['zip'] else block['audio']
    if contains:
        filtered = [u for u in links if contains.lower() in u.lower()]
        if filtered:
            links = filtered
    return links


def crawl_page_audio(page_rel):
    url = urllib.parse.urljoin('https://theremin.music.uiowa.edu/', page_rel)
    html = SESSION.get(url, timeout=60).text
    hrefs = re.findall(r'href="([^"]+)"', html, re.I)
    links = [urllib.parse.urljoin(url, h) for h in hrefs if h.lower().endswith(('.aiff', '.aif', '.wav'))]
    return sorted(set(links))


def process_file(path: Path, out: Path, semitones=0):
    x, sr = sf.read(path, always_2d=True)
    if x.dtype.kind == 'i':
        x = x.astype(np.float32) / np.iinfo(x.dtype).max
    if semitones:
        factor = 2 ** (semitones / 12)
        frac = Fraction(1 / factor).limit_denominator(1000)
        x = resample_poly(x, frac.numerator, frac.denominator, axis=0)
    if sr != TARGET_SR:
        frac = Fraction(TARGET_SR / sr).limit_denominator(1000)
        x = resample_poly(x, frac.numerator, frac.denominator, axis=0)
        sr = TARGET_SR
    mono = np.max(np.abs(x), axis=1)
    peak = float(np.max(mono) + 1e-12)
    thr = peak * (10 ** (-60/20))
    nz = np.flatnonzero(mono > thr)
    if nz.size:
        start = max(0, int(nz[0]) - int(0.005 * sr))
        x = x[start:]
    if len(x) < 2 * sr:
        x = np.pad(x, ((0, 2 * sr - len(x)), (0, 0)))
    if len(x) > 4 * sr:
        x = x[:4 * sr]
    peak = float(np.max(np.abs(x)) + 1e-12)
    x *= (TARGET_PEAK / peak)
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(out, x, TARGET_SR, subtype='PCM_16')


def pick_ten(files):
    entries = []
    for p in files:
        m = midi_from_name(p.name)
        entries.append((p, m))
    with_midi = [e for e in entries if e[1] is not None]
    base = sorted(with_midi, key=lambda e: e[1]) if len(with_midi) >= 10 else entries
    if not base:
        raise RuntimeError('no source files')
    idxs = np.linspace(0, len(base)-1, 10).round().astype(int)
    picked = [base[i] for i in idxs]
    mids = [m for _, m in picked if m is not None]
    if len(mids) >= 2:
        lo, hi = min(mids), max(mids)
    else:
        lo, hi = 36, 84
    roots = [int(round(lo + i*(hi-lo)/9)) for i in range(10)]
    return picked, roots


def sine_corr(wav: Path):
    x, sr = sf.read(wav)
    if x.ndim > 1:
        x = x.mean(axis=1)
    x = x[:min(len(x), sr*2)]
    x -= x.mean()
    if np.max(np.abs(x)) < 1e-9:
        return 1.0
    # crude F0 from autocorrelation peak in 80..1200 Hz
    ac = np.correlate(x, x, mode='full')[len(x)-1:]
    lo, hi = int(sr/1200), int(sr/80)
    k = lo + np.argmax(ac[lo:hi])
    f0 = sr / max(k,1)
    t = np.arange(len(x)) / sr
    s = np.sin(2*np.pi*f0*t)
    return float(abs(np.dot(x, s) / (np.linalg.norm(x) * np.linalg.norm(s) + 1e-12)))


def main():
    manifest = json.loads(MANIFEST.read_text())['voices']
    catalog = json.loads(CATALOG.read_text())

    sources = {
        'flute_nonvib': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISFlute2012.html', 'nonvib')[0], 'flute_nonvib'),
        'guitar': pool_from_zip(pick_urls(catalog, 'MISguitar.html', 'mono.1644.1.zip')[0], 'guitar'),
        'double_bass_pizz': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISDoubleBass2012.html', 'pizz.ff.sulG.stereo.zip')[0], 'double_bass_pizz'),
        'piano': pool_from_links(crawl_page_audio('MISpiano.html'), 'piano_all'),
        'violin': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISViolin2012.html', 'arco.ff.sulG.stereo.zip')[0], 'violin'),
        'viola': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISViola2012.html', 'arco.ff.sulG.stereo.zip')[0], 'viola'),
        'cello': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISCello2012.html', 'arco.ff.sulD.stereo.zip')[0], 'cello'),
        'trumpet': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISBbTrumpet2012.html', 'vib.ff.stereo.zip')[0], 'trumpet'),
        'trombone': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISTenorTrombone2012.html')[0], 'trombone'),
        'horn': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISHorn2012.html')[0], 'horn'),
        'tuba': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISTuba2012.html')[0], 'tuba'),
        'alto_sax': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISEbAltoSaxophone2012.html', 'vib.ff.stereo.zip')[0], 'alto_sax'),
        'clarinet': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISBbClarinet2012.html')[0], 'clarinet'),
        'oboe': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISOboe2012.html')[0], 'oboe'),
        'bassoon': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISBassoon2012.html')[0], 'bassoon'),
        'marimba': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISMarimba2012.html', 'yarn.ff.stereo.zip')[0], 'marimba'),
        'vibraphone': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISVibraphone2012.html', 'sustain.ff.stereo.zip')[0], 'vibraphone'),
        'bells': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISBells2012.html', 'brass.ff.stereo.zip')[0], 'bells'),
        'xylophone': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISxylophone2012.html', 'rosewood')[0], 'xylophone'),
        'found': pool_from_zip(pick_urls(catalog, 'MISfoundobjects2.html', '44.1kHz.zip')[0], 'found'),
        'hand': pool_from_zip(pick_urls(catalog, 'MIShandpercussion.html', 'triangle.zip')[0], 'triangle'),
        'gong': pool_from_zip(pick_urls(catalog, 'MIS-Pitches-2012/MISGongsTamTams2012.html', 'thaigong')[0], 'gong'),
    }

    voice_to_source = {
        'whistle':'flute_nonvib','concert_flute':'flute_nonvib','pan_flute_shakuhachi':'flute_nonvib','slide_whistle':'flute_nonvib',
        'electric_guitar':'guitar','acoustic_classical_guitar':'guitar','pedal_steel_lap_steel':'guitar','banjo':'guitar','plucked_world_sitar':'guitar',
        'bass_guitar':'double_bass_pizz','upright_double_bass':'double_bass_pizz','synth_bass':'tuba',
        'piano_electric_piano':'piano','clavinet':'piano','organ':'clarinet','accordion':'clarinet','mellotron_tape_keys':'cello',
        'harpsichord':'xylophone','harp':'xylophone','dulcimer_kalimba':'marimba',
        'violin':'violin','viola':'viola','cello':'cello','string_section':'violin',
        'trumpet':'trumpet','trombone':'trombone','french_horn':'horn','tuba':'tuba','saxophone':'alto_sax','brass_section':'trumpet',
        'clarinet':'clarinet','oboe':'oboe','bassoon':'bassoon','harmonica':'oboe',
        'vibraphone':'vibraphone','marimba':'marimba','steel_drum':'bells','celesta_glockenspiel':'bells',
        'analog_poly_synth':'found','wavetable_hybrid_lead':'found','choir_vocal_pad':'found',
        'voice_singing_instrument':'found','dog_bark':'found','cat_meow':'found','duck_quack':'found','kazoo':'hand',
        'rubber_clown_horn':'hand','boing_jaw_harp':'gong','laser_scifi_chirp':'found','vinyl_pop_radio_beep':'found'
    }

    if BANK.exists():
        shutil.rmtree(BANK)
    BANK.mkdir(parents=True)

    report = []
    for voice in manifest:
        vid = voice['id']
        src_key = voice_to_source.get(vid, 'found')
        files = sources[src_key]
        picked, roots = pick_ten(files)
        out_dir = BANK / vid
        out_dir.mkdir(parents=True, exist_ok=True)
        zones = []
        for i, ((path, midi), root) in enumerate(zip(picked, roots)):
            src_midi = midi if midi is not None else root
            shift = int(round(root - src_midi))
            out = out_dir / f'zone_{i:04d}.wav'
            process_file(path, out, shift)
            lo = int(round(roots[0] + (root - roots[0]) - (roots[1]-roots[0])/2)) if i else max(0, root - 6)
            hi = int(round(root + (roots[min(i+1,9)]-root)/2)) if i < 9 else min(127, root + 6)
            if i:
                lo = zones[-1]['hiNote'] + 1
            zones.append({
                'file': out.name,
                'rootNote': int(root),
                'loNote': int(max(0, lo)),
                'hiNote': int(min(127, hi)),
                'loVel': 0,
                'hiVel': 127
            })
        zones[-1]['hiNote'] = 127
        (out_dir / 'sample_map.json').write_text(json.dumps({'family': vid, 'source': src_key, 'zones': zones}, indent=2))
        report.append((vid, src_key))

    checks = []
    for vid in ['piano_electric_piano','violin','trumpet','vibraphone','dog_bark','choir_vocal_pad']:
        c = sine_corr(BANK/vid/'zone_0003.wav')
        checks.append((vid, c))
    out = ROOT / 'bank' / 'SOURCES_REPORT.json'
    out.write_text(json.dumps({'voice_sources': report, 'sine_checks': checks}, indent=2))
    print('Built bank for', len(report), 'voices at', BANK)
    print('Sine checks:', checks)


if __name__ == '__main__':
    main()
