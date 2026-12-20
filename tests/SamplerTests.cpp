#include "../Source/PluginProcessor.h"
#include <iostream>
#include <stdexcept>

static void check(bool ok, const char* label)
{
    if (!ok) throw std::runtime_error(label);
}

static int piano(SamplerEngine &engine, int id)
{
    for (int step = -1; step < 3; ++step)
        for (int velocity : {1, 48, 49, 95, 96, 127})
        {
            const auto *z = engine.select(id, 60, velocity, step, 0);
            check(z && z->step == step && z->low <= velocity && velocity <= z->high, "MODEL/layer");
            check(z->pitched && std::abs(z->root - 60) < .06 && bool(z->end) == (step < 0 || velocity < 96),
                  "root/loop");
            for (int note : {55, 67})
            {
                check(engine.select(id, note, velocity, step, 0) == z &&
                          engine.start(id, note, velocity, step, 0),
                      "C4 fallback");
                float l, r;
                auto hz = float(juce::MidiMessage::getMidiNoteInHertz(note));
                double re = 0, im = 0, energy = 0;
                for (int i = 0; i < 24000; ++i)
                {
                    engine.render(hz, 0, l, r);
                    if (i < 384)
                        check(l == z->audio.getSample(0, i), "attack");
                    if (i < 4800)
                        continue;
                    auto angle = juce::MathConstants<double>::twoPi * hz * i / 48000;
                    re += l * std::cos(angle);
                    im += l * std::sin(angle);
                    energy += l * l;
                }
                check(energy > .1 && 2 * (re * re + im * im) > .3 * 19200 * energy, "missing-note pitch");
            }
        }
    std::cout << "PASS C4 anchor + Grand/Tine/Clav x 3 layers; G3/G4 fallback and attacks\n";

    DupliPhonyAudioProcessor plugin;
    for (auto mode : {"mono", "poly"})
    {
        plugin.prepareToPlay(48000, 256);
        auto state = juce::JSON::parse(
            R"({"power":true,"voiceId":"piano_electric_piano","mix":1,"liveMute":true,"doublerVol":1,"outputTrim":1})");
        state.getDynamicObject()->setProperty("mode", mode);
        plugin.applyUiStateFromVar(state);
        juce::AudioBuffer<float> audio(2, 256);
        juce::MidiBuffer midi;
        float peak = 0;
        for (int b = 0; b < 450; ++b)
        {
            audio.clear();
            if (b == 100)
                midi.addEvent(juce::MidiMessage::noteOn(1, 60, 1.f), 0);
            plugin.processBlock(audio, midi);
            for (int ch = 0; ch < 2; ++ch)
                for (int i = 0; i < 256; ++i)
                {
                    auto sample = audio.getSample(ch, i);
                    check(std::isfinite(sample), "nonfinite piano");
                    peak = std::max(peak, std::abs(sample));
                }
        }
        std::cout << mode << " peak " << peak << " (" << 20 * std::log10(peak) << " dBFS)" << std::endl;
        check(peak > .1f && peak <= .891251f, "piano limiter");
        plugin.releaseResources();
    }
    plugin.prepareToPlay(48000, 256);
    plugin.applyUiStateFromVar(juce::JSON::parse(
        R"({"power":true,"voiceId":"piano_electric_piano","liveMute":false,"mix":0.5,"liveVol":1,"mode":"poly"})"));
    juce::MidiBuffer midi;
    juce::AudioBuffer<float> audio(2, 256);
    double dc = 0;
    float initial = 0;
    for (int b = 0; b < 800; ++b)
    {
        if (b == 150)
            midi.addEvent(juce::MidiMessage::noteOn(1, 60, .55f), 0);
        for (int ch = 0; ch < 2; ++ch)
            std::fill_n(audio.getWritePointer(ch), 256, b >= 200 ? .2f : 0.f);
        plugin.processBlock(audio, midi);
        if (b >= 200 && b < 220)
            initial = std::max(initial, audio.getMagnitude(0, 256));
        if (b >= 425)
            for (int i = 0; i < 256; ++i)
                dc += audio.getSample(0, i) / 96000.;
    }
    std::cout << "DC step peak=" << initial << " settled mean=" << dc << std::endl;
    check(initial>.1f && std::abs(dc)<.001,"piano DC rejection");
    plugin.releaseResources();
    return 0;
}

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI init;
    SamplerEngine engine;
    check(engine.load(juce::File(juce::SystemStats::getEnvironmentVariable("DUPLIPHONY_SAMPLE_MAP", {}))), "load bank");
    engine.prepare(48000);
    const int keys = engine.voice("piano_electric_piano");
    if (argc == 2 && juce::String(argv[1]) == "--piano")
    {
        check(keys >= 0, "populated piano missing");
        return piano(engine,keys);
    }
    const int guitar = engine.voice("electric_guitar"), anchor = engine.voice("whistle"), dog = engine.voice("dog_bark");
    check(guitar >= 0 && anchor >= 0 && dog >= 0 && engine.voice("missing") == -1, "voice IDs");
    for (int velocity : {1,48,49,95,96,127})
    {
        auto* z = engine.select(guitar,69,velocity,0,0);
        check(z && z->low <= velocity && z->high >= velocity && z->step == 0, "velocity boundary");
    }
    check(engine.select(guitar,69,70,1,0)->step == 1, "articulation");
    check(engine.select(guitar,74,70,0,0)->root > 73, "nearest root");
    check(engine.select(guitar,69,70,0,0) != engine.select(guitar,69,70,0,1), "round robin");
    std::cout << "PASS zones, velocity boundaries, articulation, nearest root and round robin\n";
    float l = 0, r = 0;
    for (int note = 45; note <= 93; ++note)
    {
        check(engine.start(anchor,note,100,1,0), "single anchor");
        const auto hz = float(juce::MidiMessage::getMidiNoteInHertz(note));
        double sum = 0, re = 0, im = 0;
        const auto* z = engine.select(anchor,note,100,1,0);
        for (int i = 0; i < 48000; ++i)
        {
            engine.render(hz,0,l,r);
            if (i < 384) check(std::abs(l-z->audio.getSample(0,i)) < 1e-5f, "transient");
            if (i < 24000) continue;
            const double angle = juce::MathConstants<double>::twoPi*hz*i/48000.;
            re += l*std::cos(angle);
            im += l*std::sin(angle);
            sum += l*l;
        }
        const double fraction = 2*(re*re+im*im)/(24000*sum);
        std::cout << note << ':' << fraction << ' ' << std::flush;
        check(sum > 10 && fraction > .55, "target fundamental after looping");
    }
    std::cout << "\nPASS four chromatic octaves from one anchor, attack and loop\n";
    engine.prepare(48000);
    engine.start(anchor,69,80,1,1);
    engine.render(440,0,l,r);
    for (int i=0; i<200; ++i) engine.render(440,0,l,r);
    const float first = l;
    engine.start(anchor,69,80,1,1);
    for (int i=0; i<=200; ++i) engine.render(440,0,l,r);
    check(std::abs(first-l)>1e-5f,"single-take humanization");
    std::cout << "PASS single-take variation\n";
    float peak = 0;
    for (int velocity : {70,110})
    {
        engine.start(dog,69,velocity,0,0);
        float late = 0;
        for (int i=0; i<48000; ++i)
        {
            engine.render(440,90,l,r);
            peak = std::max(peak,std::abs(l));
            if (i>36000) late += l*l;
        }
        check(velocity == 70 ? late > 1 : late < 1e-10f,"novelty loop/one-shot");
    }
    check(peak > .1f && peak <= .68f,"novelty gain");
    std::cout << "PASS novelty loop, one-shot and cap; peak=" << peak << '\n';
    DupliPhonyAudioProcessor plugin;
    plugin.prepareToPlay(48000,256);
    plugin.applyUiStateFromVar(juce::JSON::parse(R"({"power":true,"voiceId":"whistle","mix":1,"liveMute":true,"doublerVol":1,"outputTrim":1,"mode":"poly"})"));
    juce::AudioBuffer<float> audio(2,256);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1,69,1.f),0);
    peak = 0;
    for (int b=0; b<180; ++b)
    {
        audio.clear();
        plugin.processBlock(audio,midi);
        check(midi.isEmpty(),"unexpected MIDI out");
        for (int ch=0; ch<2; ++ch)
            for (int i=0; i<256; ++i)
            {
                const float sample = audio.getSample(ch,i);
                check(std::isfinite(sample),"nonfinite output");
                peak = std::max(peak,std::abs(sample));
            }
    }
    std::cout << "Sampler active, processor peak=" << peak << " (" << 20*std::log10(peak) << " dBFS)\n" << std::flush;
    check(peak > .1f && peak <= .891251f,"active sampler/limiter");
    plugin.releaseResources();
    plugin.prepareToPlay(48000,256);
    plugin.applyUiStateFromVar(juce::JSON::parse(R"({"voiceId":"whistle","mode":"mono","mix":1,"pitchConfidence":0.2})"));
    float tracked = 0;
    for (int b=0; b<160; ++b)
    {
        for (int i=0; i<256; ++i)
            for (int c=0; c<2; ++c)
                audio.setSample(c,i,.3f*std::sin(float(b*256+i)*440.f*juce::MathConstants<float>::twoPi/48000));
        plugin.processBlock(audio,midi);
        if (b>120) tracked = std::max(tracked,audio.getMagnitude(0,256));
    }
    std::cout << "Tracked wet-only peak=" << tracked << std::endl;
    check(tracked > .01f && tracked < 1,"tracker path");
    plugin.releaseResources();
}
