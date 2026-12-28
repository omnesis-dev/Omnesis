// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import ServiceManagement
import SwiftUI

/// Whether Omnesis opens when the person signs in, as one checklist row. It keeps itself current:
/// while it is not ready it re-reads the system setting every few seconds, so returning from System
/// Settings updates it without a button.
struct DesktopStartupPrerequisiteView: View {
    @Environment(DesktopStore.self) private var store
    var openLoginItems: () -> Void = { SMAppService.openSystemSettingsLoginItems() }

    var body: some View {
        row.task(id: store.automaticStartup.ready) {
            guard !store.automaticStartup.ready else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                store.automaticStartup.refresh()
            }
        }
    }

    @ViewBuilder private var row: some View {
        let flow = store.automaticStartup
        let primary = DesktopSetupRepair.first(in: store) == .startup
        if store.applicationOwnership?.installation == .recoveredVersionInstallNeeded {
            DesktopChecklistRow(
                kind: .attention,
                title: "Finish installing Omnesis",
                detail: "Your library is safe. Install the recovered app to continue."
            ) {
                Button("Review") { store.openSettings("updates") }
                    .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .installation))
                    .accessibilityIdentifier("application-installation-recovery")
            }
        } else if flow.ready, !store.applicationInstallationCurrent {
            DesktopChecklistRow(kind: .working, title: "Checking Open at Login…")
        } else if flow.ready {
            DesktopChecklistRow(kind: .ready, title: "Opens when you sign in")
        } else if flow.working {
            DesktopChecklistRow(kind: .working, title: "Turning on Open at Login…")
        } else {
            switch flow.status {
            case .needsCheck, .enabled:
                DesktopChecklistRow(kind: .working, title: "Checking Open at Login…")
            case .disabled:
                DesktopChecklistRow(
                    kind: .attention,
                    title: "Open at Login is off",
                    detail: flow.error == nil ? "Omnesis needs to open when you sign in to keep collecting." :
                        "macOS didn’t turn it on. Try again, or turn it on in Login Items."
                ) {
                    DesktopActionButton(title: "Turn On", workingTitle: "Turning On…", primary: primary, showsFailure: false, identifier: "startup-enable") {
                        await flow.enable()
                    }
                }
            case .approvalRequired:
                DesktopChecklistRow(
                    kind: .attention,
                    title: "Allow Omnesis in Login Items",
                    detail: "Turn on Omnesis in System Settings."
                ) {
                    Button("Open Login Items", action: openLoginItems).buttonStyle(DesktopButtonStyle(primary: primary))
                        .accessibilityIdentifier("startup-approve")
                }
            case .unavailable:
                DesktopChecklistRow(
                    kind: .attention,
                    title: "Open Omnesis from Applications",
                    detail: "Move Omnesis to your Applications folder and open it from there."
                )
            }
        }
    }
}
