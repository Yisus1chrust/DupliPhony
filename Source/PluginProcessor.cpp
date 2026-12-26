#include "PluginProcessor.h"
#include "PluginEditor.h"

#include <algorithm>
#include <cmath>

namespace
{
constexpr float kTwoPi = 6.28318530717958647692f;
constexpr float kHalfPi = 1.57079632679489661923f;

inline float fastTanh (float x) noexcept
{
    if (x < -3.0f) return -1.0f;
    if (x > 3.0f) return 1.0f;
    const float x2 = x * x;
    return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

inline float nextWhiteNoise (uint32_t& state) noexcept
{
    state ^= state << 13;
    state ^= state >> 17;
    state ^= state << 5;
    return (static_cast<float> (state & 0x00FFFFFFu) / 8388608.0f) - 1.0f;
}

inline void readFxSlotFromVar (const juce::var& container, const juce::Identifier& key,
                               std::atomic<float>& amount, std::atomic<bool>& enabled,
                               std::atomic<float>& p1, std::atomic<float>& p2, std::atomic<float>& p3)
{
    if (! container.isObject())
        return;

    const auto slotVar = container.getProperty (key, juce::var());
    if (! slotVar.isObject())
        return;

    if (slotVar.hasProperty ("amount"))  amount.store (std::clamp (static_cast<float> (slotVar["amount"]), 0.0f, 1.0f), std::memory_order_relaxed);
    if (slotVar.hasProperty ("enabled")) enabled.store (static_cast<bool> (slotVar["enabled"]), std::memory_order_relaxed);
    if (slotVar.hasProperty ("p1"))      p1.store (std::clamp (static_cast<float> (slotVar["p1"]), 0.0f, 1.0f), std::memory_order_relaxed);
    if (slotVar.hasProperty ("p2"))      p2.store (std::clamp (static_cast<float> (slotVar["p2"]), 0.0f, 1.0f), std::memory_order_relaxed);
    if (slotVar.hasProperty ("p3"))      p3.store (std::clamp (static_cast<float> (slotVar["p3"]), 0.0f, 1.0f), std::memory_order_relaxed);
}
} // namespace

DupliPhonyAudioProcessor::DupliPhonyAudioProcessor()
    : AudioProcessor (BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      apvts (*this, nullptr, "DUPLIPHONY_PARAMETERS", createParameterLayout())
{
    {
        const char* ids[] { "loop_enabled", "loop_xfade_ms", "pitch_env_attack_ms", "pitch_env_semitones", "artic_lpf_hz",
                            "artic_hpf_hz", "artic_peak_hz", "artic_peak_db", "artic_peak_q", "stereo_width" };
        for (size_t i = 0; i < samplerParams.size(); ++i)
            samplerParams[i] = apvts.getRawParameterValue (ids[i]);
    }
    // currentExecutableFile is the plugin module itself (.so/.dll/Mach-O inside the bundle).
    if (sampler.loadInstalled (juce::File::getSpecialLocation (juce::File::currentExecutableFile)))
        sampleVoice.store (sampler.voice ("whistle"));
    dspParams.liveInputGate.amount.store (0.18f);
    dspParams.liveTiltEq.amount.store (0.52f);
    dspParams.liveCompressor.amount.store (0.36f);
    dspParams.liveSaturation.enabled.store (false);
    dspParams.liveDelay.amount.store (0.22f);
    dspParams.liveReverb.amount.store (0.28f);
    dspParams.liveWidth.amount.store (0.52f);

    dspParams.doublerInstrumentFx.amount.store (0.62f);
    dspParams.doublerOctaver.enabled.store (false);
    dspParams.doublerFormant.amount.store (0.50f);
    dspParams.doublerRealism.amount.store (0.64f);
    dspParams.doublerHumanize.amount.store (0.38f);
    dspParams.doublerSpread.amount.store (0.54f);
    dspParams.doublerDucking.enabled.store (false);
    dspParams.doublerNovelty.enabled.store (false);
}

DupliPhonyAudioProcessor::~DupliPhonyAudioProcessor() = default;

juce::AudioProcessorValueTreeState::ParameterLayout DupliPhonyAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back (std::make_unique<juce::AudioParameterBool> (
        juce::ParameterID { "dupliphony.global.power", 1 }, "Power", true));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.mix", 1 }, "Mix", 0.0f, 1.0f, 0.56f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.sensitivity", 1 }, "Sensitivity", 0.0f, 1.0f, 0.62f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.pitch_confidence", 1 }, "Pitch Confidence", 0.0f, 1.0f, 0.42f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.input_gain", 1 }, "Input Gain", 0.0f, 1.0f, 0.58f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.tracking_depth", 1 }, "Tracking Depth", 0.0f, 1.0f, 0.72f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.output_trim", 1 }, "Output Trim", 0.0f, 1.0f, 0.68f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.live_vol", 1 }, "Live Vol", 0.0f, 1.0f, 0.78f));
    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "dupliphony.global.doubler_vol", 1 }, "Doubler Vol", 0.0f, 1.0f, 0.78f));
    params.push_back (std::make_unique<juce::AudioParameterBool> (
        juce::ParameterID { "dupliphony.global.live_mute", 1 }, "Live Mute", false));
    params.push_back (std::make_unique<juce::AudioParameterBool> (
        juce::ParameterID { "dupliphony.global.doubler_mute", 1 }, "Doubler Mute", false));
    params.push_back (std::make_unique<juce::AudioParameterBool> (
        juce::ParameterID { "dupliphony.global.ab_test", 1 }, "A/B Test", false));
    params.push_back (std::make_unique<juce::AudioParameterBool> (
        juce::ParameterID { "dupliphony.global.delta_diff", 1 }, "Delta Diff", false));

    // Mellotron-grade sampler controls (host-automatable; no UI change).
    auto addFloat = [&] (const char* id, const char* name, float lo, float hi, float def, float skewCentre = 0.0f)
    {
        juce::NormalisableRange<float> range (lo, hi);
        if (skewCentre > 0.0f) range.setSkewForCentre (skewCentre);
        params.push_back (std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { id, 1 }, name, range, def));
    };
    params.push_back (std::make_unique<juce::AudioParameterBool> (juce::ParameterID { "loop_enabled", 1 }, "Tape Loop", false));
    addFloat ("loop_xfade_ms", "Loop Crossfade (ms)", 1.0f, 50.0f, 20.0f);
    addFloat ("pitch_env_attack_ms", "Pitch Env Attack (ms)", 0.0f, 200.0f, 0.0f);
    addFloat ("pitch_env_semitones", "Pitch Env Depth (st)", -12.0f, 12.0f, 0.0f);
    addFloat ("artic_lpf_hz", "Artic LPF (Hz)", 500.0f, 20000.0f, 20000.0f, 3000.0f);
    addFloat ("artic_hpf_hz", "Artic HPF (Hz)", 20.0f, 2000.0f, 20.0f, 200.0f);
    addFloat ("artic_peak_hz", "Artic Peak (Hz)", 100.0f, 10000.0f, 1000.0f, 1000.0f);
    addFloat ("artic_peak_db", "Artic Peak Gain (dB)", -12.0f, 12.0f, 0.0f);
    addFloat ("artic_peak_q", "Artic Peak Q", 0.5f, 8.0f, 1.0f, 1.5f);
    addFloat ("stereo_width", "Stereo Width", 0.0f, 1.0f, 0.5f);

    return { params.begin(), params.end() };
}

