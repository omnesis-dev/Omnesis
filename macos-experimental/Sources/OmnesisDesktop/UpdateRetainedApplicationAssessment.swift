// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/// Retained apps always need their complete same-team seal. Debug can exercise a development-signed
/// upgrade; Release additionally requires Gatekeeper's distribution assessment. Downloaded installers
/// use their separate, unconditional distribution checks.
enum DesktopRetainedApplicationAssessment {
    static func validate(seal: () throws -> Void, distribution: () throws -> Void) throws {
        try seal()
        #if !DEBUG
        try distribution()
        #endif
    }
}
