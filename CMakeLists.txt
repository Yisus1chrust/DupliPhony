cmake_minimum_required(VERSION 3.22)

project(DupliPhony VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS deployment version")
endif()

# ------------------------------------------------------------------------------
# JUCE 8 Acquisition (uses local ./JUCE submodule if present, otherwise FetchContent)
# ------------------------------------------------------------------------------
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/JUCE/CMakeLists.txt")
    message(STATUS "[DupliPhony] Using local JUCE directory: ${CMAKE_CURRENT_SOURCE_DIR}/JUCE")
    add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/JUCE" JUCE)
else()
    include(FetchContent)
    set(JUCE_GIT_TAG "8.0.6" CACHE STRING "JUCE 8 tag to fetch when ./JUCE submodule is absent")
    message(STATUS "[DupliPhony] Fetching JUCE ${JUCE_GIT_TAG} via FetchContent...")
    FetchContent_Declare(
        JUCE
        GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
        GIT_TAG        ${JUCE_GIT_TAG}
        GIT_SHALLOW    TRUE
    )
    FetchContent_MakeAvailable(JUCE)
endif()

# ------------------------------------------------------------------------------
# Embedded Production Web UI Bundle (generated via `npm run build` + `node scripts/package-web-ui.mjs`)
# ------------------------------------------------------------------------------
set(DUPLIPHONY_WEB_UI_ZIP "${CMAKE_BINARY_DIR}/web_ui.zip" CACHE FILEPATH "Path to zipped Vite dist/ bundle")

if(NOT EXISTS "${DUPLIPHONY_WEB_UI_ZIP}")
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/dist/index.html")
        find_program(NODE_EXECUTABLE node)
        if(NODE_EXECUTABLE)
            message(STATUS "[DupliPhony] Packaging dist/ into ${DUPLIPHONY_WEB_UI_ZIP}...")
            execute_process(
                COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/scripts/package-web-ui.mjs"
                        "${CMAKE_CURRENT_SOURCE_DIR}/dist" "${DUPLIPHONY_WEB_UI_ZIP}"
                WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
                RESULT_VARIABLE PACK_RESULT
            )
            if(NOT PACK_RESULT EQUAL 0)
                message(FATAL_ERROR "[DupliPhony] Failed to package web_ui.zip from dist/.")
            endif()
        endif()
    endif()
endif()

if(NOT EXISTS "${DUPLIPHONY_WEB_UI_ZIP}")
    message(FATAL_ERROR
        "[DupliPhony] Missing ${DUPLIPHONY_WEB_UI_ZIP}.\n"
        "Run 'npm run build && node scripts/package-web-ui.mjs dist build/web_ui.zip' before configuring CMake."
    )
endif()

juce_add_binary_data(DupliPhonyWebUI
    HEADER_NAME "DupliPhonyWebUI.h"
    NAMESPACE DupliPhonyWebUI
    SOURCES "${DUPLIPHONY_WEB_UI_ZIP}"
)
set_target_properties(DupliPhonyWebUI PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

# ------------------------------------------------------------------------------
# Plugin Targets (AU + VST3 + Standalone on macOS; VST3 + Standalone on Windows/Linux)
# ------------------------------------------------------------------------------
if(APPLE)
    set(DUPLIPHONY_FORMATS AU VST3 Standalone)
else()
    set(DUPLIPHONY_FORMATS VST3 Standalone)
endif()

juce_add_plugin(DupliPhony
    COMPANY_NAME "Modular Sound Technologies"
    COMPANY_WEBSITE "https://github.com/Yisus1chrust/DupliPhony"
    BUNDLE_ID "com.modularsoundtechnologies.dupliphony"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE MstD
    PLUGIN_CODE DplP
    FORMATS ${DUPLIPHONY_FORMATS}
    PRODUCT_NAME "DupliPhony"
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE
)

juce_add_binary_data(DupliCaptureCatalog HEADER_NAME CaptureCatalog.h
    NAMESPACE CaptureCatalog SOURCES src/data/voices50_sample_manifest.json)
set_target_properties(DupliCaptureCatalog PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

target_sources(DupliPhony
    PRIVATE
        native/SamplerEngine.cpp
        native/SamplerEngine.h
        Source/PluginProcessor.h
        Source/PluginProcessor.cpp
        Source/PluginEditor.h
        Source/PluginEditor.cpp
)

target_compile_definitions(DupliPhony
    PUBLIC
        JUCE_WEB_BROWSER=1
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        $<$<BOOL:${WIN32}>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>
)

target_link_libraries(DupliPhony
    PRIVATE
        DupliPhonyWebUI
        DupliCaptureCatalog
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Ship the recorded multisample bank inside every plugin bundle. SamplerEngine::loadInstalled()
# resolves <bundle>/Contents/Resources/bank from the module path at runtime (VST3, AU, macOS app);
# Windows/Linux Standalone executables read the sibling "bank" directory.
option(DUPLIPHONY_BUNDLE_BANK "Copy bank/ into the built plugin bundles" ON)
if(DUPLIPHONY_BUNDLE_BANK AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/bank")
    foreach(fmt IN LISTS DUPLIPHONY_FORMATS)
        if(NOT TARGET DupliPhony_${fmt})
            continue()
        endif()
        get_target_property(artefact DupliPhony_${fmt} JUCE_PLUGIN_ARTEFACT_FILE)
        if(fmt STREQUAL "Standalone" AND NOT APPLE)
            set(bank_dest "$<TARGET_FILE_DIR:DupliPhony_${fmt}>/bank")
        else()
            set(bank_dest "${artefact}/Contents/Resources/bank")
        endif()
        add_custom_command(TARGET DupliPhony_${fmt} POST_BUILD
            COMMAND "${CMAKE_COMMAND}" -E copy_directory "${CMAKE_CURRENT_SOURCE_DIR}/bank" "${bank_dest}"
            COMMAND "${CMAKE_COMMAND}" -E remove -f "${bank_dest}/SOURCES_REPORT.json"
            VERBATIM)
    endforeach()
endif()

option(DUPLIPHONY_TESTS "Build the offline sampler test harness" OFF)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND "$ENV{GITHUB_ACTIONS}" STREQUAL "true")
    set(PIANO_CI ON)
endif()
if(DUPLIPHONY_TESTS OR PIANO_CI)
    enable_testing()
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    add_executable(SamplerTests tests/SamplerTests.cpp)
    target_include_directories(SamplerTests PRIVATE "$<TARGET_PROPERTY:DupliPhony,INCLUDE_DIRECTORIES>")
    target_compile_definitions(SamplerTests PRIVATE JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1)
    target_link_libraries(SamplerTests PRIVATE DupliPhony)
    add_executable(SamplerFeatureTests tests/SamplerFeatureTests.cpp)
    target_include_directories(SamplerFeatureTests PRIVATE "$<TARGET_PROPERTY:DupliPhony,INCLUDE_DIRECTORIES>")
    target_compile_definitions(SamplerFeatureTests PRIVATE JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1)
    target_link_libraries(SamplerFeatureTests PRIVATE DupliPhony)
    add_test(NAME sampler.features COMMAND SamplerFeatureTests)
    add_test(NAME sampler.pipeline COMMAND ${Python3_EXECUTABLE}
        ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_samples.py $<TARGET_FILE:SamplerTests>)
    if(PIANO_CI)
        set(PIANO_DEP_CHECK --stdlib)
    endif()
    add_test(NAME sampler.piano COMMAND ${Python3_EXECUTABLE}
        ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_reference_voice.py $<TARGET_FILE:SamplerTests> ${PIANO_DEP_CHECK})
    if(PIANO_CI)
        add_custom_target(PianoIntegration
            COMMAND ${CMAKE_CTEST_COMMAND} -V -R sampler.piano
            DEPENDS SamplerTests VERBATIM)
        add_dependencies(DupliPhony_VST3 PianoIntegration)
    endif()
endif()
