// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// What the Mac app says about a model built into macOS on the library's computer.
enum DesktopNativeRuntimeCopy {
    static func about(_ runtime: NativeRuntimeStatus) -> String? {
        switch runtime.id {
        case "apple-vision":
            "Part of macOS on your library’s computer. Nothing is sent anywhere, and there is no model to download."
        case "apple-speech":
            "Part of macOS on your library’s computer, where the audio stays. It listens for the first three preferred "
                + "languages set in macOS there. For recordings in other languages, use a Whisper model."
        default: nil
        }
    }

    static func setup(_ runtime: NativeRuntimeStatus) -> String {
        switch runtime.issue {
        case "macos-too-old":
            "\(runtime.name) needs macOS 26 or later on your library’s computer."
        case "tools-missing":
            "To use \(runtime.name), run this in Terminal on your library’s computer. It installs Apple’s Command Line Tools:"
        case "tools-too-old":
            "\(runtime.name) needs newer Command Line Tools. Update them in System Settings → General → "
                + "Software Update on your library’s computer."
        default:
            runtime.reason ?? "\(runtime.name) can’t run on your library’s computer yet."
        }
    }
}

/// Under the model choices: what the selected built-in model does, and how to set up one that cannot run.
struct DesktopNativeRuntimeNotes: View {
    let runtimes: [NativeRuntimeStatus]
    let selected: String?

    var body: some View {
        ForEach(runtimes) { runtime in
            if !runtime.available {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    DesktopInlineNotice(tone: .info, text: DesktopNativeRuntimeCopy.setup(runtime))
                    if let command = runtime.setupCommand {
                        DesktopCommandCard(command: command, identifier: "model-native-command-" + runtime.id)
                    }
                }
            } else if runtime.id == selected, let about = DesktopNativeRuntimeCopy.about(runtime) {
                Text(about).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
