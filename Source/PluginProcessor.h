#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>

#include "../native/SamplerEngine.h"
#include <array>
#include <atomic>
#include <cstdint>
#include <vector>

class DupliPhonyAudioProcessor final : public juce::AudioProcessor
{
public:
    static constexpr int kWaveformPoints = 256;

    struct TelemetrySnapshot
    {
        float inputRms = 0.0f;
        float inputPeak = 0.0f;
        float doublerRms = 0.0f;
        float doublerPeak = 0.0f;
        float detectedHz = 0.0f;
        float confidence = 0.0f;
        float latencyMs = 4.2f;
        float humanizeLagMs = 12.0f;
        float activeVoiceHue = 186.0f;
        bool dryMutedInMix = false;
        bool isNoveltyActive = false;
        std::array<float, kWaveformPoints> inputWaveform {};
        std::array<float, kWaveformPoints> doublerWaveform {};
    };

    DupliPhonyAudioProcessor();
    ~DupliPhonyAudioProcessor() override;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

   #ifndef JucePlugin_PreferredChannelConfigurations
    bool isBusesLayoutSupported (const BusesLayout& layouts) const override;
   #endif

    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override;

    const juce::String getName() const override;
    bool acceptsMidi() const override;
    bool producesMidi() const override;
    bool isMidiEffect() const override;
    double getTailLengthSeconds() const override;

    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram (int index) override;
    const juce::String getProgramName (int index) override;
    void changeProgramName (int index, const juce::String& newName) override;

    void getStateInformation (juce::MemoryBlock& destData) override;
    void setStateInformation (const void* data, int sizeInBytes) override;

    // WebView UI synchronization API
    void applyUiStateFromVar (const juce::var& stateVar);
    juce::String getSerializedUiStateJson() const;
    uint64_t getHostStateRevision() const noexcept { return hostStateRevision.load (std::memory_order_relaxed); }
    TelemetrySnapshot getTelemetrySnapshot() const;

    juce::AudioProcessorValueTreeState& getApvts() noexcept { return apvts; }

private:
    enum class VoiceTimbre : int
    {
        Whistle = 0,
        BowedStrings,
        Brass,
        PluckedGuitar,
        Bass,
        KeysMallet, Reed, Electric, Bell,
        OrganSynth,
        VocalChoir,
        NoveltyMeow,
        NoveltyQuack,
        NoveltySlide,
        NoveltyKazoo,
        NoveltyHorn
    };

    struct FxSlotParams
    {
        std::atomic<float> amount { 0.4f };
        std::atomic<bool> enabled { true };
        std::atomic<float> p1 { 0.5f };
        std::atomic<float> p2 { 0.5f };
        std::atomic<float> p3 { 0.5f };
    };

    struct DspParams
    {
        std::atomic<bool> power { true };
        std::atomic<bool> polyMode { false };
        std::atomic<bool> precisionLatency { false };
        std::atomic<float> mix { 0.56f };
        std::atomic<float> sensitivity { 0.62f };
        std::atomic<float> pitchConfidence { 0.42f };
        std::atomic<float> inputGain { 0.58f };
        std::atomic<float> trackingDepth { 0.72f };
        std::atomic<float> outputTrim { 0.68f };
        std::atomic<float> liveVol { 0.78f };
        std::atomic<float> doublerVol { 0.78f };
        std::atomic<bool> liveMute { false };
        std::atomic<bool> doublerMute { false };
        std::atomic<bool> abTest { false };
        std::atomic<bool> deltaDiff { false };
        std::atomic<float> colour { 0.5f };
        std::atomic<int> voiceTimbre { static_cast<int> (VoiceTimbre::Whistle) };
        std::atomic<bool> isNoveltyVoice { false };
        std::atomic<float> voiceHueDeg { 186.0f };

        // Live FX slots
        FxSlotParams liveInputGate;
        FxSlotParams liveTiltEq;
        FxSlotParams liveCompressor;
        FxSlotParams liveSaturation;
        FxSlotParams liveDelay;
        FxSlotParams liveReverb;
        FxSlotParams liveWidth;

