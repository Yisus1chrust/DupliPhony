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

### Reference voice: Piano & Electric Piano

`piano_electric_piano` is an original synthesized reference set, **not a recording of a real instrument**. The seeded renderer creates ten 48 kHz mono C4 strikes: a shared anchor and soft, sustain and accent layers for ACTION & TINE → MODEL (Grand, Tine, Clav). Accents are one-shots. No media is fetched or bundled.

From the checkout, with the tools above installed, choose two new directories outside it:

```sh
python3 tools/populate_reference_voice.py ~/dupliphony_captures ~/dupliphony_bank
export DUPLIPHONY_SAMPLE_MAP="$HOME/dupliphony_bank/sample_map.json"
```

The command runs the actual extractor. Margin is dB below −1 dBFS. Wrap delta is the absolute last-to-first sample step; seam RMS compares 64 frames around both crossings in linear full-scale units. To repeat, choose fresh paths. Rights-cleared recordings are a drop-in replacement: substitute isolated takes in the corresponding slot folders, run `python3 tools/extract_samples.py ~/dupliphony_captures ~/replacement_bank` and point the host at the new index. Do not run the generator over your recordings.

With the production UI bundle already prepared, run the native tests on Linux:

```sh
cmake -S . -B build -DDUPLIPHONY_TESTS=ON
cmake --build build --target SamplerTests
ctest --test-dir build -V -R sampler.piano
```

This uses temporary directories, checks G3 and G4 against C4, and measures processor peaks and DC rejection. Linux GitHub Actions invokes this CTest through the VST3 build; missing scientific Python packages or FFmpeg cause an explicit skip rather than a download. A successful build alone is not a test result.
