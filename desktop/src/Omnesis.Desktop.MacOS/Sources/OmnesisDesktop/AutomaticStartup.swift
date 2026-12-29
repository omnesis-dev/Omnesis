// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import ServiceManagement

@MainActor @Observable
final class DesktopAutomaticStartup {
    enum Status: Equatable { case needsCheck, enabled, approvalRequired, disabled, unavailable }
    private(set) var status = Status.needsCheck
    private(set) var working = false
    private(set) var error: String?
    private let read: () -> Status
    private let register: @MainActor () async throws -> Void
    private let unregister: @MainActor () throws -> Void
    private let attempted: (String) -> Bool
    private let remember: (String) -> Void
    private let forget: (String) -> Void
    /// Opening at login was on when a removal turned it off.
    private var turnedOffForRemoval = false
    /// The library being removed, when opening at login was on for it.
    private var removing: String?
    private var installation: String?
    private var generation = UUID()
    init(
        read: @escaping () -> Status = {
            switch SMAppService.loginItem(identifier: "dev.omnesis.desktop.background").status {
            case .enabled: .enabled
            case .requiresApproval: .approvalRequired
            case .notRegistered: .disabled
            case .notFound: .unavailable
            @unknown default: .unavailable
            }
        },
        register: @escaping @MainActor () async throws -> Void = {
            try SMAppService.loginItem(identifier: "dev.omnesis.desktop.background").register()
        },
        unregister: @escaping @MainActor () throws -> Void = {
            let service = SMAppService.loginItem(identifier: "dev.omnesis.desktop.background")
            if service.status == .enabled || service.status == .requiresApproval { try service.unregister() }
        },
        attempted: @escaping (String) -> Bool = { UserDefaults.standard.bool(forKey: "automatic-startup-attempted." + $0) },
        remember: @escaping (String) -> Void = { UserDefaults.standard.set(true, forKey: "automatic-startup-attempted." + $0) },
        forget: @escaping (String) -> Void = { UserDefaults.standard.removeObject(forKey: "automatic-startup-attempted." + $0) }
    ) {
        self.read = read
        self.register = register
        self.unregister = unregister
        self.attempted = attempted
        self.remember = remember
        self.forget = forget
    }

    var ready: Bool {
        status == .enabled
    }

    /// Reads the system setting again; an unchanged answer changes nothing on screen.
    func refresh() {
        let current = read()
        if status != current { status = current }
    }

    func enable() async {
        guard !working else { return }
        guard !Task.isCancelled else { return }
        let operation = generation
        let scope = installation
        if let scope { remember(scope) }
        working = true
        defer { working = false }
        guard operation == generation, scope == installation, !Task.isCancelled else { return }
        do {
            try Task.checkCancellation()
            try await register()
            guard operation == generation, scope == installation, !Task.isCancelled else { return }
            error = nil
        } catch {
            guard operation == generation, scope == installation, !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
        refresh() // Registration acknowledgment is not evidence of approval.
    }

    /// Turns off starting at sign-in before Omnesis is removed or moved to the Trash. Until the removal
    /// ends, the library still counts as set up, so a state that arrives meanwhile does not turn it on again.
    func turnOffForRemoval() throws {
        defer { refresh() }
        let wasOn = [.enabled, .approvalRequired].contains(read())
        try unregister()
        turnedOffForRemoval = wasOn
        removing = wasOn ? installation : nil
    }

    /// Omnesis was removed. When opening at login was on, the next setup of this library may turn it on
    /// again; a person who had turned it off is not overridden.
    func removalFinished() {
        if let removing { forget(removing) }
        removing = nil
        turnedOffForRemoval = false
    }

    /// The removal did not go ahead, so Omnesis opens at login as it did before.
    func restoreAfterFailedRemoval() async {
        removing = nil
        guard turnedOffForRemoval else { return }
        turnedOffForRemoval = false
        await enable()
    }

    func bindInstallation(_ value: String?) {
        let next = value.flatMap { $0.range(of: "^desktop-[a-f0-9]{16}$", options: .regularExpression) != nil ? $0 : nil }
        if installation != next { generation = UUID()
            installation = next
            error = nil
            status = .needsCheck
        }
    }

    func ensureForExplicitSetup(installationId: String?) async {
        guard !Task.isCancelled, !working, let installationId, installationId == installation else { return }
        refresh()
        guard let installation, !attempted(installation) else { return }
        remember(installation) // Record before invoking the OS so revocation is never silently overridden.
        if status == .enabled || status == .approvalRequired { return }
        await enable()
    }
}
