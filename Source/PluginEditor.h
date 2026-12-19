#pragma once

#include "PluginProcessor.h"

#include <juce_gui_extra/juce_gui_extra.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

class DupliPhonyAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                            private juce::Timer
{
public:
    explicit DupliPhonyAudioProcessorEditor (DupliPhonyAudioProcessor& processor);
    ~DupliPhonyAudioProcessorEditor() override;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    void timerCallback() override;
    void loadEmbeddedWebAssets();
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url) const;
    static juce::String getMimeTypeForPath (const juce::String& path);
    void pushSavedStateToUi();

    DupliPhonyAudioProcessor& processorRef;
    std::unordered_map<std::string, std::vector<std::byte>> embeddedAssets;
    std::unique_ptr<juce::WebBrowserComponent> webView;

    bool uiReady = false;
    uint64_t lastSyncedRevision = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (DupliPhonyAudioProcessorEditor)
};
