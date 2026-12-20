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
