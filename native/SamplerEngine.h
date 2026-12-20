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
        float root{}, cap{};
        bool novelty{}, pitched{};
    };
    bool load(const juce::File& index);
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
    const Zone* active = nullptr;
    unsigned trigger = 0;
    double increment = 1, cursor = 0, phase = 0, period = 0, age = 0;
    float tuning = 1, gain = 1;
    bool wrapped = false;
    float read(int channel, double frame) const noexcept;
};
