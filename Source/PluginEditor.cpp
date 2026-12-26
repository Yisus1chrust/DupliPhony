#include "PluginEditor.h"
#include "DupliPhonyWebUI.h"

#include <cstring>

DupliPhonyAudioProcessorEditor::DupliPhonyAudioProcessorEditor (DupliPhonyAudioProcessor& processor)
    : AudioProcessorEditor (&processor),
      processorRef (processor)
{
    // First-frame render (AU / GarageBand): paint the existing dark background
    // ourselves before the webview has loaded, instead of waiting for a host resize.
    setOpaque (true);
    loadEmbeddedWebAssets();

    auto options = juce::WebBrowserComponent::Options {}
        .withNativeIntegrationEnabled()
        .withResourceProvider ([this] (const juce::String& url)
        {
            return getResource (url);
        })
        .withEventListener ("dupliphony:syncStateFromUI", [this] (const juce::var& payload)
        {
            processorRef.applyUiStateFromVar (payload);
        })
        .withEventListener ("dupliphony:uiReady", [this] (const juce::var&)
        {
            uiReady = true;
            pushSavedStateToUi();
        });

   #if JUCE_WINDOWS
    options = options
        .withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
        .withWinWebView2Options (
            juce::WebBrowserComponent::Options::WinWebView2 {}
                .withBackgroundColour (juce::Colour (0xff11100e))
                .withUserDataFolder (
                    juce::File::getSpecialLocation (juce::File::SpecialLocationType::tempDirectory)
                        .getChildFile ("ModularSoundTechnologies_DupliPhony_WebView2")));
   #endif

    webView = std::make_unique<juce::WebBrowserComponent> (options);
    webView->setOpaque (true);
    addAndMakeVisible (*webView);
    webView->goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    setResizable (true, true);
    setResizeLimits (860, 445, 2400, 1242);
    if (auto* constrainer = getConstrainer())
        constrainer->setFixedAspectRatio (1280.0 / 662.0);
    setSize (1280, 662);
    setVisible (true);
    resized();
    repaint();

    startTimerHz (30);
}

DupliPhonyAudioProcessorEditor::~DupliPhonyAudioProcessorEditor()
{
    stopTimer();
}

void DupliPhonyAudioProcessorEditor::paint (juce::Graphics& g)
{
    g.fillAll (juce::Colour (0xff11100e));
}

void DupliPhonyAudioProcessorEditor::resized()
{
    setVisible (true);
    if (webView != nullptr)
    {
        webView->setBounds (getLocalBounds());
        webView->setVisible (true);
    }
    repaint();
}

void DupliPhonyAudioProcessorEditor::loadEmbeddedWebAssets()
{
    juce::MemoryInputStream zipStream (DupliPhonyWebUI::web_ui_zip,
                                       static_cast<size_t> (DupliPhonyWebUI::web_ui_zipSize),
                                       false);
    juce::ZipFile zip (zipStream);

    for (int i = 0; i < zip.getNumEntries(); ++i)
    {
        const auto* entry = zip.getEntry (i);
        if (entry == nullptr || entry->filename.endsWithChar ('/'))
            continue;

        if (auto entryStream = std::unique_ptr<juce::InputStream> (zip.createStreamForEntry (i)))
        {
            juce::MemoryBlock mb;
            entryStream->readIntoMemoryBlock (mb);

            std::vector<std::byte> bytes (mb.getSize());
            if (! bytes.empty())
                std::memcpy (bytes.data(), mb.getData(), bytes.size());

            const auto normalizedKey = entry->filename
                .replaceCharacter ('\\', '/')
                .trimCharactersAtStart ("/")
                .toStdString();

            embeddedAssets.emplace (normalizedKey, std::move (bytes));
        }
    }
}

