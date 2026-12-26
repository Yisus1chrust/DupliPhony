// Headless checks for the Mellotron-grade SamplerEngine features.
#include "../Source/PluginProcessor.h"
#include <cstdio>
#include <functional>

static int failures = 0, passes = 0;
static void check(bool ok, const char* label, double value = 0, const char* unit = "")
{
    std::printf("[%s] %s: %.3f %s\n", ok ? "PASS" : "FAIL", label, value, unit);
    (ok ? passes : failures)++;
}
static double db(double x) { return 20*std::log10(std::max(x, 1e-12)); }

static void writeWav(const juce::File& f, int channels, int frames, double rate, const std::function<float(int,int)>& gen)
{
    juce::AudioBuffer<float> b(channels, frames);
    for (int c = 0; c < channels; ++c)
        for (int i = 0; i < frames; ++i) b.setSample(c, i, gen(c, i));
    f.deleteFile();
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> os(f.createOutputStream().release());
    std::unique_ptr<juce::AudioFormatWriter> w(wav.createWriterFor(os.get(), rate, (unsigned) channels, 24, {}, 0));
    os.release();
    w->writeFromAudioSampleBuffer(b, 0, frames);
}

int main()
{
    juce::ScopedJuceInitialiser_GUI init;
    const double fs = 44100, pi2 = juce::MathConstants<double>::twoPi;
    const auto root = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("dupliphony_feature_bank");
    root.deleteRecursively();
    // Family "whistle": A3 (220 Hz) with two velocity layers, two round-robin takes on layer 1,
    // a quiet long stereo take for normalisation/looping, and a pure-side stereo take.
    const auto dir = root.getChildFile("whistle");
    dir.createDirectory();
    const double f0 = 220.0;
    auto sine = [&](double amp) { return [=](int, int i) { return float(amp*std::sin(pi2*f0*i/fs)); }; };
    writeWav(dir.getChildFile("soft.wav"), 1, 22050, fs, sine(.5));
    writeWav(dir.getChildFile("hardA.wav"), 1, 22050, fs, sine(.5));
    writeWav(dir.getChildFile("hardB.wav"), 1, 22050, fs, sine(.5));
    writeWav(dir.getChildFile("long.wav"), 2, 88200, fs, [&](int c, int i) {
        const double env = 0.1*(1.0 - 0.3*i/88200.0);   // slowly decaying tape tone, peak 0.1 (-20 dBFS)
        return float(env*std::sin(pi2*f0*i/fs) * (c ? 1 : 1)); });
    writeWav(dir.getChildFile("side.wav"), 2, 22050, fs, [&](int c, int i) {
        return float((c ? -.5 : .5)*std::sin(pi2*f0*i/fs)); });
    const char* map = R"({"family":"whistle","zones":[
      {"file":"soft.wav","rootNote":57,"loNote":57,"hiNote":57,"loVel":0,"hiVel":63,"velocity_layer":0},
      {"file":"hardA.wav","rootNote":57,"loNote":57,"hiNote":57,"loVel":64,"hiVel":127,"velocity_layer":1},
      {"file":"hardB.wav","rootNote":57,"loNote":57,"hiNote":57,"loVel":64,"hiVel":127,"velocity_layer":1},
      {"file":"long.wav","rootNote":45,"loNote":45,"hiNote":45},
      {"file":"side.wav","rootNote":33,"loNote":33,"hiNote":33}]})";
    dir.getChildFile("sample_map.json").replaceWithText(map);
    // A second family so switching families can be checked to reset round-robin.
    const auto dir2 = root.getChildFile("organ");
    dir2.createDirectory();
    writeWav(dir2.getChildFile("p.wav"), 1, 22050, fs, sine(.5));
    dir2.getChildFile("sample_map.json").replaceWithText(R"({"zones":[{"file":"p.wav","rootNote":57}]})");

    SamplerEngine e;
    check(e.loadFamilyBank(root), "loadFamilyBank(synthetic bank) succeeded", 1);
    const int id = e.voice("whistle"), id2 = e.voice("organ");
    check(id >= 0, "whistle family resolved", id);
    e.prepare(fs);

    // a) Velocity layers
    const auto* soft = e.select(id, 57, 40, -1, 0);
    const auto* hard = e.select(id, 57, 100, -1, 0);
    check(soft && soft->velocityLayer == 0, "velocity 40 -> layer", soft ? soft->velocityLayer : -1);
    check(hard && hard->velocityLayer == 1, "velocity 100 -> layer", hard ? hard->velocityLayer : -1);

    // b) Round-robin: consecutive note-ons on the same pitch alternate takes; counter is per family.
    e.start(id, 57, 100, -1, 0); const auto* t1 = e.current();
    e.start(id, 57, 100, -1, 0); const auto* t2 = e.current();
    e.start(id, 57, 100, -1, 0); const auto* t3 = e.current();
    check(t1 && t2 && t1 != t2 && t1 == t3, "round-robin alternates hardA/hardB (distinct takes)", t1 != t2 ? 2 : 1, "takes");
    check(e.roundRobin(57) == 3, "round-robin counter after 3 note-ons", e.roundRobin(57));
    e.start(id2, 57, 100, -1, 0);
    check(e.roundRobin(57) == 1, "family switch resets round-robin counter (then +1)", e.roundRobin(57));
    e.start(id, 57, 100, -1, 0);

    // g) Per-zone gain normalisation (peak -> -3 dBFS, clamped +/-12 dB)
    const auto* lng = e.select(id, 45, 100, -1, 0);
    const auto* loud = e.select(id, 57, 40, -1, 0);
    check(lng && std::abs(db(lng->norm) - 12.0) < .05, "quiet zone (-20 dBFS peak) norm gain clamped", lng ? db(lng->norm) : 0, "dB");
    check(loud && std::abs(db(loud->norm) - 3.01) < .1, "-6 dBFS zone norm gain", loud ? db(loud->norm) : 0, "dB");

    // c) Tape loop + crossfade
    check(lng && lng->loopEnd > lng->loopStart && lng->loopEnd > int(88200*.8) && std::abs(lng->loopStart - 52920) < 300,
          "loop points (start ~60 %, end in last 20 %)", lng ? lng->loopEnd - lng->loopStart : 0, "frames");
    {
        SamplerEngine::Settings s; s.loopEnabled = true; s.loopXfadeMs = 20; s.stereoWidth = 1;
        e.setSettings(s);
        e.start(id, 45, 100, -1, 0);
        std::vector<float> y(44100*6);
        float l, r;
        for (auto& v : y) { e.render(float(f0), 0, l, r); v = l; }
        // second difference: a click shows up as a spike, a 220 Hz sine is ~0.0005 at this level
        double maxD2 = 0, tailRms = 0;
        for (size_t i = 2000; i < y.size(); ++i) maxD2 = std::max(maxD2, double(std::abs(y[i] - 2*y[i-1] + y[i-2])));
        for (size_t i = y.size() - 44100; i < y.size(); ++i) tailRms += y[i]*y[i];
        tailRms = std::sqrt(tailRms/44100);
        check(maxD2 < .01, "loop: max 2nd-difference over 6 s (multiple wraps)", maxD2);
        check(tailRms > .05, "loop: still sounding after 6 s from a 2 s take (rms)", db(tailRms), "dBFS");
        s.loopEnabled = false; e.setSettings(s);
        e.start(id, 45, 100, -1, 0);
        double after = 0;
        for (int i = 0; i < 44100*3; ++i) { e.render(float(f0), 0, l, r); if (i > 44100*2 + 100) after = std::max(after, double(std::abs(l))); }
        check(after < 1e-3, "loop disabled: one-shot ends after the take (peak)", db(after), "dBFS");
    }

    // d) Pitch envelope: +12 st over 200 ms raises the early pitch.
    auto crossings = [&](float semis) {
        SamplerEngine::Settings s; s.pitchEnvSemitones = semis; s.pitchEnvAttackMs = 200; e.setSettings(s);
        e.start(id, 57, 40, -1, 0);
        float l, r, prev = 0; int n = 0;
        for (int i = 0; i < int(fs*.09); ++i) { e.render(float(f0), 0, l, r); if (i > int(fs*.03) && prev < 0 && l >= 0) ++n; prev = l; }
        return n;
    };
    const int base = crossings(0), env = crossings(12);
    check(env > base*1.3, "pitch env +12 st: rising zero-crossings 30-90 ms vs 0 st", double(env)/std::max(1, base), "x");

    // e) Articulation EQ chain
    auto tone = [&](double hz, SamplerEngine::Settings s) {
        e.setSettings(s); e.prepare(fs); e.setSettings(s);
        double peak = 0;
        for (int i = 0; i < int(fs); ++i) {
            float l = float(std::sin(pi2*hz*i/fs)), r = l;
            e.applyChain(l, r);
            if (i > int(fs/2)) peak = std::max(peak, double(std::abs(l)));
        }
        return db(peak);
    };
    SamplerEngine::Settings flat, hp, lp, pk;
    hp.hpfHz = 1000; lp.lpfHz = 1000; pk.peakDb = 12; pk.peakHz = 1000;
    const double hpAtt = tone(20, hp) - tone(20, flat);
    const double lpAtt = tone(10000, lp) - tone(10000, flat);
    const double pkGain = tone(1000, pk) - tone(1000, flat);
    check(hpAtt <= -20, "HPF 1 kHz: 20 Hz sine change", hpAtt, "dB");
    check(lpAtt <= -20, "LPF 1 kHz: 10 kHz sine change", lpAtt, "dB");
    check(std::abs(pkGain - 12) < .5, "peak +12 dB @ 1 kHz: 1 kHz sine change", pkGain, "dB");
    check(std::abs(tone(1000, flat)) < .1, "default chain at 1 kHz is transparent (bypassed)", tone(1000, flat), "dB");

    // f) Stereo width on a pure-side take
    auto sideLevel = [&](float w) {
        SamplerEngine::Settings s; s.stereoWidth = w; e.setSettings(s);
        e.start(id, 33, 100, -1, 0);
        float l, r; double side = 0, mid = 0;
        for (int i = 0; i < 8000; ++i) { e.render(55.f, 0, l, r); side = std::max(side, double(std::abs(l - r))); mid = std::max(mid, double(std::abs(l + r))); }
        return std::pair<double, double>(side, mid);
    };
    const auto w0 = sideLevel(0), w1 = sideLevel(1), w5 = sideLevel(.5f);
    check(w0.first < 1e-4, "width 0: |L-R| peak (mono)", db(w0.first), "dBFS");
    check(w1.first > .5, "width 1: |L-R| peak (full stereo)", db(w1.first), "dBFS");
    check(std::abs(db(w5.first) - db(w1.first) + 6.02) < .5, "width 0.5 vs 1 side level", db(w5.first) - db(w1.first), "dB");

    // h) Zero-click safety: hot output stays <= -0.5 dBFS
    {
        SamplerEngine::Settings s; s.masterGain = 4; s.peakDb = 12; s.stereoWidth = 1; e.setSettings(s);
        e.start(id, 57, 100, -1, 0);
        float l, r; double peak = 0;
        for (int i = 0; i < 20000; ++i) { e.render(float(f0), 0, l, r); peak = std::max({ peak, double(std::abs(l)), double(std::abs(r)) }); }
        check(peak <= SamplerEngine::kCeiling + 1e-6, "hot output (+12 dB gain, +12 dB EQ) peak", db(peak), "dBFS");
    }
    {   // DC block: a constant offset decays away
        DcBlocker dc; dc.prepare(fs, 5);
        float l = 0;
        for (int i = 0; i < int(fs); ++i) l = dc.process(.5f);
        check(std::abs(l) < 1e-3, "5 Hz DC block: residual of 0.5 DC after 1 s", db(std::abs(l)), "dBFS");
    }
    {   // Full processor: params exist with the documented defaults
        DupliPhonyAudioProcessor p;
        auto& a = p.getApvts();
        const bool ok = a.getParameter("loop_enabled") && a.getParameter("stereo_width")
            && std::abs(a.getRawParameterValue("loop_xfade_ms")->load() - 20) < 1e-3
            && std::abs(a.getRawParameterValue("artic_lpf_hz")->load() - 20000) < 1e-1
            && std::abs(a.getRawParameterValue("stereo_width")->load() - .5f) < 1e-4;
        check(ok, "APVTS sampler params registered with defaults", ok);
    }
    root.deleteRecursively();
    std::printf("%d/%d feature checks passed\n", passes, passes + failures);
    return failures == 0 ? 0 : 1;
}
