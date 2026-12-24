#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <vector>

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
    };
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
};
