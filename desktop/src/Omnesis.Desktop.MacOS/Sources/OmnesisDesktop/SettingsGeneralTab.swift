// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import ServiceManagement
import SwiftUI

/// Settings › General: the library's state, what this Mac needs to keep it available, protection,
/// appearance and maintenance. Every check runs by itself while the tab is shown.
struct DesktopGeneralSettingsView: View {
    @Environment(DesktopStore.self) private var store
    @State private var showSleepSteps = false
    @State private var showConnection = false
    @State private var setupCollecting = false
    @State private var confirmingStop = false
    @State private var relay: CloudRelayStatus?
    var openLoginItems: () -> Void

    init(
        relay: CloudRelayStatus? = nil,
        openLoginItems: @escaping () -> Void = { SMAppService.openSystemSettingsLoginItems() }
    ) {
        _relay = State(initialValue: relay)
        self.openLoginItems = openLoginItems
    }

    private var home: Bool {
        store.state.mode == "home"
    }

    private var portalDetail: String {
        guard store.state.canOpenLibrary else {
            return home ? "Available once your library is running." : "Available when your library is connected."
        }
        return home ? "Opens your library in your browser, already signed in." :
            "Opens your remote library in your browser. You may need to sign in."
    }

    var body: some View {
        @Bindable var store = store
        let collecting = store.state.canOpenLibrary ? $store.showCollecting : $setupCollecting
        DesktopSettingsPane {
            libraryCard
            DesktopSection(title: "This Mac") {
                DesktopRowGroup {
                    startupRow
                    if home {
                        DesktopRowSeparator()
                        DesktopSettingsRow(
                            title: "Stays awake for your devices",
                            detail: sleepDetail,
                            symbol: "powerplug",
                            status: sleepStatus,
                            open: { showSleepSteps = true }
                        )
                        if let restart = store.serverPower.restart, restart.kind != .note {
                            DesktopRowSeparator()
                            DesktopSettingsRow(
                                title: restart.title,
                                detail: restart.detail,
                                symbol: "restart",
                                status: restart.kind == .ready ? (.ready, "Ready") : (.attention, "Waits")
                            ) {
                                if restart.offersAutomaticLogin {
                                    Button("Open Users & Groups") { NSWorkspace.shared.open(DesktopMacServerGuidance.usersAndGroups) }
                                        .accessibilityIdentifier("settings-users-and-groups")
                                }
                            }
                            .accessibilityIdentifier("settings-restart")
                        }
                        DesktopRowSeparator()
                        DesktopSettingsRow(
                            title: "Room for new information",
                            detail: storageDetail,
                            symbol: "internaldrive",
                            status: badge(store.homeServices.storage, ready: "Ready", blocked: "Paused"),
                            open: store.homeServices.storage == .blocked ? { store.settingsTab = DesktopSettingsTab.storage.rawValue } : nil
                        )
                        .accessibilityIdentifier("settings-storage")
                        DesktopRowSeparator()
                        DesktopSettingsRow(
                            title: "Access away from home",
                            detail: routeDetail,
                            symbol: "antenna.radiowaves.left.and.right",
                            status: accountMissing ? (.attention, "Needs you")
                                : closedToOthers && store.homeServices.route == .unavailable ? (.attention, "Offline")
                                : badge(store.homeServices.route, ready: "Online", blocked: "Offline"),
                            open: { showConnection = true }
                        )
                    }
                    if store.state.mode == "joined" {
                        DesktopRowSeparator()
                        DesktopSettingsRow(
                            title: "Collects from this Mac",
                            detail: store.state.usesLibraryOnly
                                ? "This Mac only uses your library."
                                : "Adds this Mac’s mail, messages and files to your library.",
                            symbol: "tray.and.arrow.down",
                            status: store.state.usesLibraryOnly ? (.off, "Off") : (.ready, "On"),
                            open: { collecting.wrappedValue = true }
                        )
                        .accessibilityIdentifier("settings-collecting")
                    }
                    if store.state.mode == "joined", !store.state.canOpenLibrary, let nearby = store.state.nearby {
                        DesktopRowSeparator()
                        DesktopNearbyConnectionView(
                            status: DesktopNearbyGatewayHints.State(rawValue: nearby) ?? .unavailable,
                            busy: store.busy,
                            recheck: { store.command("status") }
                        )
                    }
                    if let account = Self.accountPage(relay) {
                        DesktopRowSeparator()
                        DesktopSettingsRow(
                            title: "Manage my account",
                            detail: "Opens your Omnesis account in your browser.",
                            symbol: "person.crop.circle"
                        ) {
                            Button("Open Account Page") { store.openBrowser(account) }
                                .accessibilityIdentifier("settings-manage-account")
                        }
                    }
                    DesktopRowSeparator()
                    DesktopSettingsRow(title: "Appearance", symbol: "circle.lefthalf.filled") {
                        DesktopAppearancePicker().fixedSize()
                    }
                }
            }
            if protects { protection }
            DesktopSection(title: "Maintenance") {
                DesktopRowGroup {
                    if home || store.state.mode == "joined" {
                        DesktopSettingsRow(
                            title: "Web portal",
                            detail: portalDetail,
                            symbol: "safari"
                        ) {
                            if store.state.canOpenLibrary {
                                Button("Open Web Portal") { store.openPortal() }.disabled(store.busy)
                                    .accessibilityIdentifier("settings-open-portal")
                            }
                        }
                        DesktopRowSeparator()
                    }
                    DesktopSettingsRow(
                        title: "Stop Omnesis on this Mac",
                        detail: home ? "Your other devices can’t reach your library until you start it or open Omnesis again." :
                            store.state.usesLibraryOnly ? "Omnesis stops on this Mac until you start it or open Omnesis again." :
                            "Nothing is collected until you start it or open Omnesis again. Your information stays.",
                        symbol: "stop.circle"
                    ) {
                        Button("Stop…") { confirmingStop = true }.disabled(store.busy).accessibilityIdentifier("settings-stop")
                    }
                    DesktopRowSeparator()
                    if let role = DesktopResetRole(state: store.state) {
                        DesktopResetRow(role: role, purpose: .switchLibrary).id("switch-" + role.rawValue)
                        DesktopRowSeparator()
                        DesktopResetRow(role: role).id("reset-" + role.rawValue)
                        DesktopRowSeparator()
                    }
                    DesktopSettingsRow(
                        title: "Remove Omnesis from this Mac",
                        detail: "Choose what to keep before anything is removed.",
                        symbol: "trash"
                    ) {
                        Button("Remove…") {
                            store.removalPlan = nil
                            store.removalOutcome = nil
                            store.presentRemoval = true
                        }
                        .disabled(store.busy).accessibilityIdentifier("settings-remove")
                    }
                }
            }
        }
        .desktopPage(isPresented: $showSleepSteps) { DesktopMacServerGuidanceView(observation: store.serverPower.observation) }
        .desktopPage(isPresented: $showConnection) { DesktopLibraryConnectionView() }
        .desktopPage(isPresented: collecting) { DesktopCollectingView().environment(store) }
        .desktopSettingsKeepsCurrent(every: { .seconds(30) }, id: store.state.mode) {
            store.automaticStartup.refresh()
            if home {
                await store.serverPower.refresh()
                store.homeServices.refreshClock()
            }
        }
        .desktopSettingsKeepsCurrent(every: { accountMissing ? .seconds(5) : .seconds(60) }, id: store.apiContext?.id) {
            // Without the account there is no link to it; the rest of the page does not depend on it.
            guard let context = store.apiContext else { return }
            if let status = try? await context.perform({ try await $0.admin.cloudRelayStatus() }) { relay = status }
        }
        .onChange(of: store.apiContext?.id) { relay = nil }
        .confirmationDialog("Stop Omnesis on this Mac?", isPresented: $confirmingStop) {
            Button("Stop Omnesis", role: .destructive) { store.command("stop") }
        } message: {
            Text(Self.stopExplanation(home: home))
        }
    }