const juce::String DupliPhonyAudioProcessor::getName() const { return JucePlugin_Name; }
bool DupliPhonyAudioProcessor::acceptsMidi() const { return true; }
bool DupliPhonyAudioProcessor::producesMidi() const { return false; }
bool DupliPhonyAudioProcessor::isMidiEffect() const { return false; }
double DupliPhonyAudioProcessor::getTailLengthSeconds() const { return 1.5; }

int DupliPhonyAudioProcessor::getNumPrograms() { return 1; }
int DupliPhonyAudioProcessor::getCurrentProgram() { return 0; }
void DupliPhonyAudioProcessor::setCurrentProgram (int index) { juce::ignoreUnused (index); }
const juce::String DupliPhonyAudioProcessor::getProgramName (int index)
{
    juce::ignoreUnused (index);
    return "Default";
}
void DupliPhonyAudioProcessor::changeProgramName (int index, const juce::String& newName)
{
    juce::ignoreUnused (index, newName);
}

void DupliPhonyAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    juce::ignoreUnused (samplesPerBlock);
    currentSampleRate = std::max (8000.0, sampleRate);

    colour.reset (currentSampleRate, 0.015);
    driveMix.reset (currentSampleRate, 0.012);
    echoL = echoR = attack = 0.0f;
    const auto maxDelaySamples = static_cast<size_t> (currentSampleRate * 1.2) + 64u;
    delayBufL.assign (maxDelaySamples, 0.0f);
    delayBufR.assign (maxDelaySamples, 0.0f);
    delayWritePos = 0;

    const auto maxReverbSamples = static_cast<size_t> (currentSampleRate * 0.25) + 64u;
    reverbBufL.assign (maxReverbSamples, 0.0f);
    reverbBufR.assign (maxReverbSamples, 0.0f);
    reverbWritePos = 0;

    const auto maxHumanizeSamples = static_cast<size_t> (currentSampleRate * 0.12) + 64u;
    humanizeBufL.assign (maxHumanizeSamples, 0.0f);
    humanizeBufR.assign (maxHumanizeSamples, 0.0f);
    humanizeWritePos = 0;

    trackRing.fill (0.0f);
    trackWritePos = 0;
    trackHopCounter = 0;

    dcPrevInL = dcPrevOutL = dcPrevInR = dcPrevOutR = 0.0f;
    outDcL.prepare (currentSampleRate, 5.0);
    outDcR.prepare (currentSampleRate, 5.0);
    liveGateEnv = 0.0f;
    liveGateGain = 1.0f;
    tiltStateL = tiltStateR = 0.0f;
    compEnv = 0.0f;
    formantIc1L = formantIc2L = formantIc1R = formantIc2R = 0.0f;
    sampler.prepare (sampleRate);
    midiKey = lastKey = lastBank = lastStep = -1;
    limiterGain = 1.0f;

    setLatencySamples (dspParams.precisionLatency.load (std::memory_order_relaxed) ? 512 : 128);
}

void DupliPhonyAudioProcessor::releaseResources()
{
    delayBufL.clear();
    delayBufR.clear();
    reverbBufL.clear();
    reverbBufR.clear();
    humanizeBufL.clear();
    humanizeBufR.clear();
}

#ifndef JucePlugin_PreferredChannelConfigurations
bool DupliPhonyAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto outSet = layouts.getMainOutputChannelSet();
    if (outSet != juce::AudioChannelSet::mono() && outSet != juce::AudioChannelSet::stereo())
        return false;

    const auto inSet = layouts.getMainInputChannelSet();
    return inSet == outSet || inSet == juce::AudioChannelSet::mono();
}
#endif

void DupliPhonyAudioProcessor::updateVoiceClassification (const juce::String& voiceId)
{
    const auto id = voiceId.toLowerCase();
    sampleVoice.store (sampler.voice (id));
    VoiceTimbre timbre = VoiceTimbre::Whistle;
    bool novelty = false;
    float hue = 186.0f;

    if (id.contains ("cat_meow") || id.contains ("meow"))
    {
        timbre = VoiceTimbre::NoveltyMeow;
        novelty = true;
        hue = 328.0f;
    }
    else if (id.contains ("duck") || id.contains ("quack") || id.contains ("chicken") || id.contains ("frog") || id.contains ("goat"))
    {
        timbre = VoiceTimbre::NoveltyQuack;
        novelty = true;
        hue = 44.0f;
    }
    else if (id.contains ("slide_whistle") || id.contains ("rubber") || id.contains ("cartoon"))
    {
        timbre = VoiceTimbre::NoveltySlide;
        novelty = true;
        hue = 198.0f;
    }
    else if (id.contains ("kazoo") || id.contains ("dog") || id.contains ("robot"))
    {
        timbre = VoiceTimbre::NoveltyKazoo;
        novelty = true;
        hue = 290.0f;
    }
    else if (id.contains ("clown") || id.contains ("bike_horn") || id.contains ("fart") || id.contains ("airhorn"))
    {
        timbre = VoiceTimbre::NoveltyHorn;
        novelty = true;
        hue = 16.0f;
    }
    else if (id.contains ("whistle") || id.contains ("flute") || id.contains ("piccolo") || id.contains ("ocarina") || id.contains ("pan"))
    {
        timbre = VoiceTimbre::Whistle;
        hue = 186.0f;
    }
    else if (id.contains ("violin") || id.contains ("viola") || id.contains ("cello") || id.contains ("string") || id.contains ("erhu"))
    {
        timbre = VoiceTimbre::BowedStrings;
        hue = 28.0f;
    }
    else if (id.contains ("trumpet") || id.contains ("brass") || id.contains ("trombone") || id.contains ("sax") || id.contains ("tuba") || id.contains ("clarinet") || id.contains ("oboe"))
    {
        timbre = VoiceTimbre::Brass;
        hue = 38.0f;
    }
    else if (id.contains ("bass") || id.contains ("contrabass") || id.contains ("sub"))
    {
        timbre = VoiceTimbre::Bass;
        hue = 215.0f;
    }
    else if (id.contains ("guitar") || id.contains ("harp") || id.contains ("banjo") || id.contains ("mandolin") || id.contains ("sitar") || id.contains ("ukulele") || id.contains ("koto"))
    {
        timbre = VoiceTimbre::PluckedGuitar;
        hue = 34.0f;
    }
    else if (id.contains ("piano") || id.contains ("rhodes") || id.contains ("wurlitzer") || id.contains ("marimba") || id.contains ("vibe") || id.contains ("bell") || id.contains ("celesta") || id.contains ("kalimba"))
    {
        timbre = VoiceTimbre::KeysMallet;
        hue = 168.0f;
    }
    else if (id.contains ("choir") || id.contains ("vocal") || id.contains ("voice") || id.contains ("soprano"))
    {
        timbre = VoiceTimbre::VocalChoir;
        hue = 265.0f;
    }
    else
    {
        timbre = VoiceTimbre::OrganSynth;
        hue = 195.0f;
    }

    if (id.contains ("clarinet") || id.contains ("harmonica") || id.contains ("oboe") || id.contains ("sax"))
        timbre = VoiceTimbre::Reed;
    else if (id.contains ("horn") && ! novelty)
        timbre = VoiceTimbre::Brass;
    else if (id.contains ("electric_guitar") || id.contains ("clavinet"))
        timbre = VoiceTimbre::Electric;
    else if (id.contains ("celesta") || id.contains ("vibraphone") || id.contains ("steel_drum") || id.contains ("bell"))
        timbre = VoiceTimbre::Bell;

    // Stable spectral variation within each family, computed off the audio thread.
    const float variation = static_cast<float> (static_cast<uint32_t> (id.hashCode()) % 997u) / 996.0f;
    const float centre = id.contains ("cello") || id.contains ("upright") || id.contains ("nylon") ? 0.25f
                       : id.contains ("banjo") || id.contains ("piccolo") || id.contains ("trumpet") ? 0.75f : 0.5f;
    dspParams.colour.store (centre + (variation - 0.5f) * 0.46f, std::memory_order_relaxed);
    dspParams.voiceTimbre.store (static_cast<int> (timbre), std::memory_order_relaxed);
    dspParams.isNoveltyVoice.store (novelty, std::memory_order_relaxed);
    dspParams.voiceHueDeg.store (hue, std::memory_order_relaxed);
}

