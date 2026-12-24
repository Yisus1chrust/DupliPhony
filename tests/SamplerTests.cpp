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
                        check(std::abs(l - z->audio.getSample(0, i)) < 1e-6f, "attack");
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

static void playBank(SamplerEngine& engine, const juce::File& folder, const juce::File& manifest)
{
    const auto catalog = juce::JSON::parse(manifest);
    auto* voices = catalog["voices"].getArray();
    check(voices && voices->size() == 50, "catalog");
    for (const auto& v : *voices)
    {
        auto name = v["id"].toString();
        auto map = folder.getChildFile(name).getChildFile("sample_map.json");
        check(engine.load(map), "individual map");
        int id = engine.voice(name), root = v["anchorMidi"];
        check(id >= 0, "voice");
        for (const auto& slot : *v["slots"].getArray())
        {
            int step = slot["step"], low = slot["velocity"][0], high = slot["velocity"][1];
            auto* z = engine.select(id, root, low, step, 0);
            check(z && z->low == low && z->high == high && z->step == step && z->pitched &&
                  std::abs(z->root-root) < .06 && bool(z->end) == bool(slot["loop"]) &&
                  z->novelty == (v["category"].toString() == "funny"), "slot mapping");
            for (int note : {root-5, root+7})
            {
                check(engine.select(id,note,high,step,0) == z && engine.start(id,note,high,step,0), "fallback");
                float l, r;
                double energy = 0;
                const float hz = float(juce::MidiMessage::getMidiNoteInHertz(note));
                for (int i=0; i<12000; ++i)
                {
                    engine.render(hz,0,l,r);
                    check(std::isfinite(l) && std::isfinite(r) && std::abs(l) <= z->cap+.00001f,"render/cap");
                    if (i >= 960) energy += l*l;
                }
                check(energy > .01,"silent fallback");
            }
        }
        std::cout << "PASS " << name << " / " << v["inspector"].toString() << " / " << v["selector"].toString() << std::endl;
    }
}

static void fullProcessor(const juce::File& manifest)
{
    DupliPhonyAudioProcessor plugin;
    auto catalog = juce::JSON::parse(manifest);
    juce::AudioBuffer<float> audio(2,256);
    juce::MidiBuffer midi;
    float peak = 0;
    auto state = juce::JSON::parse(R"({"power":true,"mode":"poly","mix":1,"liveMute":true,"doublerVol":1,"outputTrim":1})");
    for (const auto& v : *catalog["voices"].getArray())
    {
        plugin.prepareToPlay(48000,256);
        state.getDynamicObject()->setProperty("voiceId", v["id"]);
        plugin.applyUiStateFromVar(state);
        float local = 0;
        for (int b=0; b<140; ++b)
        {
            audio.clear();
            if (b == 80)
                for (int n : {0,4,7,12})
                    midi.addEvent(juce::MidiMessage::noteOn(1,int(v["anchorMidi"])+n,1.f),0);
            plugin.processBlock(audio,midi);
            for (int c=0; c<2; ++c)
                for (int i=0; i<256; ++i)
                {
                    float x = audio.getSample(c,i);
                    check(std::isfinite(x) && std::abs(x)<=.891251f,"full bank limiter");
                    if (b>=80) local = std::max(local,std::abs(x));
                }
        }
        check(local>.001f,"silent processor");
        peak = std::max(peak,local);
        plugin.releaseResources();
    }
    std::cout << "Full bank 50 chords peak=" << peak << " (" << 20*std::log10(peak) << " dBFS)" << std::endl;
}

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI init;
    SamplerEngine engine;
    // --family <bankDir> [moduleFile]: per-family recorded bank (bank/<voice>/sample_map.json).
    if (argc >= 3 && juce::String(argv[1]) == "--family")
    {
        const juce::File bankDir(argv[2]);
        if (argc >= 4)
        {
            check(engine.loadInstalled(juce::File(argv[3])), "bundle bank resolution");
            std::cout << "Resolved bank from module: " << engine.source() << std::endl;
        }
        else
            check(engine.loadFamilyBank(bankDir), "family bank load");
        engine.prepare(48000);   // host rate differs from the 44.1 kHz recordings
        int voices = 0, zonesChecked = 0;
        for (const auto& dir : bankDir.findChildFiles(juce::File::findDirectories, false))
        {
            const auto map = juce::JSON::parse(dir.getChildFile("sample_map.json"));
            const int id = engine.voice(dir.getFileName());
            check(id >= 0, "family voice missing");
            ++voices;
            for (const auto& zv : *map["zones"].getArray())
            {
                const int lo = zv["loNote"], hi = zv["hiNote"], root = zv["rootNote"];
                for (int note = lo; note <= hi; ++note)
                {
                    const auto* z = engine.select(id, note, 100, 0, 0);
                    check(z && int(std::round(z->root)) == root && z->loNote == lo && z->hiNote == hi
                          && note >= z->loNote && note <= z->hiNote, "zone for note");
                }
                check(engine.start(id, root, 100, 0, 0), "start zone");
                double energy = 0;
                const float hz = 440.f * std::exp2((root - 69) / 12.f);
                for (int i = 0; i < 9600; ++i)
                {
                    float l, r;
                    engine.render(hz, 0, l, r);
                    check(std::isfinite(l) && std::isfinite(r) && std::abs(l) <= 1.0001f, "family render");
                    energy += l * l + r * r;
                }
                check(energy > 1e-4, "silent family zone");
                ++zonesChecked;
            }
        }
        check(voices == 50 && zonesChecked == 500, "50 voices x 10 zones");
        std::cout << "Family bank OK: " << voices << " voices, " << zonesChecked << " zones" << std::endl;
        return 0;
    }
    check(engine.load(juce::File(juce::SystemStats::getEnvironmentVariable("DUPLIPHONY_SAMPLE_MAP", {}))), "load bank");
    engine.prepare(48000);
    if (argc == 4 && juce::String(argv[1]) == "--bank")
    {
        const juce::File manifest(argv[3]);
        check(engine.voice("whistle") >= 0 && engine.voice("vinyl_pop_radio_beep") >= 0, "combined bank");
        playBank(engine,juce::File(argv[2]),manifest);
        fullProcessor(manifest);
        return 0;
    }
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