    /// The account pages of the service this library is connected through, once it is connected.
    static func accountPage(_ status: CloudRelayStatus?) -> URL? {
        guard status?.account?.linked == true else { return nil }
        return CloudRelayPresentation.accountPageURL(relayUrl: status?.config?.relayUrl)
    }

    /// What stops working, said before the owner stops Omnesis, and how it comes back.
    static func stopExplanation(home: Bool) -> String {
        home
            ? "Your phone, the browser extension and your assistants can’t reach your library, and nothing is collected, until you start it or open Omnesis again. Your information stays on this Mac."
            : "Nothing is collected on this Mac until you start it or open Omnesis again. Your library and its information are not affected."
    }

    // MARK: Library

    @ViewBuilder
    private var libraryCard: some View {
        let place = home ? "on this Mac" : "on \(store.state.homeName ?? "your library computer")"
        if store.state.canOpenLibrary {
            // The library's address stays known when its computer goes away, so the last reading decides.
            let answers = store.sourceMetadataFailure == nil
            DesktopStatusCard(
                kind: answers ? .ready : .attention,
                title: answers ? "Your library is connected" : "Omnesis couldn’t check your library",
                message: "Kept \(place) and encrypted." + (answers ? "" : " Omnesis keeps trying.")
            )
            .accessibilityIdentifier("settings-library-status")
        } else {
            DesktopStatusCard(kind: store.failure == nil && store.state.startProblem == nil ? .working : .attention, title: store.state.statusLabel)
                .accessibilityIdentifier("settings-library-status")
        }
    }

