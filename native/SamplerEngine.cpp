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
                    z.velocityLayer = juce::jlimit(0, 15, entry.hasProperty("velocity_layer") ? int(entry["velocity_layer"]) : 0);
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
                    findLoopPoints(z);
                    normaliseZone(z);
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

// Tape loop for long recordings: loop_end = rising zero crossing closest to the end
// inside the last 20 %, loop_start = rising zero crossing closest to 60 %.
void SamplerEngine::findLoopPoints(Zone& z) noexcept
{
    z.loopStart = z.loopEnd = 0;
    const int n = z.audio.getNumSamples();
    if (n <= 44100) return;
    const auto* d = z.audio.getReadPointer(0);
    auto rising = [d](int i) { return d[i-1] < 0.f && d[i] >= 0.f; };
    int end = 0;
    for (int i = n-2; i > int(n*.8); --i)
        if (rising(i)) { end = i; break; }
    const int mid = int(n*.6);
    int start = 0;
    for (int k = 0; k < int(n*.1) && !start; ++k)
    {
        if (mid+k < end && rising(mid+k)) start = mid+k;
        else if (rising(mid-k)) start = mid-k;
    }
    if (end && start && end-start > 4096) { z.loopStart = start; z.loopEnd = end; }
}

// Peak-normalise each zone to -3 dBFS so all zones play at matched loudness,
// clamped to +/-12 dB so near-silent recordings are not blown up.
void SamplerEngine::normaliseZone(Zone& z) noexcept
{
    float peak = 0;
    for (int c = 0; c < z.audio.getNumChannels(); ++c)
        peak = std::max(peak, z.audio.getMagnitude(c, 0, z.audio.getNumSamples()));
    z.norm = peak > 1e-9f ? juce::jlimit(0.25119f, 3.98107f, kNormTarget/peak) : 1.f;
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
        // Velocity layers: among zones covering the velocity prefer the highest layer.
        const int layer = 15 - std::clamp(z.velocityLayer,0,15);
        return outside*4000000 + mismatch*400000 + gap*2048 + layer*128 + distance;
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
    juce::dsp::ProcessSpec spec { hostRate, 1, 1 };
    for (auto& c : chains)
    {
        c.get<0>().coefficients = new juce::dsp::IIR::Coefficients<float>(1,0,1,0);
        c.get<1>().coefficients = new juce::dsp::IIR::Coefficients<float>(1,0,0,1,0,0);
        c.get<2>().coefficients = new juce::dsp::IIR::Coefficients<float>(1,0,1,0);
        c.prepare(spec);
    }
    chainReady = false;
    updateChain();
    limGain = 1;
    limRelease = float(std::exp(-1/(.08*hostRate)));
    master.reset(hostRate, .005);
    master.setCurrentAndTargetValue(cfg.masterGain);
    rr.fill(0);
}

void SamplerEngine::setSettings(const Settings& s) noexcept
{
    cfg = s;
    cfg.stereoWidth = std::clamp(s.stereoWidth,0.f,1.f);
    master.setTargetValue(std::clamp(s.masterGain,0.f,4.f));
    updateChain();
}

void SamplerEngine::updateChain() noexcept
{
    if (chainReady && cfg.hpfHz == applied.hpfHz && cfg.lpfHz == applied.lpfHz && cfg.peakHz == applied.peakHz
        && cfg.peakDb == applied.peakDb && cfg.peakQ == applied.peakQ) return;
    using A = juce::dsp::IIR::ArrayCoefficients<float>;
    const float nyq = float(.45*hostRate);
    const auto hp = A::makeHighPass(hostRate, std::clamp(cfg.hpfHz,20.f,std::min(2000.f,nyq)));
    const auto pk = A::makePeakFilter(hostRate, std::clamp(cfg.peakHz,100.f,std::min(10000.f,nyq)),
                                      std::clamp(cfg.peakQ,.5f,8.f), juce::Decibels::decibelsToGain(std::clamp(cfg.peakDb,-12.f,12.f)));
    const auto lp = A::makeLowPass(hostRate, std::clamp(cfg.lpfHz,500.f,nyq));
    for (auto& c : chains)
    {
        if (c.get<0>().coefficients == nullptr) return; // not prepared yet
        *c.get<0>().coefficients = hp;
        *c.get<1>().coefficients = pk;
        *c.get<2>().coefficients = lp;
    }
    hpOn = cfg.hpfHz > 20.5f;
    pkOn = std::abs(cfg.peakDb) > .01f;
    lpOn = cfg.lpfHz < 19999.f && cfg.lpfHz < nyq;
    for (auto& c : chains)
    {
        c.setBypassed<0>(!hpOn);
        c.setBypassed<1>(!pkOn);
        c.setBypassed<2>(!lpOn);
    }
    applied = cfg;
    chainReady = true;
}

