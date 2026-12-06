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
    @Environment(\.scenePhase) private var scenePhase
    var presentSettings: (() -> Void)?
    var loadStatus = true

    var body: some View {
        DesktopPage(title: "Setup", width: DesktopDesignTokens.Layout.readingWidth) {
            hero
            if let connected = store.accountConnected, !store.requiredSetupReady { DesktopAccountConnectedNote(progress: connected) }
            DesktopSection(title: "This Mac") { DesktopSetupReadinessView() }
            DesktopSection(title: "Next") {
                DesktopTileGrid(minimum: 150) {
                    DesktopIconTile(
                        title: "Add your sources",
                        detail: sourceDetail,
                        art: DesktopIdentityArt(symbol: "square.stack.3d.up"),
                        selected: !store.sources.isEmpty
                    ) { store.destination = .sources }
                        .accessibilityIdentifier("setup-sources")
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
                        detail: phoneDetail,
                        art: DesktopIdentityArt(symbol: "iphone"),
                        selected: phones.contains { $0.online == true && $0.needsPairing != true }
                    ) { store.destination = .devices }
                        .accessibilityIdentifier("setup-iphone")
                    DesktopIconTile(
                        title: "Use in an assistant",
                        detail: assistantDetail,
                        art: DesktopIdentityArt(symbol: "link"),
                        selected: { if case .reached = assistantStatus.progress { return true }
                            return false
                        }()
                    ) { store.destination = .assistants }
                        .accessibilityIdentifier("setup-link")
                }
            }
        }
        .task(id: store.apiContext?.id) { if loadStatus { await assistantStatus.observe(store.apiContext) } }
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
            DesktopStatusCard(kind: .ready, title: "You’re all set", message: "Omnesis is collecting on this Mac.")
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

    private var sourceDetail: String {
        let count = store.sources.count
        if count == 0 { return "Mail, messages, notes and more" }
        return count == 1 ? "1 source" : "\(count) sources"
    }

    private var modelDetail: String {
        guard let model else { return "Choose an AI model" }
        if model.configured, model.available { return "\(model.providerLabel) · \(model.modelName)" }
        if model.configured { return "Your model needs you" }
        return "Choose an AI model"
    }

    private var phoneDetail: String {
        if phones.contains(where: { $0.needsPairing == true }) { return "Your phone needs to reconnect" }
        if phones.contains(where: { $0.online == true }) { return "Connected" }
        if !phones.isEmpty { return "Paired, not online now" }
        return "Take your library with you"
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