void DupliPhonyAudioProcessor::applyUiStateFromVar (const juce::var& stateVar)
{
    if (! stateVar.isObject())
        return;

    {
        const juce::ScopedLock sl (uiStateLock);
        serializedUiStateJson = juce::JSON::toString (stateVar, true);
    }

    auto setParamNormalized = [this] (const char* paramId, float value)
    {
        if (auto* p = apvts.getParameter (paramId))
            p->setValueNotifyingHost (std::clamp (value, 0.0f, 1.0f));
    };

    if (stateVar.hasProperty ("power"))
    {
        const bool v = static_cast<bool> (stateVar["power"]);
        dspParams.power.store (v, std::memory_order_relaxed);
        setParamNormalized ("dupliphony.global.power", v ? 1.0f : 0.0f);
    }
    if (stateVar.hasProperty ("voiceId"))
        updateVoiceClassification (stateVar["voiceId"].toString());

    if (stateVar.hasProperty ("mode"))
        dspParams.polyMode.store (stateVar["mode"].toString() == "poly", std::memory_order_relaxed);

    if (stateVar.hasProperty ("latency"))
    {
        const bool prec = stateVar["latency"].toString() == "precision";
        dspParams.precisionLatency.store (prec, std::memory_order_relaxed);
        setLatencySamples (prec ? 512 : 128);
    }

    auto readFloatGlobal = [&] (const char* prop, std::atomic<float>& dest, const char* apvtsId)
    {
        if (stateVar.hasProperty (prop))
        {
            const float v = std::clamp (static_cast<float> (stateVar[prop]), 0.0f, 1.0f);
            dest.store (v, std::memory_order_relaxed);
            setParamNormalized (apvtsId, v);
        }
    };

    auto readBoolGlobal = [&] (const char* prop, std::atomic<bool>& dest, const char* apvtsId)
    {
        if (stateVar.hasProperty (prop))
        {
            const bool v = static_cast<bool> (stateVar[prop]);
            dest.store (v, std::memory_order_relaxed);
            setParamNormalized (apvtsId, v ? 1.0f : 0.0f);
        }
    };

    readFloatGlobal ("mix", dspParams.mix, "dupliphony.global.mix");
    readFloatGlobal ("sensitivity", dspParams.sensitivity, "dupliphony.global.sensitivity");
    readFloatGlobal ("pitchConfidence", dspParams.pitchConfidence, "dupliphony.global.pitch_confidence");
    readFloatGlobal ("inputGain", dspParams.inputGain, "dupliphony.global.input_gain");
    readFloatGlobal ("trackingDepth", dspParams.trackingDepth, "dupliphony.global.tracking_depth");
    readFloatGlobal ("outputTrim", dspParams.outputTrim, "dupliphony.global.output_trim");
    readFloatGlobal ("liveVol", dspParams.liveVol, "dupliphony.global.live_vol");
    readFloatGlobal ("doublerVol", dspParams.doublerVol, "dupliphony.global.doubler_vol");
    readBoolGlobal ("liveMute", dspParams.liveMute, "dupliphony.global.live_mute");
    readBoolGlobal ("doublerMute", dspParams.doublerMute, "dupliphony.global.doubler_mute");
    readBoolGlobal ("abTest", dspParams.abTest, "dupliphony.global.ab_test");
    readBoolGlobal ("deltaDiff", dspParams.deltaDiff, "dupliphony.global.delta_diff");

    if (stateVar.hasProperty ("liveFx"))
    {
        const auto liveFx = stateVar["liveFx"];
        readFxSlotFromVar (liveFx, "inputGate",  dspParams.liveInputGate.amount,  dspParams.liveInputGate.enabled,  dspParams.liveInputGate.p1,  dspParams.liveInputGate.p2,  dspParams.liveInputGate.p3);
        readFxSlotFromVar (liveFx, "tiltEq",     dspParams.liveTiltEq.amount,     dspParams.liveTiltEq.enabled,     dspParams.liveTiltEq.p1,     dspParams.liveTiltEq.p2,     dspParams.liveTiltEq.p3);
        readFxSlotFromVar (liveFx, "compressor", dspParams.liveCompressor.amount, dspParams.liveCompressor.enabled, dspParams.liveCompressor.p1, dspParams.liveCompressor.p2, dspParams.liveCompressor.p3);
        readFxSlotFromVar (liveFx, "saturation", dspParams.liveSaturation.amount, dspParams.liveSaturation.enabled, dspParams.liveSaturation.p1, dspParams.liveSaturation.p2, dspParams.liveSaturation.p3);
        readFxSlotFromVar (liveFx, "delay",      dspParams.liveDelay.amount,      dspParams.liveDelay.enabled,      dspParams.liveDelay.p1,      dspParams.liveDelay.p2,      dspParams.liveDelay.p3);
        readFxSlotFromVar (liveFx, "reverb",     dspParams.liveReverb.amount,     dspParams.liveReverb.enabled,     dspParams.liveReverb.p1,     dspParams.liveReverb.p2,     dspParams.liveReverb.p3);
        readFxSlotFromVar (liveFx, "width",      dspParams.liveWidth.amount,      dspParams.liveWidth.enabled,      dspParams.liveWidth.p1,      dspParams.liveWidth.p2,      dspParams.liveWidth.p3);
    }

    if (stateVar.hasProperty ("doublerFx"))
    {
        const auto dFx = stateVar["doublerFx"];
        readFxSlotFromVar (dFx, "instrumentFx", dspParams.doublerInstrumentFx.amount, dspParams.doublerInstrumentFx.enabled, dspParams.doublerInstrumentFx.p1, dspParams.doublerInstrumentFx.p2, dspParams.doublerInstrumentFx.p3);
        readFxSlotFromVar (dFx, "octaver",      dspParams.doublerOctaver.amount,      dspParams.doublerOctaver.enabled,      dspParams.doublerOctaver.p1,      dspParams.doublerOctaver.p2,      dspParams.doublerOctaver.p3);
        readFxSlotFromVar (dFx, "formant",      dspParams.doublerFormant.amount,      dspParams.doublerFormant.enabled,      dspParams.doublerFormant.p1,      dspParams.doublerFormant.p2,      dspParams.doublerFormant.p3);
        readFxSlotFromVar (dFx, "realism",      dspParams.doublerRealism.amount,      dspParams.doublerRealism.enabled,      dspParams.doublerRealism.p1,      dspParams.doublerRealism.p2,      dspParams.doublerRealism.p3);
        readFxSlotFromVar (dFx, "humanize",     dspParams.doublerHumanize.amount,     dspParams.doublerHumanize.enabled,     dspParams.doublerHumanize.p1,     dspParams.doublerHumanize.p2,     dspParams.doublerHumanize.p3);
        readFxSlotFromVar (dFx, "spread",       dspParams.doublerSpread.amount,       dspParams.doublerSpread.enabled,       dspParams.doublerSpread.p1,       dspParams.doublerSpread.p2,       dspParams.doublerSpread.p3);
        readFxSlotFromVar (dFx, "ducking",      dspParams.doublerDucking.amount,      dspParams.doublerDucking.enabled,      dspParams.doublerDucking.p1,      dspParams.doublerDucking.p2,      dspParams.doublerDucking.p3);
        readFxSlotFromVar (dFx, "novelty",      dspParams.doublerNovelty.amount,      dspParams.doublerNovelty.enabled,      dspParams.doublerNovelty.p1,      dspParams.doublerNovelty.p2,      dspParams.doublerNovelty.p3);
    }
}