    // MARK: Protection

    /// The recovery key is kept where the library is, so a Mac that joined one has none to look after.
    private var keepsRecoveryKey: Bool {
        store.state.mode != "joined"
    }

    private var protects: Bool {
        !store.state.usesLibraryOnly || keepsRecoveryKey
    }

    private var protection: some View {
        DesktopSection(title: "Protection") {
            DesktopRowGroup {
                // A Mac that only uses its library reads nothing here, so there is no access to grant.
                if !store.state.usesLibraryOnly {
                    DesktopSettingsRow(
                        title: "Access on this Mac",
                        detail: "What Omnesis may read on this Mac, like Mail and Messages.",
                        symbol: "lock.open.display",
                        open: {
                            store.accessFocus = nil
                            store.presentAccess = true
                        }
                    )
                    if keepsRecoveryKey { DesktopRowSeparator() }
                }
                if keepsRecoveryKey {
                    DesktopSettingsRow(
                        title: "Recovery key",
                        detail: "Lets you open your library again if this Mac is lost.",
                        symbol: "key",
                        open: store.busy ? nil : {
                            store.recoveryStatus = nil
                            store.recoveryDraft = nil
                            store.recoverySaved = false
                            store.presentRecovery = true
                        }
                    )
                }
            }
        }
    }

    // MARK: Startup

    @ViewBuilder
    private var startupRow: some View {
        let flow = store.automaticStartup
        if store.applicationOwnership?.installation == .recoveredVersionInstallNeeded {
            DesktopSettingsRow(
                title: "Opens when you sign in",
                detail: "Finish installing the recovered app first.",
                symbol: "power",
                status: (.attention, "Waiting")
            ) {
                Button("Review") { store.settingsTab = DesktopSettingsTab.updates.rawValue }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("application-installation-recovery")
            }
            .accessibilityIdentifier("settings-startup")
        } else {
            DesktopSettingsRow(
                title: "Opens when you sign in",
                detail: startupDetail(flow),
                symbol: "power",
                status: startupStatus(flow)
            ) {
                switch flow.status {
                case .disabled:
                    DesktopActionButton(title: "Turn On", workingTitle: "Turning On…", primary: true, showsFailure: false, identifier: "startup-enable") {
                        await flow.enable()
                    }
                    .disabled(flow.working)
                case .approvalRequired:
                    Button("Approve…", action: openLoginItems).buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("startup-approve")
                default:
                    EmptyView()
                }
            }
            .accessibilityIdentifier("settings-startup")
        }
    }

