// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The Setup page: whether this Mac is ready in one line, the checklist behind it, then the optional
/// next steps as tiles.
struct DesktopSetupChecklist: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: ModelDisplay?
    @State private var assistantStatus = DesktopAssistantConnections()
    @State private var owner: DesktopOwnerQuestion
    @State private var choosingOwner = false
    @State private var showingSafari = false
    @Environment(\.scenePhase) private var scenePhase
    var presentSettings: (() -> Void)?
    var loadStatus = true

    @MainActor init(presentSettings: (() -> Void)? = nil, loadStatus: Bool = true, owner: DesktopOwnerQuestion? = nil) {
        self.presentSettings = presentSettings
        self.loadStatus = loadStatus
        _owner = State(initialValue: owner ?? DesktopOwnerQuestion())
    }

    var body: some View {
        let localCount = store.localCollectionSources.count
        let localDetail = sourceDetail(localCount)
        let phone = phoneStatus
        DesktopPage(title: "Setup", width: DesktopDesignTokens.Layout.readingWidth) {
            hero
            if let connected = store.accountConnected, !store.requiredSetupReady { DesktopAccountConnectedNote(progress: connected) }
            DesktopSection(title: "This Mac") { DesktopSetupReadinessView() }
            DesktopOwnerQuestionCard(question: owner, choose: { choosingOwner = true }) { _, _ in
                store.destination = .people
            }
            DesktopSection(title: "Optional steps") {
                DesktopTileGrid(minimum: 150) {
                    // A Mac that only uses its library has nothing of its own to add.
                    if !store.state.usesLibraryOnly {
                        DesktopIconTile(
                            title: "Add your sources",
                            detail: localDetail,
                            art: DesktopIdentityArt(symbol: "square.stack.3d.up"),
                            selected: localCount > 0
                        ) { store.destination = .sources }
                            .accessibilityValue(localDetail)
                            .accessibilityIdentifier("setup-sources")
                    }
                    DesktopIconTile(
                        title: "Set up answers",
                        detail: modelDetail,
                        art: DesktopIdentityArt(symbol: "sparkles"),
                        selected: model?.configured == true && model?.available == true
                    ) {
                        store.settingsTab = "ai"
                        if let presentSettings { presentSettings() } else { store.openSettings() }
                    }
                    .accessibilityIdentifier("setup-models")
                    DesktopIconTile(
                        title: "Connect your phone",
                        detail: phone.detail,
                        art: DesktopIdentityArt(symbol: "iphone"),
                        selected: phone.connected
                    ) { store.destination = .devices }
                        .accessibilityValue(phone.detail)
                        .accessibilityIdentifier("setup-iphone")
                    DesktopIconTile(
                        title: "Connect an assistant",
                        detail: assistantDetail,
                        art: DesktopIdentityArt(symbol: "link"),
                        selected: { if case .reached = assistantStatus.progress { return true }
                            return false
                        }()
                    ) { store.destination = .assistants }
                        .accessibilityIdentifier("setup-link")
                    // Optional, like the phone and assistants: never part of "You're all set".
                    if store.api != nil, store.safariCapture.progress.available {
                        DesktopSafariCaptureTile(capture: store.safariCapture) { showingSafari = true }
                    }
                }
            }
        }
        .task(id: store.apiContext?.id) { if loadStatus { await assistantStatus.observe(store.apiContext) } }
        .task { if loadStatus { await store.safariCapture.observe() } }
        .task(id: store.apiContextEpoch) {
            if loadStatus, let context = store.apiContext { await owner.load(context: context) }
        }
        .desktopPage(isPresented: $showingSafari) {
            DesktopSafariCaptureGuide(capture: store.safariCapture) { showingSafari = false }
        }
        .desktopPage(isPresented: $choosingOwner) {
            DesktopOwnerChooserView(question: owner, context: store.apiContext) { _, _ in choosingOwner = false }.environment(store)
        }
        .onChange(of: scenePhase) { if scenePhase == .active { store.apiContext?.run { scope in
            await assistantStatus.refresh(context: scope)
        } } }
        .task(id: DesktopModelObservation(api: store.api.map(ObjectIdentifier.init), revision: store.modelConfigurationRevision)) {
            guard loadStatus, let api = store.api else { return }
            await checkModel(api)
        }
    }

    @ViewBuilder private var hero: some View {
        if store.requiredSetupReady {
            DesktopStatusCard(
                kind: .ready,
                title: "You’re all set",
                message: "Your library is ready to use on this Mac."
            )
                .accessibilityIdentifier("setup-hero")
        } else if store.requiredSetupNeedsAction {
            DesktopStatusCard(
                kind: .attention,
                title: DesktopSetupRepair.attentionTitle(in: store),
                message: "Fix it below. Omnesis continues by itself."
            ).accessibilityIdentifier("setup-hero")
        } else {
            DesktopStatusCard(kind: .working, title: "Checking this Mac…", message: "This takes a few seconds.")
                .accessibilityIdentifier("setup-hero")
        }
    }

    private var phones: [DesktopDevice] {
        store.devices.filter { ($0.revokedAt == nil || $0.needsPairing == true) && ["ios", "android"].contains($0.kind) }
    }

    private func sourceDetail(_ count: Int) -> String {
        if count == 0 { return "Mail, messages, notes and more" }
        return count == 1 ? "1 source on this Mac" : "\(count) sources on this Mac"
    }

    private var modelDetail: String {
        guard let model else { return "Choose a model for Ask" }
        if model.configured, model.available { return "\(model.providerLabel) · \(model.modelName)" }
        if model.configured { return "Your model needs you" }
        return "Choose a model for Ask"
    }

    private var phoneStatus: (detail: String, connected: Bool) {
        let devices = phones
        if devices.contains(where: { $0.needsPairing == true }) {
            return (devices.count == 1 ? "Your phone needs to reconnect" : "A phone needs to reconnect", false)
        }
        if devices.contains(where: { $0.online == true }) { return ("Connected", true) }
        if !devices.isEmpty { return ("Paired, not online now", false) }
        return ("Take your library with you", false)
    }

    private var assistantDetail: String {
        switch assistantStatus.progress {
        case .none, .unknown: "ChatGPT, Claude and others"
        case .permission, .pending, .signedIn: "Finishing sign-in"
        case .reached: "Connected"
        case .reconnect: "Needs signing in again"
        }
    }

    private func checkModel(_ api: DesktopAPI) async {
        model = nil
        do {
            let observed: ModelDisplay = try await api.request("GET", "agent/model")
            guard !Task.isCancelled, store.api === api else { return }
            model = observed
        } catch { if !Task.isCancelled { model = nil } }
    }
}
