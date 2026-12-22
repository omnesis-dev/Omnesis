// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A model that ships with the gateway's operating system (Apple Vision and Apple Speech on a
/// Mac), runnable or not. Mirrors `NativeRuntimeStatus` in `@omnesis/core/models/backends.ts`.
public struct NativeRuntimeStatus: Decodable, Equatable, Hashable, Sendable, Identifiable {
    /// The command that installs what `tools-missing` asks for.
    public static let installToolsCommand = "xcode-select --install"

    /// The assignment value that selects it.
    public let id: String
    public let role: String
    public let name: String
    public let available: Bool
    /// Why it cannot run yet, as a code this app translates.
    public let issue: String?
    /// The same thing in English, for a code this app does not know.
    public let reason: String?

    public init(
        id: String,
        role: String,
        name: String,
        available: Bool,
        issue: String? = nil,
        reason: String? = nil
    ) {
        self.id = id
        self.role = role
        self.name = name
        self.available = available
        self.issue = issue
        self.reason = reason
    }

    /// What it does and what leaves the Mac, or nil for a runtime this app does not know.
    var about: String? {
        switch id {
        case "apple-vision":
            String(
                localized: """
                Reads text in images and scanned PDFs with the text recognition built into macOS. Runs on the \
                gateway's Mac: nothing is sent anywhere and there is no model to download.
                """
            )
        case "apple-speech":
            String(
                localized: """
                Transcribes voice notes with the speech models built into macOS. Audio stays on the gateway's \
                Mac. It listens for the first three preferred languages set in macOS there, and macOS downloads \
                each language the first time it is needed. For recordings in other languages, use a Whisper \
                model.
                """
            )
        default: nil
        }
    }

    /// What to do before it can run, or nil when it can.
    var setupHint: String? {
        guard !available else { return nil }
        switch issue {
        case "macos-too-old":
            return String(localized: "\(name) needs macOS 26 or later on the gateway's Mac.")
        case "tools-missing":
            return String(
                localized: """
                \(name) needs Apple's Command Line Tools. Run this in Terminal on the gateway's Mac, then come \
                back:
                """
            )
        case "tools-too-old":
            return String(
                localized: """
                \(name) needs newer Command Line Tools. Update them in System Settings → General → Software \
                Update on the gateway's Mac, then come back.
                """
            )
        default:
            return reason ?? String(localized: "\(name) cannot run on the gateway yet.")
        }
    }

    /// The command `setupHint` refers to, when it refers to one.
    public var setupCommand: String? {
        !available && issue == "tools-missing" ? Self.installToolsCommand : nil
    }
}
