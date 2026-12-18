// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Observation

/// Per-installation preferences and discovery cadence. Never persist an installer URL or a
/// confirmation. Only the current runtime's fresh discovery reply can start an installation.
@MainActor @Observable
final class DesktopUpdateSchedule {
    private struct Preferences: Codable {
        var checks = true
        var installs = false
        var lastNotified: String?
        var attempted: String?
        var checked: Date?
        var failed: Date?
        var available: String?
    }

    let installation: String
    private let defaults: UserDefaults
    private var key: String { "desktop.updates." + installation }
    private var retryInstallationAfter: Date?
    private var preferences = Preferences() {
        didSet { if let data = try? JSONEncoder().encode(preferences) { defaults.set(data, forKey: key) } }
    }

    init(installation: String, defaults: UserDefaults) {
        self.installation = installation
        self.defaults = defaults
        if let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(Preferences.self, from: data) {
            preferences = saved
        }
    }

    var checks: Bool {
        get { preferences.checks }
        set {
            preferences.checks = newValue
            if !newValue { preferences.installs = false }
        }
    }

    var installs: Bool {
        get { checks && preferences.installs }
        set { preferences.installs = checks && newValue }
    }

    var checked: Date? { preferences.checked }
    var failed: Bool { preferences.failed != nil }

    func accepts(_ state: DesktopState) -> Bool {
        state.canOpenLibrary && state.installationId == installation && state.pending == nil &&
            state.stopped != true && state.retirement == nil && state.pendingSignIn == nil &&
            state.pairingRepairRequired != true
    }

    static func supportsChecks(_ update: DesktopUpdatePresentation) -> Bool {
        update.verified && update.codeCleanup == nil && [.idle, .available, .complete, .resumed].contains(update.phase)
    }

    func notice(_ update: DesktopUpdatePresentation?) -> String? {
        guard checks, let update, update.verified, update.phase == .available, update.confirmation != nil,
              let version = update.targetVersion, !version.isEmpty, version != preferences.lastNotified else { return nil }
        return version
    }

    func acknowledge(_ version: String) { preferences.lastNotified = version }

    func due(_ update: DesktopUpdatePresentation, idle: @autoclosure () -> Bool, now: Date) -> Bool {
        guard checks, Self.supportsChecks(update), update.phase != .resumed else { return false }
        if let failed = preferences.failed { return elapsed(since: failed, now: now, interval: 3600) }
        if let checked, !elapsed(since: checked, now: now, interval: 86400) {
            // A relaunch discards the runtime's in-memory offer. An idle Mac that deferred
            // installation while in use also needs a new check before it can switch.
            if update.phase != .available { return preferences.available != nil }
            return candidate(update) != nil && (retryInstallationAfter ?? .distantPast) <= now && idle()
        }
        return true
    }

    private func elapsed(since date: Date, now: Date, interval: TimeInterval) -> Bool {
        let age = now.timeIntervalSince(date)
        return age >= interval || age < 0
    }

    func record(_ update: DesktopUpdatePresentation?, now: Date) {
        guard let update, Self.supportsChecks(update) else {
            preferences.failed = now
            return
        }
        preferences.checked = now
        preferences.failed = nil
        preferences.available = update.phase == .available ? update.targetVersion : nil
    }

    func candidate(_ update: DesktopUpdatePresentation) -> String? {
        guard installs, update.verified, update.phase == .available,
              let version = update.targetVersion,
              version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil,
              version.compare(update.currentVersion, options: .numeric) == .orderedDescending,
              preferences.attempted != version else { return nil }
        return update.confirmation
    }

    func deferInstallation(now: Date) { retryInstallationAfter = now.addingTimeInterval(3600) }

    func preventRetry(_ version: String) { preferences.attempted = version }

    /// A release shell runs only with its packaged, signature-checked runtime. Previews,
    /// fixtures and development shells must never initiate release traffic.
    static var enabled: Bool {
        #if DEBUG
        return false
        #else
        let env = ProcessInfo.processInfo.environment
        return Bundle.main.bundleIdentifier == "dev.omnesis.desktop" &&
            Bundle.main.bundleURL.pathExtension == "app" && NSClassFromString("XCTestCase") == nil &&
            !env.keys.contains {
                $0.hasPrefix("XCTest") || ($0.hasPrefix("OMNESIS_") && $0 != DesktopApplicationLaunchReservation.environmentKey)
            } &&
            env["XCODE_RUNNING_FOR_PREVIEWS"] != "1" && (env["NODE_ENV"] ?? "production") == "production"
        #endif
    }

    static var unattended: Bool {
        !NSApp.isActive && !NSApp.isHidden && NSApp.modalWindow == nil && !NSApp.windows.contains {
            $0.isMiniaturized || ($0.isVisible && ($0.canBecomeMain || $0.canBecomeKey))
        }
    }

    static var writable: Bool {
        let url = Bundle.main.bundleURL
        return FileManager.default.isWritableFile(atPath: url.path) &&
            FileManager.default.isWritableFile(atPath: url.deletingLastPathComponent().path)
    }
}