juce::String DupliPhonyAudioProcessorEditor::getMimeTypeForPath (const juce::String& path)
{
    const auto lower = path.toLowerCase();
    if (lower.endsWith (".html") || lower.endsWith (".htm")) return "text/html; charset=utf-8";
    if (lower.endsWith (".js") || lower.endsWith (".mjs"))   return "text/javascript; charset=utf-8";
    if (lower.endsWith (".css"))                             return "text/css; charset=utf-8";
    if (lower.endsWith (".svg"))                             return "image/svg+xml";
    if (lower.endsWith (".png"))                             return "image/png";
    if (lower.endsWith (".jpg") || lower.endsWith (".jpeg")) return "image/jpeg";
    if (lower.endsWith (".webp"))                            return "image/webp";
    if (lower.endsWith (".woff2"))                           return "font/woff2";
    if (lower.endsWith (".woff"))                            return "font/woff";
    if (lower.endsWith (".ttf"))                             return "font/ttf";
    if (lower.endsWith (".json"))                            return "application/json; charset=utf-8";
    if (lower.endsWith (".ico"))                             return "image/x-icon";
    return "application/octet-stream";
}

std::optional<juce::WebBrowserComponent::Resource> DupliPhonyAudioProcessorEditor::getResource (const juce::String& url) const
{
    auto cleanPath = url.upToFirstOccurrenceOf ("?", false, false)
                        .upToFirstOccurrenceOf ("#", false, false)
                        .trimCharactersAtStart ("/");

    if (cleanPath.startsWith ("./"))
        cleanPath = cleanPath.substring (2);

    if (cleanPath.isEmpty())
        cleanPath = "index.html";

    auto it = embeddedAssets.find (cleanPath.toStdString());
    if (it == embeddedAssets.end())
    {
        // Fallback for SPA route requests without file extensions
        if (! cleanPath.contains ("."))
            it = embeddedAssets.find ("index.html");
    }

    if (it == embeddedAssets.end())
        return std::nullopt;

    return juce::WebBrowserComponent::Resource {
        it->second,
        getMimeTypeForPath (cleanPath)
    };
}

void DupliPhonyAudioProcessorEditor::pushSavedStateToUi()
{
    if (! uiReady || webView == nullptr)
        return;

    lastSyncedRevision = processorRef.getHostStateRevision();
    const auto jsonStr = processorRef.getSerializedUiStateJson();
    if (jsonStr.isEmpty())
        return;

    const auto parsed = juce::JSON::parse (jsonStr);
    if (parsed.isObject())
        webView->emitEventIfBrowserIsVisible ("dupliphony:syncState", parsed);
}

void DupliPhonyAudioProcessorEditor::timerCallback()
{
    if (! uiReady || webView == nullptr)
        return;

    if (processorRef.getHostStateRevision() != lastSyncedRevision)
        pushSavedStateToUi();

    const auto snap = processorRef.getTelemetrySnapshot();

    juce::DynamicObject::Ptr obj = new juce::DynamicObject();
    obj->setProperty ("running", true);
    obj->setProperty ("inputRms", static_cast<double> (snap.inputRms));
    obj->setProperty ("inputPeak", static_cast<double> (snap.inputPeak));
    obj->setProperty ("doublerRms", static_cast<double> (snap.doublerRms));
    obj->setProperty ("doublerPeak", static_cast<double> (snap.doublerPeak));
    obj->setProperty ("detectedHz", static_cast<double> (snap.detectedHz));
    obj->setProperty ("confidence", static_cast<double> (snap.confidence));
    obj->setProperty ("latencyMs", static_cast<double> (snap.latencyMs));
    obj->setProperty ("humanizeLagMs", static_cast<double> (snap.humanizeLagMs));
    obj->setProperty ("activeVoiceHue", static_cast<double> (snap.activeVoiceHue));
    obj->setProperty ("dryMutedInMix", snap.dryMutedInMix);
    obj->setProperty ("isNoveltyActive", snap.isNoveltyActive);

    juce::Array<juce::var> inWave;
    juce::Array<juce::var> dblWave;
    inWave.ensureStorageAllocated (DupliPhonyAudioProcessor::kWaveformPoints);
    dblWave.ensureStorageAllocated (DupliPhonyAudioProcessor::kWaveformPoints);
    for (int i = 0; i < DupliPhonyAudioProcessor::kWaveformPoints; ++i)
    {
        inWave.add (static_cast<double> (snap.inputWaveform[static_cast<size_t> (i)]));
        dblWave.add (static_cast<double> (snap.doublerWaveform[static_cast<size_t> (i)]));
    }
    obj->setProperty ("inputWaveform", inWave);
    obj->setProperty ("doublerWaveform", dblWave);

    webView->emitEventIfBrowserIsVisible ("dupliphony:telemetry", juce::var (obj.get()));
}