juce::String DupliPhonyAudioProcessor::getSerializedUiStateJson() const
{
    const juce::ScopedLock sl (uiStateLock);
    return serializedUiStateJson;
}

DupliPhonyAudioProcessor::TelemetrySnapshot DupliPhonyAudioProcessor::getTelemetrySnapshot() const
{
    const juce::ScopedLock sl (telemetryLock);
    return telemetry;
}

void DupliPhonyAudioProcessor::runPitchTracker()
{
    constexpr int W = 512;
    const int minLag = std::max (16, static_cast<int> (currentSampleRate / 1800.0));
    const int maxLag = std::min (W - 2, static_cast<int> (currentSampleRate / 58.0));

    float energy = 0.0f;
    std::array<float, kTrackBufSize> linear {};
    for (int i = 0; i < kTrackBufSize; ++i)
    {
        const int idx = (trackWritePos + i) & (kTrackBufSize - 1);
        const float s = trackRing[static_cast<size_t> (idx)];
        linear[static_cast<size_t> (i)] = s;
        if (i >= kTrackBufSize - W)
            energy += s * s;
    }

    const float rms = std::sqrt (energy / static_cast<float> (W));
    const float sens = dspParams.sensitivity.load (std::memory_order_relaxed);
    const float minGate = 0.002f + (1.0f - sens) * 0.032f;

    if (rms < minGate)
    {
        trackedConfidence *= 0.72f;
        return;
    }

    // YIN-style difference + cumulative mean normalized difference
    const int base = kTrackBufSize - W;
    float runningSum = 0.0f;
    int bestLag = -1;
    float bestCmnd = 1.0f;

    for (int tau = 1; tau <= maxLag; ++tau)
    {
        float diff = 0.0f;
        for (int j = 0; j < W - tau; j += 2)
        {
            const float d = linear[static_cast<size_t> (base + j)]
                          - linear[static_cast<size_t> (base + j + tau)];
            diff += d * d;
        }
        runningSum += diff;
        const float cmnd = (runningSum > 1e-9f) ? (diff * static_cast<float> (tau) / runningSum) : 1.0f;

        if (tau >= minLag && cmnd < bestCmnd)
        {
            bestCmnd = cmnd;
            bestLag = tau;
            if (cmnd < 0.14f)
                break;
        }
    }

    if (bestLag > 0)
    {
        const float conf = std::clamp (1.0f - bestCmnd, 0.0f, 1.0f);
        trackedConfidence = trackedConfidence * 0.35f + conf * 0.65f;
        if (conf >= 0.25f)
        {
            const float hz = static_cast<float> (currentSampleRate) / static_cast<float> (bestLag);
            trackedFreqHz = std::clamp (hz, 55.0f, 1900.0f);
        }
    }
}

float DupliPhonyAudioProcessor::generateVoiceSample (VoiceTimbre timbre, float phase, float subPhase, float upperPhase,
                                                     float noiseSample, float env, float p1, float p2, float p3,
                                      float brightness, float transient, float cyclesPerSample) noexcept
{
    const float s1 = std::sin (phase);
    // Taper upper partials before Nyquist rather than sampling discontinuous ramps.
    const auto partial = [=] (float n) {
        return std::sin (phase * n) * std::clamp ((0.49f - n * cyclesPerSample) * 12.5f, 0.0f, 1.0f);
    };
    const float s2 = partial (2) * (0.45f + brightness);
    const float s3 = partial (3) * (0.3f + brightness);
    const float s4 = partial (4) * brightness;
    const float saw = 0.67f * s1 + 0.32f * s2 + 0.21f * s3 + 0.15f * s4;
    const float tri = s1 - s3 / 9.0f;
    const float sq = 0.85f * s1 + 0.28f * s3;
    const float sub = std::sin (subPhase);
    const float up = std::sin (upperPhase);

    switch (timbre)
    {
        case VoiceTimbre::Whistle:
            return s1 * 0.78f + s2 * (0.14f + 0.16f * p2) + noiseSample * (0.04f + 0.12f * p1) * env;

        case VoiceTimbre::BowedStrings:
            return (saw * 0.52f + s2 * 0.24f + s3 * 0.16f + tri * 0.18f) * (0.8f + 0.25f * p1)
                 + noiseSample * 0.05f * p2 * env;

        case VoiceTimbre::Brass:
            return fastTanh ((saw * 0.65f + s2 * 0.38f + s3 * 0.28f + s4 * 0.16f) * (1.2f + p2 * 1.4f)) * 0.72f;

        case VoiceTimbre::PluckedGuitar:
            return 0.62f * tri + (0.10f + transient * 0.29f) * s2
                 + transient * (s4 * p2 * 0.24f + noiseSample * 0.045f);
        case VoiceTimbre::Electric:
            return 0.68f * fastTanh ((tri + s3 * (0.14f + transient * 0.35f)) * (1.1f + p2));
        case VoiceTimbre::Reed:
            return 0.64f * s1 + 0.29f * s3 + 0.12f * s2 * env + noiseSample * 0.025f * transient;
        case VoiceTimbre::Bell:
            return 0.57f * s1 + 0.16f * s2 + transient * (0.4f * s4 + 0.13f * partial (7));

        case VoiceTimbre::Bass:
            return fastTanh ((s1 * 0.55f + sub * (0.35f + 0.25f * p2) + saw * (0.22f + 0.28f * p1)) * 1.25f) * 0.78f;

        case VoiceTimbre::KeysMallet:
            return std::sin (phase + s2 * (0.4f + 1.4f * p2 * env)) * 0.72f + up * (0.15f + 0.2f * p3);

        case VoiceTimbre::OrganSynth:
            return (s1 * 0.48f + sub * 0.24f + s2 * 0.26f + s3 * 0.18f + sq * (0.14f * p1)) * 0.72f;

        case VoiceTimbre::VocalChoir:
            return (s1 * 0.58f + s2 * 0.28f + s3 * 0.18f + tri * 0.20f + noiseSample * 0.03f) * 0.76f;

        case VoiceTimbre::NoveltyMeow:
            return fastTanh ((saw * 0.55f + s2 * 0.42f + s3 * 0.26f) * (1.3f + p1)) * 0.65f;

        case VoiceTimbre::NoveltyQuack:
            return fastTanh ((sq * 0.45f + saw * 0.45f + s3 * 0.32f) * (1.5f + p2)) * 0.60f;

        case VoiceTimbre::NoveltySlide:
            return s1 * 0.85f + s2 * 0.15f + noiseSample * 0.04f;

        case VoiceTimbre::NoveltyKazoo:
            return fastTanh ((sq * 0.55f + saw * 0.45f + s4 * 0.35f) * 2.1f) * 0.58f;

        case VoiceTimbre::NoveltyHorn:
            return fastTanh ((saw * 0.50f + sq * 0.35f + s3 * 0.30f + up * 0.28f) * 1.8f) * 0.62f;
    }
    return s1;
}

void DupliPhonyAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    auto event = midiMessages.cbegin();
    const int bank = sampleVoice.load();
    juce::ScopedNoDenormals noDenormals;

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();
    if (numSamples <= 0 || numChannels <= 0)
        return;

    const bool powerOn = dspParams.power.load (std::memory_order_relaxed);
    const bool abTest = dspParams.abTest.load (std::memory_order_relaxed);
    const bool deltaDiff = dspParams.deltaDiff.load (std::memory_order_relaxed);
    const bool polyMode = dspParams.polyMode.load (std::memory_order_relaxed);
    const bool liveMute = dspParams.liveMute.load (std::memory_order_relaxed);
    const bool doublerMute = dspParams.doublerMute.load (std::memory_order_relaxed);

    const float targetMix = dspParams.mix.load (std::memory_order_relaxed);
    const float pitchConfThresh = dspParams.pitchConfidence.load (std::memory_order_relaxed);
    const float trackingDepth = dspParams.trackingDepth.load (std::memory_order_relaxed);

    const float inGainDb = (dspParams.inputGain.load (std::memory_order_relaxed) - 0.5f) * 36.0f;
    const float targetInGain = std::pow (10.0f, inGainDb / 20.0f);
    const float outTrimDb = -18.0f + dspParams.outputTrim.load (std::memory_order_relaxed) * 30.0f;
    const float targetOutTrim = std::pow (10.0f, outTrimDb / 20.0f);

    const float rawLiveVol = dspParams.liveVol.load (std::memory_order_relaxed);
    const float targetLiveVol = (liveMute || rawLiveVol <= 0.004f) ? 0.0f : std::pow (rawLiveVol / 0.78f, 2.0f);
    const float rawDoublerVol = dspParams.doublerVol.load (std::memory_order_relaxed);
    const float targetDoublerVol = (doublerMute || rawDoublerVol <= 0.004f) ? 0.0f : std::pow (rawDoublerVol / 0.78f, 2.0f);

    // Snapshot FX slots once per block
    const bool gateOn = dspParams.liveInputGate.enabled.load (std::memory_order_relaxed);
    const float gateAmt = dspParams.liveInputGate.amount.load (std::memory_order_relaxed);
    const bool tiltOn = dspParams.liveTiltEq.enabled.load (std::memory_order_relaxed);
    const float tiltAmt = dspParams.liveTiltEq.amount.load (std::memory_order_relaxed);
    const bool compOn = dspParams.liveCompressor.enabled.load (std::memory_order_relaxed);
    const float compAmt = dspParams.liveCompressor.amount.load (std::memory_order_relaxed);
    const bool satOn = dspParams.liveSaturation.enabled.load (std::memory_order_relaxed);
    const float satAmt = dspParams.liveSaturation.amount.load (std::memory_order_relaxed);
    const bool delayOn = dspParams.liveDelay.enabled.load (std::memory_order_relaxed);
    const float delayAmt = dspParams.liveDelay.amount.load (std::memory_order_relaxed);
    const float delayP1 = dspParams.liveDelay.p1.load (std::memory_order_relaxed);
    const float delayP2 = dspParams.liveDelay.p2.load (std::memory_order_relaxed);
    const bool revOn = dspParams.liveReverb.enabled.load (std::memory_order_relaxed);
    const float revAmt = dspParams.liveReverb.amount.load (std::memory_order_relaxed);
    const float revP2 = dspParams.liveReverb.p2.load (std::memory_order_relaxed);
    const bool widthOn = dspParams.liveWidth.enabled.load (std::memory_order_relaxed);
    const float widthAmt = dspParams.liveWidth.amount.load (std::memory_order_relaxed);

    const float instP1 = dspParams.doublerInstrumentFx.p1.load (std::memory_order_relaxed);
    const float instP2 = dspParams.doublerInstrumentFx.p2.load (std::memory_order_relaxed);
    const float instP3 = dspParams.doublerInstrumentFx.p3.load (std::memory_order_relaxed);
    const bool octOn = dspParams.doublerOctaver.enabled.load (std::memory_order_relaxed);
    const float octAmt = dspParams.doublerOctaver.amount.load (std::memory_order_relaxed);
    const float octP1 = dspParams.doublerOctaver.p1.load (std::memory_order_relaxed);
    const float octP2 = dspParams.doublerOctaver.p2.load (std::memory_order_relaxed);
    const float octP3 = dspParams.doublerOctaver.p3.load (std::memory_order_relaxed);
    const bool formantOn = dspParams.doublerFormant.enabled.load (std::memory_order_relaxed);
    const float formantAmt = dspParams.doublerFormant.amount.load (std::memory_order_relaxed);
    const float formantP1 = dspParams.doublerFormant.p1.load (std::memory_order_relaxed);
    const float formantP2 = dspParams.doublerFormant.p2.load (std::memory_order_relaxed);
    const bool humanizeOn = dspParams.doublerHumanize.enabled.load (std::memory_order_relaxed);
    const float humanizeAmt = dspParams.doublerHumanize.amount.load (std::memory_order_relaxed);
    const float humanizeP2 = dspParams.doublerHumanize.p2.load (std::memory_order_relaxed);
    const bool spreadOn = dspParams.doublerSpread.enabled.load (std::memory_order_relaxed);
    const float spreadAmt = dspParams.doublerSpread.amount.load (std::memory_order_relaxed);
    const bool duckOn = dspParams.doublerDucking.enabled.load (std::memory_order_relaxed);
    const float duckAmt = dspParams.doublerDucking.amount.load (std::memory_order_relaxed);
    const bool noveltyFxOn = dspParams.doublerNovelty.enabled.load (std::memory_order_relaxed);
    const float noveltyAmt = dspParams.doublerNovelty.amount.load (std::memory_order_relaxed);
    const bool isNoveltyVoice = dspParams.isNoveltyVoice.load (std::memory_order_relaxed);
    const auto timbre = static_cast<VoiceTimbre> (dspParams.voiceTimbre.load (std::memory_order_relaxed));

    const float sr = static_cast<float> (currentSampleRate);
    colour.setTargetValue (dspParams.colour.load (std::memory_order_relaxed));
    driveMix.setTargetValue (satOn ? satAmt : 0.0f);
    const float damping = 1.0f - std::exp (-kTwoPi * 3700.0f / sr);
    const float decay = std::exp (-1.0f / (0.085f * sr));
    const float smoothCoeff = 1.0f - std::exp (-1.0f / (0.012f * sr));
    const float dcR = 1.0f - (kTwoPi * 25.0f / sr);
    const float tiltAlpha = std::clamp (kTwoPi * 950.0f / sr, 0.01f, 0.45f);

    const float humanizeLagMs = humanizeOn ? (4.0f + humanizeAmt * 34.0f) : 0.0f;
    const int humanizeDelaySamples = std::clamp (static_cast<int> (humanizeLagMs * 0.001f * sr),
                                                 1, std::max (1, static_cast<int> (humanizeBufL.size()) - 2));

    const int delaySamples = std::clamp (static_cast<int> ((0.06f + delayP1 * 0.36f) * sr),
                                         1, std::max (1, static_cast<int> (delayBufL.size()) - 2));
    const float delayFb = std::clamp (0.12f + delayP2 * 0.55f, 0.0f, 0.72f);

    const int revTap1 = std::clamp (static_cast<int> (0.0297f * sr), 1, std::max (1, static_cast<int> (reverbBufL.size()) - 2));
    const int revTap2 = std::clamp (static_cast<int> (0.0431f * sr), 1, std::max (1, static_cast<int> (reverbBufR.size()) - 2));
    const float revFb = std::clamp (0.25f + revP2 * 0.52f, 0.0f, 0.78f);

    // Resonant SVF formant coefficients
    const float formantFreq = std::clamp (420.0f + (formantOn ? (formantAmt * 1200.0f + (formantP1 - 0.5f) * 900.0f) : 700.0f),
                                          220.0f, 0.38f * sr);
    const float svfG = std::tan (juce::MathConstants<float>::pi * formantFreq / sr);
    const float svfK = 1.0f / std::clamp (1.2f + (formantOn ? formantP2 * 3.8f : 0.8f), 0.7f, 6.0f);
    const float svfA1 = 1.0f / (1.0f + svfG * (svfG + svfK));
    const float svfA2 = svfG * svfA1;
    const float svfA3 = svfG * svfA2;

    float* chL = buffer.getWritePointer (0);
    float* chR = (numChannels > 1) ? buffer.getWritePointer (1) : nullptr;

    float inSqSum = 0.0f, inPeakBlock = 0.0f;
    float dblSqSum = 0.0f, dblPeakBlock = 0.0f;

    const int step = dspParams.doublerInstrumentFx.enabled.load() ? int (std::round (2 * instP1)) : -1;
    {
        auto v = [this] (int i) { return samplerParams[(size_t) i] != nullptr ? samplerParams[(size_t) i]->load (std::memory_order_relaxed) : 0.0f; };
        SamplerEngine::Settings s;
        s.loopEnabled = v (0) > 0.5f;
        s.loopXfadeMs = v (1);
        s.pitchEnvAttackMs = v (2);
        s.pitchEnvSemitones = v (3);
        s.lpfHz = v (4);
        s.hpfHz = v (5);
        s.peakHz = v (6);
        s.peakDb = v (7);
        s.peakQ = v (8);
        s.stereoWidth = v (9);
        s.masterGain = 1.0f;
        if (samplerParams[0] != nullptr) sampler.setSettings (s);
    }
    if (!powerOn || bank != lastBank) sampler.stop();
    for (int i = 0; i < numSamples; ++i)
    {
        bool retrigger = false;
        while (event != midiMessages.cend() && (*event).samplePosition <= i)
        {
            const auto m = *event++;
            if (m.numBytes < 3) continue;
            const int type = m.data[0] & 0xf0;
            if (type == 0x90 && m.data[2] != 0)
            {
                midiKey = m.data[1];
                midiVelocity = m.data[2];
                midiHz = float (juce::MidiMessage::getMidiNoteInHertz (midiKey));
                retrigger = true;
            }
            else if (((type == 0x80 || type == 0x90) && midiKey == m.data[1])
                     || (type == 0xb0 && (m.data[1] == 120 || m.data[1] == 123)))
                midiKey = -1;
        }
        const float brightness = colour.getNextValue();
        const float drive = driveMix.getNextValue();
        smLiveVol += (targetLiveVol - smLiveVol) * smoothCoeff;
        smDoublerVol += (targetDoublerVol - smDoublerVol) * smoothCoeff;
        smMix += (targetMix - smMix) * smoothCoeff;
        smInputGain += (targetInGain - smInputGain) * smoothCoeff;
        smOutputTrim += (targetOutTrim - smOutputTrim) * smoothCoeff;

        const float rawL = chL[i];
        const float rawR = (chR != nullptr) ? chR[i] : rawL;

        // 1. Input gain + 25 Hz DC blocker
        const float gInL = rawL * smInputGain;
        const float gInR = rawR * smInputGain;
        const float inL = gInL - dcPrevInL + dcR * dcPrevOutL;
        dcPrevInL = gInL;
        dcPrevOutL = inL;
        const float inR = gInR - dcPrevInR + dcR * dcPrevOutR;
        dcPrevInR = gInR;
        dcPrevOutR = inR;

        const float monoIn = 0.5f * (inL + inR);
        const float absIn = std::abs (monoIn);
        inSqSum += monoIn * monoIn;
        inPeakBlock = std::max (inPeakBlock, absIn);

        // 2. PRE-MIX / PRE-MUTE Pitch & Envelope Tracker (never starved by LIVE VOL, LIVE MUTE, or 100% WET MIX)
        trackRing[static_cast<size_t> (trackWritePos)] = monoIn;
        trackWritePos = (trackWritePos + 1) & (kTrackBufSize - 1);
        if (++trackHopCounter >= 128)
        {
            trackHopCounter = 0;
            runPitchTracker();
        }

        const float envAttack = 1.0f - std::exp (-1.0f / (0.008f * sr));
        const float envRelease = 1.0f - std::exp (-1.0f / (0.065f * sr));
        inputEnvelope += (absIn - inputEnvelope) * (absIn > inputEnvelope ? envAttack : envRelease);

        // 3. Live Instrument FX chain
        float liveL = inL;
        float liveR = inR;

        if (powerOn)
        {
            if (gateOn && gateAmt > 0.01f)
            {
                liveGateEnv += (absIn - liveGateEnv) * (absIn > liveGateEnv ? 0.05f : 0.002f);
                const float thresh = 0.002f + gateAmt * 0.065f;
                const float gTarget = (liveGateEnv >= thresh) ? 1.0f : (liveGateEnv / (thresh + 1e-6f));
                liveGateGain += (gTarget - liveGateGain) * 0.02f;
                liveL *= liveGateGain;
                liveR *= liveGateGain;
            }

            if (tiltOn)
            {
                tiltStateL += (liveL - tiltStateL) * tiltAlpha;
                tiltStateR += (liveR - tiltStateR) * tiltAlpha;
                const float tiltGain = (tiltAmt - 0.5f) * 1.2f;
                liveL = liveL + (liveL - tiltStateL) * tiltGain - tiltStateL * tiltGain * 0.5f;
                liveR = liveR + (liveR - tiltStateR) * tiltGain - tiltStateR * tiltGain * 0.5f;
            }

            if (compOn && compAmt > 0.01f)
            {
                const float level = 0.5f * (std::abs (liveL) + std::abs (liveR));
                compEnv += (level - compEnv) * (level > compEnv ? 0.02f : 0.0015f);
                const float cThresh = 0.45f - compAmt * 0.30f;
                const float over = std::max (0.0f, compEnv - cThresh);
                const float cGain = (1.0f / (1.0f + over * (2.0f + compAmt * 6.0f))) * (1.0f + compAmt * 0.35f);
                liveL *= cGain;
                liveR *= cGain;
            }

            if (drive > 0.0f)
            {
                const float drv = 1.0f + drive * 4.5f;
                liveL += drive * (fastTanh (liveL * drv) / std::sqrt (drv) - liveL);
                liveR += drive * (fastTanh (liveR * drv) / std::sqrt (drv) - liveR);
            }

            if (delayOn && delayAmt > 0.01f && ! delayBufL.empty())
            {
                const int bufSz = static_cast<int> (delayBufL.size());
                const int readIdx = (delayWritePos - delaySamples + bufSz) % bufSz;
                const float dL = delayBufL[static_cast<size_t> (readIdx)];
                const float dR = delayBufR[static_cast<size_t> (readIdx)];
                echoL += damping * (dL - echoL);
                echoR += damping * (dR - echoR);
                delayBufL[static_cast<size_t> (delayWritePos)] = liveL + echoR * delayFb;
                delayBufR[static_cast<size_t> (delayWritePos)] = liveR + echoL * delayFb;
                delayWritePos = (delayWritePos + 1) % bufSz;
                liveL += dL * delayAmt * 0.55f;
                liveR += dR * delayAmt * 0.55f;
            }

            if (revOn && revAmt > 0.01f && ! reverbBufL.empty())
            {
                const int rSz = static_cast<int> (reverbBufL.size());
                const int rIdx1 = (reverbWritePos - revTap1 + rSz) % rSz;
                const int rIdx2 = (reverbWritePos - revTap2 + rSz) % rSz;
                const float rL = reverbBufL[static_cast<size_t> (rIdx1)];
                const float rR = reverbBufR[static_cast<size_t> (rIdx2)];
                reverbBufL[static_cast<size_t> (reverbWritePos)] = liveL * 0.5f + rR * revFb;
                reverbBufR[static_cast<size_t> (reverbWritePos)] = liveR * 0.5f + rL * revFb;
                reverbWritePos = (reverbWritePos + 1) % rSz;
                liveL += rL * revAmt * 0.45f;
                liveR += rR * revAmt * 0.45f;
            }

            if (widthOn)
            {
                const float mid = 0.5f * (liveL + liveR);
                const float side = 0.5f * (liveL - liveR) * (0.4f + widthAmt * 1.4f);
                liveL = mid + side;
                liveR = mid - side;
            }
        }

        // 4. Doubler Voice Engine
        float dblL = 0.0f;
        float dblR = 0.0f;

        if (powerOn)
        {
            const float glideRate = 0.002f + trackingDepth * 0.018f;
            smoothedFreqHz += (trackedFreqHz - smoothedFreqHz) * glideRate;

            lfoPhase += kTwoPi * (4.6f + (humanizeOn ? humanizeP2 * 2.5f : 0.0f)) / sr;
            if (lfoPhase >= kTwoPi) lfoPhase -= kTwoPi;

            const float vibCents = (humanizeOn ? (humanizeAmt * 14.0f) : 2.0f)
                                 + (noveltyFxOn ? (noveltyAmt * 28.0f) : 0.0f);
            const float vibRatio = std::pow (2.0f, (std::sin (lfoPhase) * vibCents) / 1200.0f);

            const float octaveRatio = octOn
                ? ((octP1 < 0.33f) ? 0.5f : (octP1 > 0.67f ? 2.0f : 1.0f))
                : 1.0f;

            const bool useMidi = bank >= 0 && midiKey >= 0;
            const float baseFreq = useMidi ? midiHz * octaveRatio * vibRatio : std::clamp (smoothedFreqHz * octaveRatio * vibRatio, 40.0f, 3600.0f);
            const float spreadDetune = spreadOn ? (1.0f + spreadAmt * 0.0085f) : 1.0f;

            oscPhaseL += kTwoPi * (baseFreq / spreadDetune) / sr;
            oscPhaseR += kTwoPi * (baseFreq * spreadDetune) / sr;
            subPhase += kTwoPi * (baseFreq * 0.5f) / sr;
            upperPhase += kTwoPi * (baseFreq * 2.0f) / sr;
            fifthPhase += kTwoPi * (baseFreq * 1.4983f) / sr;

            if (oscPhaseL >= kTwoPi) oscPhaseL -= kTwoPi;
            if (oscPhaseR >= kTwoPi) oscPhaseR -= kTwoPi;
            if (subPhase >= kTwoPi) subPhase -= kTwoPi;
            if (upperPhase >= kTwoPi) upperPhase -= kTwoPi;
            if (fifthPhase >= kTwoPi) fifthPhase -= kTwoPi;

            const bool confLocked = (trackedConfidence >= pitchConfThresh);
            const float targetDblEnv = useMidi ? float (midiVelocity) / 127.0f : confLocked ? std::min (1.0f, inputEnvelope * 3.4f) : 0.0f;
            attack = std::min (1.0f, attack * decay + 0.04f * std::max (0.0f, targetDblEnv - doublerEnvelope));
            doublerEnvelope += (targetDblEnv - doublerEnvelope) * (targetDblEnv > doublerEnvelope ? 0.015f : 0.004f);

            const float noise = nextWhiteNoise (rngState);
            float synthL = 0, synthR = 0;
            if (bank < 0)
            {
                synthL = generateVoiceSample (timbre, oscPhaseL, subPhase, upperPhase, noise, doublerEnvelope, instP1, instP2, instP3,
                                                   brightness, attack, baseFreq * spreadDetune / sr);
                synthR = generateVoiceSample (timbre, oscPhaseR, subPhase, upperPhase, noise, doublerEnvelope, instP1, instP2, instP3,
                                                   brightness, attack, baseFreq * spreadDetune / sr);
            }
            else
            {
                if (targetDblEnv > .003f)
                {
                    const float pitch = 69 + 12 * std::log2 (baseFreq / 440.0f);
                    const int key = std::clamp (int (std::round (pitch)), 0, 127);
                    if (!sampler.playing() || retrigger || bank != lastBank || step != lastStep
                        || (key != lastKey && std::abs (pitch - float (lastKey)) > .65f))
                    {
                        const int velocity = useMidi ? midiVelocity : std::max (1, int (127 * targetDblEnv));
                        sampler.start (bank, key, velocity, step, humanizeOn ? humanizeAmt : 0.f);
                        lastKey = key;
                        lastBank = bank;
                        lastStep = step;
                    }
                    lastSampleHz = baseFreq;
                }
                else if (doublerEnvelope < .001f) sampler.stop();
                sampler.render (lastSampleHz, noveltyFxOn ? 12 * noveltyAmt * attack : 0.f, synthL, synthR);
            }

            // Octaver sub/upper harmonic blend
            if (octOn && octAmt > 0.01f)
            {
                const float octMix = (std::sin (subPhase) * octP2 + std::sin (upperPhase) * octP3) * octAmt * 0.45f;
                synthL = (synthL + octMix) * 0.85f;
                synthR = (synthR + octMix) * 0.85f;
            }

            // Poly mode harmonic enrichment with 1/sqrt(N) anti-clipping scaling
            if (polyMode)
            {
                const float fifthSig = std::sin (fifthPhase) * 0.42f + std::sin (upperPhase) * 0.28f;
                constexpr float invSqrt3 = 0.57735027f;
                synthL = (synthL + fifthSig) * invSqrt3;
                synthR = (synthR + fifthSig) * invSqrt3;
            }

            // Formant SVF resonance shaper
            if (formantOn)
            {
                const float v3L = synthL - formantIc2L;
                const float v1L = svfA1 * formantIc1L + svfA2 * v3L;
                const float v2L = formantIc2L + svfA2 * formantIc1L + svfA3 * v3L;
                formantIc1L = 2.0f * v1L - formantIc1L;
                formantIc2L = 2.0f * v2L - formantIc2L;
                synthL = synthL * 0.55f + (v1L * 1.15f + v2L * 0.45f) * 0.45f;

                const float v3R = synthR - formantIc2R;
                const float v1R = svfA1 * formantIc1R + svfA2 * v3R;
                const float v2R = formantIc2R + svfA2 * formantIc1R + svfA3 * v3R;
                formantIc1R = 2.0f * v1R - formantIc1R;
                formantIc2R = 2.0f * v2R - formantIc2R;
                synthR = synthR * 0.55f + (v1R * 1.15f + v2R * 0.45f) * 0.45f;
            }

            // Envelope + input ducking + novelty safe-cap
            float gainScale = doublerEnvelope;
            if (duckOn && duckAmt > 0.01f)
            {
                duckEnvelope += (absIn - duckEnvelope) * 0.01f;
                gainScale *= 1.0f / (1.0f + duckEnvelope * duckAmt * 7.5f);
            }
            if (isNoveltyVoice)
                gainScale *= 0.7079f; // -3 dB safety ceiling on novelty voices

            synthL *= gainScale;
            synthR *= gainScale;

            // Humanize micro-delay
            if (humanizeOn && ! humanizeBufL.empty())
            {
                const int hSz = static_cast<int> (humanizeBufL.size());
                humanizeBufL[static_cast<size_t> (humanizeWritePos)] = synthL;
                humanizeBufR[static_cast<size_t> (humanizeWritePos)] = synthR;
                const int hReadL = (humanizeWritePos - humanizeDelaySamples + hSz) % hSz;
                const int hReadR = (humanizeWritePos - std::max (1, humanizeDelaySamples - 40) + hSz) % hSz;
                humanizeWritePos = (humanizeWritePos + 1) % hSz;
                dblL = humanizeBufL[static_cast<size_t> (hReadL)];
                dblR = humanizeBufR[static_cast<size_t> (hReadR)];
            }
            else
            {
                dblL = synthL;
                dblR = synthR;
            }
        }

        const float monoDbl = 0.5f * (dblL + dblR);
        dblSqSum += monoDbl * monoDbl;
        dblPeakBlock = std::max (dblPeakBlock, std::abs (monoDbl));

        // Capture downsampled waveforms for the twin vacuum tubes
        if (++waveDecimCounter >= 4)
        {
            waveDecimCounter = 0;
            inputWaveCapture[static_cast<size_t> (waveWriteIdx)] = std::clamp (monoIn * 2.2f, -1.0f, 1.0f);
            doublerWaveCapture[static_cast<size_t> (waveWriteIdx)] = std::clamp (monoDbl * 2.2f, -1.0f, 1.0f);
            waveWriteIdx = (waveWriteIdx + 1) % kWaveformPoints;
        }

        // 5. Independent LIVE VOL & DOUBLER VOL + Equal-Power MIX + A/B TEST / DELTA DIFF
        float outL = rawL;
        float outR = rawR;

        if (powerOn && ! abTest)
        {
            const float busLiveL = liveL * smLiveVol;
            const float busLiveR = liveR * smLiveVol;
            const float busDblL = dblL * smDoublerVol;
            const float busDblR = dblR * smDoublerVol;

            const float dryGain = (smMix >= 0.995f) ? 0.0f : std::cos (smMix * kHalfPi);
            const float wetGain = std::sin (smMix * kHalfPi);

            if (deltaDiff)
            {
                outL = (busDblL * wetGain) - (busLiveL * dryGain);
                outR = (busDblR * wetGain) - (busLiveR * dryGain);
            }
            else
            {
                outL = (busLiveL * dryGain) + (busDblL * wetGain);
                outR = (busDblR * wetGain) + (busLiveR * dryGain);
            }

            // 6. Output Trim + Soft-Knee + Brickwall Peak Limiter (-1.0 dBFS ceiling)
            outL *= smOutputTrim;
            outR *= smOutputTrim;

            constexpr float ceiling = 0.89125f; // -1.0 dBFS
            const float peakNow = std::max (std::abs (outL), std::abs (outR));
            const float desiredGain = (peakNow > ceiling) ? (ceiling / peakNow) : 1.0f;
            const float limCoeff = (desiredGain < limiterGain)
                ? (1.0f - std::exp (-1.0f / (0.0015f * sr)))
                : (1.0f - std::exp (-1.0f / (0.085f * sr)));
            limiterGain += (desiredGain - limiterGain) * limCoeff;

            // 5 Hz master DC block after the soft-knee tanh: the saturator itself makes
            // DC (odd-order products such as f + f - 2f), so blocking before it leaves
            // that offset in the output. The hard clamp stays the very last stage.
            outL = std::clamp (outDcL.process (fastTanh (outL * limiterGain * 1.02f) * ceiling), -ceiling, ceiling);
            outR = std::clamp (outDcR.process (fastTanh (outR * limiterGain * 1.02f) * ceiling), -ceiling, ceiling);
        }

        chL[i] = outL;
        if (chR != nullptr)
            chR[i] = outR;
    }

    midiMessages.clear();

    // Publish telemetry snapshot for the WebView UI (try-lock so audio thread never blocks)
    if (telemetryLock.tryEnter())
    {
        const float invN = 1.0f / static_cast<float> (numSamples);
        telemetry.inputRms = std::sqrt (inSqSum * invN);
        telemetry.inputPeak = inPeakBlock;
        telemetry.doublerRms = std::sqrt (dblSqSum * invN);
        telemetry.doublerPeak = dblPeakBlock;
        telemetry.detectedHz = trackedFreqHz;
        telemetry.confidence = trackedConfidence;
        telemetry.latencyMs = dspParams.precisionLatency.load (std::memory_order_relaxed) ? 18.4f : 4.2f;
        telemetry.humanizeLagMs = humanizeLagMs;
        telemetry.activeVoiceHue = dspParams.voiceHueDeg.load (std::memory_order_relaxed);
        telemetry.dryMutedInMix = (targetMix >= 0.995f) || liveMute;
        telemetry.isNoveltyActive = isNoveltyVoice;

        for (int k = 0; k < kWaveformPoints; ++k)
        {
            const int idx = (waveWriteIdx + k) % kWaveformPoints;
            telemetry.inputWaveform[static_cast<size_t> (k)] = inputWaveCapture[static_cast<size_t> (idx)];
            telemetry.doublerWaveform[static_cast<size_t> (k)] = doublerWaveCapture[static_cast<size_t> (idx)];
        }
        telemetryLock.exit();
    }
}

