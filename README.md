### Optional local multisamples

Only use recordings you own or have permission to sample and redistribute as applicable. No recordings ship here. Keep both trees outside the checkout. Use Python 3.10+, NumPy, SciPy, SoundFile and FFmpeg.

```text
captures/<voice-id>/<slot-id>/<take>.<wav|aiff|flac|mp3|mov|mp4|mkv>
captures/electric_guitar/anchor/C4.wav
captures/electric_guitar/soft_0/E4-take2.mov
```

Record one isolated note per take (first 10 seconds used). See `src/data/voices50_sample_manifest.json` for exact IDs, velocity ranges, selector labels and suggested MIDI anchors. Step −1 is universal; steps 0/1/2 follow the first INSTRUMENT FX knob. Multiple notes and takes per slot are supported. Unpitched material uses the suggested anchor; inspect detected roots and loop boundaries before deployment.

```sh
python tools/extract_samples.py ~/captures ~/DupliBank --channels 2 --dry-run
python tools/extract_samples.py ~/captures ~/DupliBank --channels 2
```

Use a fresh destination. Dry-run prints metadata without writes. The bank holds `sample_map.json` and relative 48 kHz PCM WAVs; loop ends are exclusive. Set `DUPLIPHONY_SAMPLE_MAP` to the absolute index path before launching the host, or put the bank in `DupliPhony/Samples` under the JUCE user application-data folder. Reinstantiate after changes. Missing voices use the original generator. MIDI drives the melody when routed to the effect; otherwise the tracker drives it. The existing Poly switch adds scaled harmonics, not independent MIDI chords.

### Synthesized reference bank

These are original deterministic **synthesized captures, not recordings of real instruments**. No media is fetched or committed. The manifest supplies 40 Serious and 10 Funny voices, each with an anchor and three articulations × three velocity layers. The renderer now maps families to physical models: Karplus-Strong plucks, waveguide piano, Hammond drawbars, modal bars/bells, bowed-string resonances, clarinet/flute/brass wind models, LF-formant choir, FM synth operators, and novelty/untuned drum-style gestures. Outputs are 48 kHz mono PCM24 for extractor compatibility.

```sh
python3 tools/populate_reference_voice.py --all ~/dupliphony_captures_v2 ~/dupliphony_bank_v2
```

Defaults remain `~/dupliphony_captures/<voice>/<slot>/<note>.wav` and `~/dupliphony_bank/<voice>/sample_map.json` with sibling WAVs. Both roots must be fresh and outside the checkout. For another run append two unused paths, e.g. `--all ~/takes2 ~/banks2`. The renderer invokes the extractor with `--split --channels 1 --settled` (ignore the first 500 ms for pitch analysis of long gestures except the original piano). It prints strict loop/pitch diagnostics and continues unless `--strict-measure` is supplied. Select a bank before launching the host:

```sh
export DUPLIPHONY_SAMPLE_MAP="$HOME/dupliphony_bank/piano_electric_piano/sample_map.json"
```

For the original flat single-voice layout use `python3 tools/populate_reference_voice.py ~/solo_takes ~/solo_bank` (defaults to Piano & Electric Piano, ACTION & TINE → MODEL: Grand/Tine/Clav). Add `--voice dog_bark` or another manifest ID to switch instruments. The index is `~/solo_bank/sample_map.json`.

Rights-cleared recordings are a drop-in replacement: substitute isolated takes in the corresponding slot folders and run `python3 tools/extract_samples.py ~/dupliphony_captures ~/replacement_bank --split --channels 1`. Omit `--split` for a single combined index and sibling WAVs. Never run the generator over recordings.

With the production UI bundle prepared, test on Linux:

```sh
cmake -S . -B build -DDUPLIPHONY_TESTS=ON
cmake --build build --target SamplerTests
ctest --test-dir build -V -R sampler.piano
python3 tests/test_reference_voice.py build/SamplerTests --bank ~/dupliphony_bank
```

The last command checks the real 500-zone bank, loading each map and temporarily hard-linking its WAVs beside a combined test index for processor checks. Use a writable bank parent on the same filesystem. Local `sampler.piano` also regenerates a production piano. Linux Actions instead runs `sampler.piano` with `--stdlib`: Python `wave` creates independent PCM playback probes for all 50 voices and invokes the same native bank and piano checks. This tests JUCE playback without scientific packages, FFmpeg, a skip or a download; it does not test production extraction on the runner.

### Bundled recorded bank (`bank/`)

`bank/<voice id>/sample_map.json` + `zone_0000..0009.wav` (50 voices x 10 zones). Schema per family:
`{"family", "zones": [{"file", "rootNote", "loNote", "hiNote", "loVel", "hiVel"}]}`. WAVs may be any rate
(currently 44.1 kHz PCM_16); `SamplerEngine::loadFamilyBank()` stores each zone's native rate and resamples to
the host rate. A MIDI note plays the zone with `loNote <= note <= hiNote` (velocity layer by `loVel..hiVel`),
pitched from `rootNote` to the tracked/MIDI target.

The build copies `bank/` into every bundle (`DUPLIPHONY_BUNDLE_BANK`, default ON):
`DupliPhony.vst3/Contents/Resources/bank`, `DupliPhony.component/Contents/Resources/bank`,
`DupliPhony.app/Contents/Resources/bank`, and `bank/` next to the Windows/Linux Standalone executable.
At runtime `SamplerEngine::loadInstalled()` searches, in order: `DUPLIPHONY_SAMPLE_MAP` (legacy index file or
a bank directory), `<module dir>/../Resources/bank`, `<module dir>/bank`, then
`<user app data>/DupliPhony/Samples` (legacy 48 kHz index), `<user app data>/DupliPhony/bank` and
`<common app data>/DupliPhony/bank`. Verify with `SamplerTests --family bank [path/to/plugin/module]`.
Recordings come from the University of Iowa Electronic Music Studios MIS (free to use without restriction);
see `bank/SOURCES_REPORT.json`.
