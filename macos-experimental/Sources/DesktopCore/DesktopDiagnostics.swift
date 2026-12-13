// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import os

/// Unified-log channels for failures the app otherwise reduces to a short user message.
/// Messages carry error descriptions from code-signing, process and protocol checks only, never library content.
public enum DesktopDiagnostics {
    public static let background = Logger(subsystem: "dev.omnesis.desktop", category: "background")
    public static let startup = Logger(subsystem: "dev.omnesis.desktop", category: "startup")

    /// A stable name for an error that is safe to log publicly: its domain and code, for a Swift
    /// error its type and case number. The description, which can carry paths or server text, is
    /// logged privately beside it.
    public static func code(_ error: Error) -> String {
        let bridged = error as NSError
        return "\(bridged.domain)#\(bridged.code)"
    }

    /// Records how long one first-launch preparation phase took, so a slow launch names its cause.
    public static func timed<T>(_ phase: StaticString, _ body: () throws -> T) rethrows -> T {
        let started = ContinuousClock.now
        defer {
            let elapsed = started.duration(to: .now)
            let milliseconds = elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000
            startup.notice("\(phase, privacy: .public): \(milliseconds) ms")
        }
        return try body()
    }
}