bool DupliPhonyAudioProcessor::hasEditor() const { return true; }

juce::AudioProcessorEditor* DupliPhonyAudioProcessor::createEditor()
{
    return new DupliPhonyAudioProcessorEditor (*this);
}

void DupliPhonyAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    juce::ValueTree root ("DupliPhonyState");
    root.addChild (apvts.copyState(), -1, nullptr);

    {
        const juce::ScopedLock sl (uiStateLock);
        root.setProperty ("uiStateJson", serializedUiStateJson, nullptr);
    }

    if (const auto xml = root.createXml())
        copyXmlToBinary (*xml, destData);
}

void DupliPhonyAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (const auto xml = getXmlFromBinary (data, sizeInBytes))
    {
        const auto root = juce::ValueTree::fromXml (*xml);
        if (! root.isValid())
            return;

        if (const auto apvtsTree = root.getChildWithName (apvts.state.getType()); apvtsTree.isValid())
            apvts.replaceState (apvtsTree);

        const auto jsonStr = root.getProperty ("uiStateJson").toString();
        if (jsonStr.isNotEmpty())
        {
            const auto parsed = juce::JSON::parse (jsonStr);
            if (parsed.isObject())
            {
                applyUiStateFromVar (parsed);
                hostStateRevision.fetch_add (1, std::memory_order_relaxed);
            }
        }
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new DupliPhonyAudioProcessor();
}