    private func startupDetail(_ flow: DesktopAutomaticStartup) -> String {
        if flow.error != nil { return "macOS didn’t turn it on. Try again, or use System Settings › Login Items." }
        switch flow.status {
        case .enabled: return store.state.usesLibraryOnly ? "Omnesis is ready after a restart." : "Collection resumes after a restart."
        case .approvalRequired: return "Turn on Omnesis in System Settings › Login Items."
        case .disabled: return store.state.usesLibraryOnly ? "Keeps Omnesis ready after a restart." : "Needed so collection resumes after a restart."
        case .needsCheck: return "Checking…"
        case .unavailable: return "Open Omnesis from your Applications folder to turn this on."
        }
    }

    private func startupStatus(_ flow: DesktopAutomaticStartup) -> (DesktopStatusKind, String) {
        if !store.applicationInstallationCurrent, flow.ready { return (.working, "Checking") }
        switch flow.status {
        case .enabled: return (.ready, "On")
        case .approvalRequired: return (.attention, "Needs approval")
        case .disabled: return (.attention, "Off")
        case .needsCheck: return (.working, "Checking")
        case .unavailable: return (.attention, "Unavailable")
        }
    }

    // MARK: Library computer

    /// A laptop that sleeps is a supported library: it pauses, and devices catch up when it wakes.
    private var laptopPauses: Bool {
        store.serverPower.laptop && store.serverPower.status == .sleepEnabled
    }

    private var sleepStatus: (DesktopStatusKind, String) {
        if laptopPauses { return (.paused, "Can sleep") }
        return switch store.serverPower.status {
        case .ready: (.ready, "Ready")
        case .checking, .needed: (.working, "Checking")
        case .sleepEnabled: (.attention, "Sleeps")
        case .onBattery: (.attention, "On battery")
        case .unavailable: (.attention, "Unknown")
        }
    }

    private var sleepDetail: String {
        if laptopPauses { return DesktopMacServerPrerequisite.laptopSleepDetail }
        return switch store.serverPower.status {
        case .ready: store.serverPower.laptop
            ? "Sleep is off while plugged in. Keep the lid open."
            : store.serverPower.autoRestartOff
            ? "Sleep is off. Let it start up by itself after a power cut too."
            : "Sleep is off while plugged in. The display can still turn off."
        case .checking, .needed: "Checking this Mac’s sleep settings…"
        case .sleepEnabled: "This Mac sleeps by itself. Show the steps to keep it awake."
        case .onBattery: DesktopMacServerPrerequisite.batteryDetail(store.serverPower.observation)
        case .unavailable: "Omnesis couldn’t read the sleep settings. Show the steps to check them."
        }
    }

    private var storageDetail: String {
        switch store.homeServices.storage {
        case .ready: "There’s room to keep collecting."
        case .checking: "Checking free space…"
        case .blocked: "Collection is paused. Free up space or change your limits."
        case .unavailable: "Omnesis couldn’t check free space yet."
        }
    }

    /// Nothing reaches the library from outside without its account, whatever was last measured.
    private var accountMissing: Bool {
        relay.map { !CloudRelayPresentation.accountLinked($0) } ?? false
    }

    private var routeDetail: String {
        if accountMissing { return "Your Omnesis account isn’t connected." }
        return switch store.homeServices.route {
        case .ready: "Your phone and other computers can reach your library."
        case .checking: "Checking the connection…"
        case .blocked: Self.unreachable
        case .unavailable: closedToOthers ? Self.unreachable : "Omnesis couldn’t check the connection yet."
        }
    }

    private static let unreachable = "Other devices can’t reach your library right now."

    /// Whether the connection itself says that it is down, rather than nobody having checked the address yet.
    private var closedToOthers: Bool {
        guard let relay else { return false }
        return switch DesktopRelayReadiness(relay) {
        case .certificateFailed, .unreachable: true
        case .reconnecting: relay.tunnel?.state != "online"
        case .ready, .notConnected, .settingUp: false
        }
    }

    private func badge(_ status: DesktopHomeServiceReadiness.Status, ready: String, blocked: String) -> (DesktopStatusKind, String) {
        switch status {
        case .ready: (.ready, ready)
        case .checking: (.working, "Checking")
        case .blocked: (.attention, blocked)
        case .unavailable: (.attention, "Unknown")
        }
    }
}
