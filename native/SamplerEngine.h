#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <vector>

// One-pole DC blocker (default 5 Hz) used on the processor's master output.
struct DcBlocker
{
    float r = .9993f, x = 0, y = 0;
    void prepare(double rate, double hz = 5) noexcept { r = float(1 - juce::MathConstants<double>::twoPi*hz/rate); x = y = 0; }
    float process(float in) noexcept { const float out = in - x + r*y; x = in; y = std::abs(out) < 1e-20f ? 0.f : out; return y; }
};

// One melody lane, like the existing tracker. Load once before audio starts.
class SamplerEngine
{
public:
    struct Zone
    {
        juce::AudioBuffer<float> audio;
        int low{}, high{}, step{}, begin{}, end{};
        int loNote = 0, hiNote = 127;   // key range; legacy zones span the whole keyboard
        double rate = 48000.0;          // native sample rate of this zone's audio
        float root{}, cap{};
        bool novelty{}, pitched{};
        int velocityLayer = 0;          // higher layer wins among zones covering the velocity
        int loopStart = 0, loopEnd = 0; // tape-loop points (rising zero crossings), 0/0 = none
        float norm = 1;                 // per-zone peak normalisation gain, clamped to +/-12 dB
    };
    // Mellotron-style playback controls, pushed once per block from the processor's APVTS.
    struct Settings
    {
        bool loopEnabled = false;
        float loopXfadeMs = 20, pitchEnvAttackMs = 0, pitchEnvSemitones = 0;
        float lpfHz = 20000, hpfHz = 20, peakHz = 1000, peakDb = 0, peakQ = 1;
        float stereoWidth = .5f, masterGain = 1;
    };
    static constexpr float kCeiling = 0.94406f; // -0.5 dBFS
    static constexpr float kNormTarget = 0.70795f; // -3 dBFS
    static void findLoopPoints(Zone&) noexcept;
    static void normaliseZone(Zone&) noexcept;
    // Legacy flat index: <dir>/sample_map.json {version:1, sampleRate:48000, zones:[{voice,slot,root,...}]}
    bool load(const juce::File& index);
    // Per-family bank: <bankDir>/<voice id>/sample_map.json {family, zones:[{file,rootNote,loNote,hiNote,loVel,hiVel}]}
    bool loadFamilyBank(const juce::File& bankDir);
    // Resolve and load whichever bank is installed (env override, plugin bundle, user/common data dirs).
    bool loadInstalled(const juce::File& moduleFile);
    juce::String source() const { return loadedFrom; }
    int voice(const juce::String& id) const;
    const Zone* select(int id, int note, int velocity, int step, unsigned take) const noexcept;
    void prepare(double rate) noexcept;
    void stop() noexcept { active = nullptr; }
    bool start(int id, int note, int velocity, int step, float humanize) noexcept;
    void render(float hz, float bendSemitones, float& left, float& right) noexcept;
    bool playing() const noexcept { return active != nullptr; }
    void setSettings(const Settings&) noexcept;
    const Settings& settings() const noexcept { return cfg; }
    unsigned roundRobin(int note) const noexcept { return rr[size_t(std::clamp(note,0,127))]; }
    const Zone* current() const noexcept { return active; }
    // Articulation HPF -> peak -> LPF chain; stages at their neutral setting are bypassed (bit-exact).
    void applyChain(float& left, float& right) noexcept;

private:
    struct Bank { juce::String id; std::vector<Zone> zones; };
    std::vector<Bank> banks;
    juce::String loadedFrom;
    double hostRate = 48000.0;
    const Zone* active = nullptr;
    unsigned trigger = 0;
    double increment = 1, cursor = 0, phase = 0, period = 0, age = 0;
    float tuning = 1, gain = 1;
    bool wrapped = false;
    float read(int channel, double frame) const noexcept;
    float tap(int channel, double frame) const noexcept;  // read() with tape-loop crossfade
    using Filter = juce::dsp::IIR::Filter<float>;
    using Chain = juce::dsp::ProcessorChain<Filter, Filter, Filter>; // HPF, peak, LPF
    std::array<Chain, 2> chains;
    Settings cfg, applied;
    bool chainReady = false;
    void updateChain() noexcept;
    std::array<unsigned, 128> rr {};
    int rrBank = -1;
    bool loopOn = false;
    double xfade = 0, envPos = 0, envLength = 0;
    bool hpOn = false, pkOn = false, lpOn = false;
    float limGain = 1, limRelease = .9999f;
    juce::SmoothedValue<float> master { 1.f };
};
