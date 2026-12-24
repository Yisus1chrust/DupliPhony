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
    loadedFrom = index.getFullPathName();
    return true;
}

bool SamplerEngine::loadFamilyBank(const juce::File& bankDir)
{
    if (!bankDir.isDirectory()) return false;
    const auto catalog = juce::JSON::parse(juce::String::fromUTF8(
        CaptureCatalog::voices50_sample_manifest_json, CaptureCatalog::voices50_sample_manifest_jsonSize));
    auto* voices = catalog["voices"].getArray();
    if (!voices) return false;
    std::vector<Bank> next;
    juce::WavAudioFormat wav;
    juce::AiffAudioFormat aiff;
    juce::int64 frames = 0;
    int loadedZones = 0;
    for (const auto& v : *voices)
    {
        Bank bank { v["id"].toString(), {} };
        const auto dir = bankDir.getChildFile(bank.id);
        const auto mapFile = dir.getChildFile("sample_map.json");
        if (mapFile.existsAsFile() && mapFile.getSize() < 1024*1024)
        {
            const auto map = juce::JSON::parse(mapFile);
            if (auto* zones = map["zones"].getArray())
                for (const auto& entry : *zones)
                {
                    const auto name = entry["file"].toString();
                    if (!(name.endsWithIgnoreCase(".wav") || name.endsWithIgnoreCase(".aif") || name.endsWithIgnoreCase(".aiff"))
                        || !name.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.")
                        || !entry.hasProperty("rootNote") || bank.zones.size() >= 256) continue;
                    const auto file = dir.getChildFile(name);
                    if (file.isSymbolicLink() || !file.existsAsFile()) continue;
                    juce::AudioFormat* fmt = name.endsWithIgnoreCase(".wav") ? static_cast<juce::AudioFormat*>(&wav) : &aiff;
                    std::unique_ptr<juce::AudioFormatReader> reader(fmt->createReaderFor(file.createInputStream().release(), true));
                    if (!reader || reader->sampleRate < 8000 || reader->sampleRate > 192000
                        || reader->numChannels < 1 || reader->numChannels > 2
                        || reader->lengthInSamples < 1024 || reader->lengthInSamples > juce::int64(reader->sampleRate*20)
                        || (frames += reader->lengthInSamples*reader->numChannels) > 192*1024*1024) continue;
                    Zone z;
                    z.root = juce::jlimit(0.f, 127.f, float(entry["rootNote"]));
                    z.loNote = juce::jlimit(0, 127, entry.hasProperty("loNote") ? int(entry["loNote"]) : 0);
                    z.hiNote = juce::jlimit(z.loNote, 127, entry.hasProperty("hiNote") ? int(entry["hiNote"]) : 127);
                    z.low = juce::jlimit(0, 127, entry.hasProperty("loVel") ? int(entry["loVel"]) : 0);
                    z.high = juce::jlimit(z.low, 127, entry.hasProperty("hiVel") ? int(entry["hiVel"]) : 127);
                    z.step = -1;    // recordings carry no tracker articulation step
                    z.novelty = v["category"].toString() == "funny";
                    z.cap = v.hasProperty("gainCap") ? float(v["gainCap"]) : 1.f;
                    z.pitched = !z.novelty;
                    z.rate = reader->sampleRate;
                    z.begin = z.end = 0; // one-shot: recordings play their natural decay
                    z.audio.setSize(int(reader->numChannels), int(reader->lengthInSamples));
                    if (!reader->read(&z.audio, 0, z.audio.getNumSamples(), 0, true, true)) continue;
                    bool finite = true;
                    for (int c = 0; c < z.audio.getNumChannels() && finite; ++c)
                        for (int i = 0; i < z.audio.getNumSamples(); ++i)
                            if (!std::isfinite(z.audio.getSample(c,i))) { finite = false; break; }
                    if (!finite) continue;
                    bank.zones.push_back(std::move(z));
                    ++loadedZones;
                }
        }
        next.push_back(std::move(bank));
    }
    if (loadedZones == 0) return false;
    stop();
    banks.swap(next);
    loadedFrom = bankDir.getFullPathName();
    return true;
}

bool SamplerEngine::loadInstalled(const juce::File& moduleFile)
{
    auto tryPath = [this](const juce::File& f) {
        if (f.isDirectory())
            return f.getChildFile("sample_map.json").existsAsFile() && load(f.getChildFile("sample_map.json"))
                || loadFamilyBank(f);
        return f.existsAsFile() && load(f);
    };
    const auto env = juce::SystemStats::getEnvironmentVariable("DUPLIPHONY_SAMPLE_MAP", {});
    if (juce::File::isAbsolutePath(env) && tryPath(juce::File(env))) return true;

    // Plugin binaries live in <bundle>/Contents/<MacOS|x86_64-linux|x86_64-win|arm64-win>/,
    // so <bundle>/Contents/Resources/bank is shared by VST3, AU and the macOS app layout.
    const auto binDir = moduleFile.getParentDirectory();
    const juce::File candidates[] {
        binDir.getSiblingFile("Resources").getChildFile("bank"),
        binDir.getChildFile("bank"),                              // Standalone exe on Windows/Linux
        juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory).getChildFile("DupliPhony/Samples"),
        juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory).getChildFile("DupliPhony/bank"),
        juce::File::getSpecialLocation(juce::File::commonApplicationDataDirectory).getChildFile("DupliPhony/bank"),
    };
    for (const auto& c : candidates)
        if (tryPath(c)) return true;
    return false;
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
        const int outside = std::abs(note - std::clamp(note,z.loNote,z.hiNote)); // 0 when loNote <= note <= hiNote
        return outside*200000 + mismatch*20000 + gap*128 + distance;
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
    hostRate = std::max(8000.0,rate);
    increment = 48000.0 / hostRate;
    trigger = 0;
}

bool SamplerEngine::start(int id, int note, int velocity, int step, float humanize) noexcept
{
    active = select(id,note,velocity,step,trigger);
    if (!active) return false;
    const float variation = float(int((trigger++ * 5u) % 7u)-3) * std::clamp(humanize,0.f,1.f)/3;
    tuning = 1 + .001f*variation;
    gain = 1 - .015f*std::abs(variation);
    increment = active->rate / hostRate;
    period = active->rate / (440.0 * std::exp2((active->root-69.0)/12.0));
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
    const double spacing = z.rate/target;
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