        // Doubler FX slots
        FxSlotParams doublerInstrumentFx;
        FxSlotParams doublerOctaver;
        FxSlotParams doublerFormant;
        FxSlotParams doublerRealism;
        FxSlotParams doublerHumanize;
        FxSlotParams doublerSpread;
        FxSlotParams doublerDucking;
        FxSlotParams doublerNovelty;
    };

    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    void updateVoiceClassification (const juce::String& voiceId);
    void runPitchTracker();
    static float generateVoiceSample (VoiceTimbre timbre, float phase, float subPhase, float upperPhase,
                                      float noiseSample, float env, float p1, float p2, float p3,
                                      float brightness, float transient, float cyclesPerSample) noexcept;

    juce::AudioProcessorValueTreeState apvts;
    DspParams dspParams;

    mutable juce::CriticalSection uiStateLock;
    juce::String serializedUiStateJson;
    std::atomic<uint64_t> hostStateRevision { 0 };

    mutable juce::CriticalSection telemetryLock;
    TelemetrySnapshot telemetry;

    // DSP runtime state (audio thread only)
    double currentSampleRate = 44100.0;

    // DC blockers (L/R)
    float dcPrevInL = 0.0f, dcPrevOutL = 0.0f;
    float dcPrevInR = 0.0f, dcPrevOutR = 0.0f;
    DcBlocker outDcL, outDcR;

    // Live FX state
    float liveGateEnv = 0.0f;
    float liveGateGain = 1.0f;
    float tiltStateL = 0.0f, tiltStateR = 0.0f;
    float compEnv = 0.0f;
    std::vector<float> delayBufL;
    std::vector<float> delayBufR;
    int delayWritePos = 0;
    std::vector<float> reverbBufL;
    std::vector<float> reverbBufR;
    int reverbWritePos = 0;

    // Humanize pre-delay ring buffer (L/R)
    std::vector<float> humanizeBufL;
    std::vector<float> humanizeBufR;
    int humanizeWritePos = 0;

    // Pitch & envelope tracker ring buffer
    static constexpr int kTrackBufSize = 1024;
    std::array<float, kTrackBufSize> trackRing {};
    int trackWritePos = 0;
    int trackHopCounter = 0;
    float trackedFreqHz = 220.0f;
    float smoothedFreqHz = 220.0f;
    float trackedConfidence = 0.0f;
    float inputEnvelope = 0.0f;
    float doublerEnvelope = 0.0f;
    float duckEnvelope = 0.0f;

    // Synthesis phases & SVF formant filter (L/R)
    SamplerEngine sampler;
    std::array<std::atomic<float>*, 10> samplerParams {};
    std::atomic<int> sampleVoice { -1 };
    int midiKey = -1, midiVelocity = 0, lastKey = -1, lastBank = -1, lastStep = -1;
    float midiHz = 0, lastSampleHz = 440;
    float oscPhaseL = 0.0f;
    float oscPhaseR = 0.0f;
    float subPhase = 0.0f;
    float upperPhase = 0.0f;
    float fifthPhase = 0.0f;
    float lfoPhase = 0.0f;
    float formantIc1L = 0.0f, formantIc2L = 0.0f;
    float formantIc1R = 0.0f, formantIc2R = 0.0f;
    uint32_t rngState = 0x12345678u;

    // Smoothed bus gains & brickwall limiter envelope
    juce::SmoothedValue<float> colour, driveMix;
    float echoL = 0, echoR = 0, attack = 0;
    float smLiveVol = 0.78f;
    float smDoublerVol = 0.78f;
    float smMix = 0.56f;
    float smInputGain = 1.0f;
    float smOutputTrim = 1.0f;
    float limiterGain = 1.0f;

    // Waveform capture decimation buffers
    std::array<float, kWaveformPoints> inputWaveCapture {};
    std::array<float, kWaveformPoints> doublerWaveCapture {};
    int waveWriteIdx = 0;
    int waveDecimCounter = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (DupliPhonyAudioProcessor)
};