void SamplerEngine::applyChain(float& left, float& right) noexcept
{
    float* io[2] { &left, &right };
    for (int ch = 0; ch < 2; ++ch)
    {
        auto& c = chains[size_t(ch)];
        float x = *io[ch];
        if (chainReady)
        {
            if (hpOn) x = c.get<0>().processSample(x);
            if (pkOn) x = c.get<1>().processSample(x);
            if (lpOn) x = c.get<2>().processSample(x);
        }
        *io[ch] = x;
    }
}

bool SamplerEngine::start(int id, int note, int velocity, int step, float humanize) noexcept
{
    if (id != rrBank) { rr.fill(0); rrBank = id; }   // round-robin is per family, per note
    auto& counter = rr[size_t(std::clamp(note,0,127))];
    active = select(id,note,velocity,step,counter++);
    if (!active) return false;
    const float variation = float(int((trigger++ * 5u) % 7u)-3) * std::clamp(humanize,0.f,1.f)/3;
    tuning = 1 + .001f*variation;
    gain = 1 - .015f*std::abs(variation);
    increment = active->rate / hostRate;
    period = active->rate / (440.0 * std::exp2((active->root-69.0)/12.0));
    age = cursor = phase = 0;
    wrapped = false;
    loopOn = cfg.loopEnabled && !active->end && active->loopEnd > active->loopStart;
    if (loopOn)
    {
        const double length = active->loopEnd - active->loopStart;
        xfade = std::min({ double(std::clamp(cfg.loopXfadeMs,1.f,50.f))*.001*active->rate, 2048.0,
                           .5*length, double(active->loopStart) });
    }
    envPos = 0;
    envLength = std::abs(cfg.pitchEnvSemitones) > 1e-3f ? double(std::clamp(cfg.pitchEnvAttackMs,0.f,200.f))*.001*hostRate : 0;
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

// Raised-cosine tape-loop crossfade: over the last `xfade` frames before loop_end
// the tail fades into the audio leading up to loop_start, so the wrap is seamless.
float SamplerEngine::tap(int channel, double frame) const noexcept
{
    if (!loopOn) return read(channel, frame);
    const auto& z = *active;
    const double length = z.loopEnd - z.loopStart;
    if (frame >= z.loopEnd) frame -= length*std::floor((frame-z.loopStart)/length);
    const double fadeFrom = z.loopEnd - xfade;
    if (xfade < 1 || frame < fadeFrom) return read(channel, frame);
    const float w = float(.5-.5*std::cos(juce::MathConstants<double>::pi*(frame-fadeFrom)/xfade));
    return read(channel, frame)*(1-w) + read(channel, frame-length)*w;
}

void SamplerEngine::render(float hz, float bend, float& left, float& right) noexcept
{
    left = right = 0;
    if (!active || !std::isfinite(hz) || !std::isfinite(bend)) return;
    const auto& z = *active;
    if (!z.end && !loopOn && cursor >= z.audio.getNumSamples()-1) return; // latch one-shot until retrigger
    if (envPos < envLength)   // pitch-envelope attack transient: (pitch + semis) -> pitch, linear
        hz *= float(std::exp2(cfg.pitchEnvSemitones*(1 - envPos/envLength)/12.0));
    envPos += 1;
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
        const float dry = tap(ch,cursor);
        const float grains = tap(ch,a)*(1-weight)+tap(ch,b)*weight;
        const float value = gain*z.norm*(z.pitched ? dry+blend*(grains-dry) : dry);
        return z.novelty ? std::clamp(value,-z.cap,z.cap) : value;
    };
    left = sample(0);
    right = sample(1);
    if (z.audio.getNumChannels() > 1)   // stereo deck blend (mid-side)
    {
        const float mid = .5f*(left+right), side = .5f*(left-right)*cfg.stereoWidth;
        left = mid+side;
        right = mid-side;
    }
    applyChain(left, right);
    const float g = master.getNextValue();
    left *= g;
    right *= g;
    // Brickwall at -0.5 dBFS: instant attack, 80 ms release, hard clamp as the last guard.
    const float peak = std::max(std::abs(left), std::abs(right));
    const float want = peak > kCeiling ? kCeiling/peak : 1.f;
    limGain = want < limGain ? want : want - (want-limGain)*limRelease;
    left = std::clamp(left*limGain, -kCeiling, kCeiling);
    right = std::clamp(right*limGain, -kCeiling, kCeiling);
    phase += increment/spacing;
    phase -= std::floor(phase);
    age += increment;
    cursor += increment*(z.pitched ? 1. : 1.+blend*(std::clamp(period/spacing,.25,4.)-1.));
    if (z.end && cursor >= z.end) { cursor -= z.end-z.begin; wrapped = true; }
    if (loopOn && cursor >= z.loopEnd) cursor -= z.loopEnd-z.loopStart;
}
