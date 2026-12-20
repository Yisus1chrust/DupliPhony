#include "SamplerEngine.h"
#include "CaptureCatalog.h"
#include <cmath>
#include <limits>

bool SamplerEngine::load(const juce::File& index)
{
    if (!index.existsAsFile() || index.getSize() > 4*1024*1024) return false;
    const auto map = juce::JSON::parse(index);
    const auto catalog = juce::JSON::parse(juce::String::fromUTF8(
        CaptureCatalog::voices50_sample_manifest_json, CaptureCatalog::voices50_sample_manifest_jsonSize));
    auto* entries = map["zones"].getArray();
    auto* voices = catalog["voices"].getArray();
    if (!voices || !entries || entries->isEmpty() || int(map["version"]) != 1 || int(map["sampleRate"]) != 48000)
        return false;
    std::vector<Bank> next;
    for (const auto& v : *voices) next.push_back({v["id"].toString(), {}});
    juce::WavAudioFormat wav;
    juce::int64 frames = 0;
    for (const auto& entry : *entries)
    {
        const auto name = entry["file"].toString();
        if (!name.endsWith(".wav") || !name.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.")) return false;
        const auto it = std::find_if(next.begin(), next.end(), [&](const Bank& b) { return b.id == entry["voice"].toString(); });
        if (it == next.end() || it->zones.size() >= 256) return false;
        const auto& v = (*voices)[int(it-next.begin())];
        const auto* slots = v["slots"].getArray();
        if (!slots) return false;
        const auto slot = std::find_if(slots->begin(), slots->end(), [&](const auto& s) { return s["id"] == entry["slot"]; });
        if (slot == slots->end()) return false;
        // Velocity, articulation and caps come from the bundled metadata, not the external bank.
        Zone z;
        z.low = (*slot)["velocity"][0];
        z.high = (*slot)["velocity"][1];
        z.step = (*slot)["step"];
        z.novelty = v["category"].toString() == "funny";
        z.cap = v["gainCap"];
        z.root = entry["root"];
        z.pitched = float(entry["f0"]) > 0;
        z.begin = entry["loopStart"];
        z.end = entry["loopEnd"];
        auto file = index.getSiblingFile(name);
        if (file.isSymbolicLink() || !file.existsAsFile()) return false;
        std::unique_ptr<juce::AudioFormatReader> reader(wav.createReaderFor(file.createInputStream().release(), true));
        if (!reader || reader->sampleRate != 48000 || reader->numChannels < 1 || reader->numChannels > 2
            || reader->lengthInSamples < 1024 || reader->lengthInSamples > 480000
            || (frames += reader->lengthInSamples*reader->numChannels) > 128*1024*1024
            || !entry.hasProperty("root") || !(z.root >= 0 && z.root <= 127)
            || z.begin < 0 || z.end > reader->lengthInSamples
            || (z.end == 0 ? z.begin != 0 : (!bool((*slot)["loop"]) || z.end-z.begin < 32))) return false;
        z.audio.setSize(int(reader->numChannels), int(reader->lengthInSamples));
        if (!reader->read(&z.audio, 0, z.audio.getNumSamples(), 0, true, true)) return false;
        for (int c = 0; c < z.audio.getNumChannels(); ++c)
            for (int i = 0; i < z.audio.getNumSamples(); ++i)
                if (!std::isfinite(z.audio.getSample(c,i))) return false;
        it->zones.push_back(std::move(z));
    }
    stop();
    banks.swap(next);
    return true;
}

int SamplerEngine::voice(const juce::String& id) const
{
    for (size_t i = 0; i < banks.size(); ++i)
        if (banks[i].id == id && !banks[i].zones.empty()) return int(i);
    return -1;
}

const SamplerEngine::Zone* SamplerEngine::select(int id, int note, int velocity, int step, unsigned take) const noexcept
{
    if (id < 0 || size_t(id) >= banks.size()) return nullptr;
    const auto& zones = banks[size_t(id)].zones;
    auto score = [&](const Zone& z) {
        const int mismatch = z.step == step ? 0 : (z.step == -1 ? 1 : 2);
        const int distance = std::abs(note - int(std::round(z.root)));
        const int gap = std::abs(velocity - std::clamp(velocity,z.low,z.high));
        return mismatch*20000 + gap*128 + distance;
    };
    int best = std::numeric_limits<int>::max();
    unsigned count = 0;
    for (const auto& z : zones)
    {
        const int cost = score(z);
        if (cost < best) { best = cost; count = 0; }
        if (cost == best) ++count;
    }
    if (count == 0) return nullptr;
    take %= count;
    for (const auto& z : zones)
        if (score(z) == best && take-- == 0) return &z;
    return nullptr;
}

void SamplerEngine::prepare(double rate) noexcept
{
    stop();
    increment = 48000.0 / std::max(8000.0,rate);
    trigger = 0;
}

bool SamplerEngine::start(int id, int note, int velocity, int step, float humanize) noexcept
{
    active = select(id,note,velocity,step,trigger);
    if (!active) return false;
    const float variation = float(int((trigger++ * 5u) % 7u)-3) * std::clamp(humanize,0.f,1.f)/3;
    tuning = 1 + .001f*variation;
    gain = 1 - .015f*std::abs(variation);
    period = 48000.0 / (440.0 * std::exp2((active->root-69.0)/12.0));
    age = cursor = phase = 0;
    wrapped = false;
    return true;
}

float SamplerEngine::read(int channel, double frame) const noexcept
{
    const auto& z = *active;
    if (z.end && (frame >= z.end || (wrapped && frame < z.begin)))
    {
        const int length = z.end-z.begin;
        frame -= length*std::floor((frame-z.begin)/length);
    }
    if (frame < 0 || frame >= z.audio.getNumSamples()-1) return 0;
    const auto* data = z.audio.getReadPointer(std::min(channel,z.audio.getNumChannels()-1));
    const int i = int(frame);
    return data[i] + float(frame-i)*(data[i+1]-data[i]);
}

void SamplerEngine::render(float hz, float bend, float& left, float& right) noexcept
{
    left = right = 0;
    if (!active || !std::isfinite(hz) || !std::isfinite(bend)) return;
    const auto& z = *active;
    if (!z.end && cursor >= z.audio.getNumSamples()-1) return; // latch one-shot until retrigger
    const double target = std::clamp(double(hz)*tuning*(z.novelty ? std::exp2(std::clamp(bend,-12.f,12.f)/12.) : 1.),8.,12544.);
    const double spacing = 48000./target;
    // Pitch-synchronous overlap-add: align two neighbouring synthesis epochs to
    // source periods. Use native-rate grains for close notes. Below a
    // perfect fourth, limit grain span to avoid replaying complete extra
    // cycles (octave locking). Above an octave, retain at least half a cycle
    // to keep the fundamental audible. Leave the first 8 ms untouched.
    const double offset = phase*spacing;
    const double span = std::clamp(spacing,.5*period,1.33*period);
    const double a = std::round((cursor-offset)/period)*period+phase*span;
    const double b = std::round((cursor-offset+spacing)/period)*period+(phase-1.)*span;
    const float weight = float(.5-.5*std::cos(juce::MathConstants<double>::pi*phase));
    const float blend = float(std::clamp((age-384.)/480.,0.,1.));
    auto sample = [&](int ch) {
        const float dry = read(ch,cursor);
        const float grains = read(ch,a)*(1-weight)+read(ch,b)*weight;
        const float value = gain*(z.pitched ? dry+blend*(grains-dry) : dry);
        return z.novelty ? std::clamp(value,-z.cap,z.cap) : value;
    };
    left = sample(0);
    right = sample(1);
    phase += increment/spacing;
    phase -= std::floor(phase);
    age += increment;
    cursor += increment*(z.pitched ? 1. : 1.+blend*(std::clamp(period/spacing,.25,4.)-1.));
    if (z.end && cursor >= z.end) { cursor -= z.end-z.begin; wrapped = true; }
}
