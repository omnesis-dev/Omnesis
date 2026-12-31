// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public struct DesktopUpdatePresentation: Decodable, Equatable, Sendable {
    public struct CodeCleanup: Decodable, Equatable, Sendable {
        public enum Phase: String, Decodable, Sendable { case preview, complete }
        public let phase: Phase
        public let confirmationId: String?
        public let reclaimableBytes: Int64
        public let removedBytes: Int64
        public let removedEpochs: Int64
        public let retainedEpochs: Int64
        public var valid: Bool {
            [reclaimableBytes, removedBytes, removedEpochs, retainedEpochs].allSatisfy { $0 >= 0 && $0 <= 9_007_199_254_740_991 }
        }

        public var confirmation: String? {
            guard valid, phase == .preview, let confirmationId, confirmationId.count == 64,
                  confirmationId.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
            return confirmationId
        }
    }

    public enum Phase: String, Decodable, Sendable {
        case idle, available, verified, stopping
        case backedUp = "backed-up"
        case installerOpened = "installer-opened"
        case candidateStarted = "candidate-started"
        case complete, recoveryRequired = "recovery-required", resumed
        /// The installed app has a different runtime at the same version or newer.
        case applicationReplaced = "application-replaced"
        /// The app in Applications is older than the version the library last ran.
        case applicationOlder = "application-older"
    }

    public let kind: String
    public let phase: Phase
    public let currentVersion: String
    public let targetVersion: String?
    public let message: String
    public let confirmationId: String?
    public let codeCleanup: CodeCleanup?
    public enum Recovery: String, Decodable, Sendable { case snapshot, resume, unavailable = "none" }
    public let recovery: Recovery?

    public var canGoBack: Bool {
        confirmation != nil && (recovery == .snapshot || recovery == .resume)
    }

    public var verified: Bool {
        kind == "desktopUpdate"
    }

    public var confirmation: String? {
        guard codeCleanup == nil, let confirmationId, confirmationId.count == 64,
              confirmationId.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
        return confirmationId
    }
}

/// The step a running update reports, in the words the app shows for it.
public struct DesktopUpdateProgress: Equatable, Sendable {
    public enum Stage: String, Sendable {
        case download, verify, prepare, pause, backup, start, finish
        case switchVersion = "switch"
    }
    public let stage: Stage
    public let bytes: Int64?
    public let totalBytes: Int64?

    /// Nil for a report that names no known step; the last one stays shown.
    public init?(_ payload: [String: BridgeValue]) {
        guard case .string(let name)? = payload["stage"], let stage = Stage(rawValue: name) else { return nil }
        self.stage = stage
        bytes = Self.count(payload["bytes"])
        totalBytes = Self.count(payload["totalBytes"]).flatMap { $0 > 0 ? $0 : nil }
    }

    public var description: String {
        switch stage {
        case .download:
            guard let bytes, bytes > 0 else { return "Downloading the new version…" }
            let done = ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
            guard let totalBytes else { return "Downloaded \(done)" }
            return "Downloaded \(done) of \(ByteCountFormatter.string(fromByteCount: totalBytes, countStyle: .file))"
        case .verify: return "Checking the new version…"
        case .prepare: return "Preparing the update…"
        case .pause: return "Pausing collection…"
        case .backup: return "Backing up your library…"
        case .switchVersion: return "Switching to the new version…"
        case .start: return "Starting the new version…"
        case .finish: return "Finishing the update…"
        }
    }

    /// How far the download is, once its size is known.
    public var download: (bytes: Int64, total: Int64)? {
        guard stage == .download, let totalBytes, totalBytes > 0 else { return nil }
        return (min(bytes ?? 0, totalBytes), totalBytes)
    }

    private static func count(_ value: BridgeValue?) -> Int64? {
        guard case .number(let number)? = value, number >= 0, number < Double(Int64.max) else { return nil }
        return Int64(number)
    }
}

/// What Omnesis does about an update without being asked.
public enum DesktopUpdateAutomation {
    /// A library that a new version has started and opened is finished as soon as it is ready and
    /// protected, once per prepared update.
    public static func finishConfirmation(
        _ update: DesktopUpdatePresentation?,
        libraryReady: Bool,
        attempted: String?
    ) -> String? {
        guard libraryReady, let update, update.phase == .candidateStarted, let token = update.confirmation,
              token != attempted else { return nil }
        return token
    }
}

/// The single step that carries an update forward, when there is one the app can take.
public struct DesktopUpdateAction: Equatable, Sendable {
    public let command: String
    public let title: String
    public let confirmation: String?

    public init?(_ update: DesktopUpdatePresentation?) {
        guard let update else { return nil }
        let version = update.targetVersion ?? update.currentVersion
        switch update.phase {
        case .applicationReplaced:
            self.init(command: "updateApplyCurrent", title: "Try Again", confirmation: nil)
        case .available:
            guard let token = update.confirmation else { return nil }
            self.init(command: "updateApply", title: "Update to \(version)", confirmation: token)
        case .verified:
            guard let token = update.confirmation else { return nil }
            self.init(command: "updateApply", title: "Finish Update", confirmation: token)
        case .candidateStarted:
            guard let token = update.confirmation else { return nil }
            self.init(command: "updateFinish", title: "Finish Update", confirmation: token)
        default: return nil
        }
    }

    private init(command: String, title: String, confirmation: String?) {
        self.command = command
        self.title = title
        self.confirmation = confirmation
    }
}

public extension DesktopUpdatePresentation {
    /// How a screen that finds the library held by this update names it, or nil to keep its own words.
    var heldTitle: String? {
        switch phase {
        case .applicationReplaced: "Finish updating Omnesis"
        case .verified, .candidateStarted: "Omnesis was updated to \(targetVersion ?? currentVersion)"
        case .applicationOlder: "This Omnesis is older than your library"
        case .recoveryRequired: "The update didn’t finish"
        default: nil
        }
    }

    var heldDetail: String? {
        switch phase {
        case .applicationReplaced:
            "Omnesis needs to verify the installed app and restart its background service."
        case .verified:
            "Finish the update to keep collecting."
        case .candidateStarted:
            "Finish the update once your library is ready."
        case .applicationOlder: message
        case .recoveryRequired: "Go back to the previous version to keep using your library."
        default: nil
        }
    }
}
