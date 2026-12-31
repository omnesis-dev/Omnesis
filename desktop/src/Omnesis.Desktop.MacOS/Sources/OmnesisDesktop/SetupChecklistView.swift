// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The Setup page: whether this Mac is ready in one line, the checklist behind it, then the optional
/// next steps as tiles.
struct DesktopSetupChecklist: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: ModelDisplay?
    @State private var overview: ModelsOverview?
    @State private var signingIn: DesktopAISettingsModel?
    @State private var assistantStatus = DesktopAssistantConnections()
    @State private var owner: DesktopOwnerQuestion
    @State private var choosingOwner = false
    @State private var showingSafari = false
    @Environment(\.scenePhase) private var scenePhase
    var presentSettings: (() -> Void)?
    var loadStatus = true

    @MainActor init(
        presentSettings: (() -> Void)? = nil, loadStatus: Bool = true, owner: DesktopOwnerQuestion? = nil,
        initialOverview: ModelsOverview? = nil
    ) {
        _overview = State(initialValue: initialOverview)
        self.presentSettings = presentSettings
        self.loadStatus = loadStatus
        _owner = State(initialValue: owner ?? DesktopOwnerQuestion())
    }

    var body: some View {
        let libraryDetail = sourceDetail(store.sources.count)
        let phone = phoneStatus
        DesktopPage(title: "Setup", width: DesktopDesignTokens.Layout.readingWidth) {
            hero
            if store.requiredSetupReady { invitation }
            if let connected = store.accountConnected, !store.requiredSetupReady { DesktopAccountConnectedNote(progress: connected) }
            DesktopSection(title: "This Mac") { DesktopSetupReadinessView() }
            DesktopOwnerQuestionCard(question: owner, choose: { choosingOwner = true }) { _, _ in
                store.destination = .people
            }
            if loadStatus, let context = store.apiContext {
                DesktopInstallationReporting(context: context, noticeOnly: true).id(context.id)
            }
            // Every step needs the library, and which are done is not known without it.
            if !store.awaitsOtherComputer { optionalSteps(libraryDetail, phone) }
        }
        .task(id: store.apiContext?.id) { if loadStatus { await assistantStatus.observe(store.apiContext) } }
        .task { if loadStatus { await store.safariCapture.observe() } }
        .task(id: store.apiContextEpoch) {
            if loadStatus, let context = store.apiContext { await owner.load(context: context) }
        }
        .desktopPage(item: $signingIn) { settings in
            DesktopChatGPTSignInPage(model: settings, startOnArrival: true)
        }
        .onChange(of: store.apiContextEpoch) { signingIn = nil }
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
            guard loadStatus else { return }
            overview = nil
            model = nil
            if let context = store.apiContext { await checkModel(context) }
        }
    }

    private func optionalSteps(_ libraryDetail: String, _ phone: (detail: String, paired: Bool)) -> some View {
        DesktopSection(title: "Optional steps") {
            if !store.requiredSetupReady { invitation }
            DesktopTileGrid(minimum: 150) {
                // A Mac that only uses its library has nothing of its own to add.
                if !store.state.usesLibraryOnly {
                    DesktopIconTile(
                        title: "Add your sources",
                        detail: libraryDetail,
                        art: DesktopIdentityArt(symbol: "square.stack.3d.up"),
                        selected: !store.sources.isEmpty, symbolTint: DesktopTheme.accent
                    ) { store.destination = .sources }
                        .accessibilityValue(libraryDetail)
                        .accessibilityIdentifier("setup-sources")
                }
                if !offerChatGPT {
                    DesktopIconTile(
                        title: "Set up answers",
                        detail: modelDetail,
                        art: DesktopIdentityArt(symbol: "sparkles"),
                        selected: model?.configured == true && model?.available == true,
                        symbolTint: DesktopTheme.violet, action: openAISettings
                    )
                    .accessibilityValue(modelDetail)
                    .accessibilityIdentifier("setup-models")
                }
                DesktopIconTile(
                    title: "Connect your phone",
                    detail: phone.detail,
                    art: DesktopIdentityArt(symbol: "iphone"),
                    selected: phone.paired, symbolTint: DesktopTheme.mint
                ) { store.destination = .devices }
                    .accessibilityValue(phone.detail)
                    .accessibilityIdentifier("setup-iphone")
                DesktopIconTile(
                    title: "Connect an assistant",
                    detail: assistantDetail,
                    art: DesktopIdentityArt(symbol: "link"),
                    selected: { if case .reached = assistantStatus.progress { return true }
                        return false
                    }(), symbolTint: DesktopTheme.rose
                ) { store.destination = .assistants }
                    .accessibilityValue(assistantDetail)
                    .accessibilityIdentifier("setup-link")
                // Optional, like the phone and assistants: never part of "You're all set".
                if store.api != nil, store.safariCapture.progress.available {
                    DesktopSafariCaptureTile(capture: store.safariCapture) { showingSafari = true }
                }
            }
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
        } else if store.awaitsOtherComputer, DesktopSetupRepair.first(in: store) == .sources {
            DesktopStatusCard(
                kind: .attention,
                title: "Your library can’t be reached",
                message: "It is kept on another computer. This Mac connects again by itself."
            ).accessibilityIdentifier("setup-hero")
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
        return count == 1 ? "1 source in your library" : "\(count) sources in your library"
    }

    @ViewBuilder private var invitation: some View {
        if let overview, offerChatGPT {
            DesktopChatGPTInvitation(context: store.apiContext, signIn: {
                let settings = DesktopAISettingsModel(context: store.apiContext, overview: overview)
                settings.observe = { [weak store] in store?.observeModelOverview($0) }
                signingIn = settings
            }, alternatives: openAISettings)
        }
    }

    private var offerChatGPT: Bool {
        guard let overview else { return false }
        return DesktopChatGPTInvitation.available(overview, restored: store.reviewModelsAfterRestore)
    }

    private func openAISettings() {
        store.settingsTab = "ai"
        if let presentSettings { presentSettings() } else { store.openSettings() }
    }

    private var modelDetail: String {
        guard let model else { return "Choose a model for Ask" }
        if model.configured, model.available { return "\(DesktopAIProviderCatalog.plainProviderName(model.providerLabel)) · \(model.modelName)" }
        if model.configured { return "Your model needs you" }
        return "Choose a model for Ask"
    }

    private var phoneStatus: (detail: String, paired: Bool) {
        let devices = phones
        let paired = devices.contains { $0.needsPairing != true && $0.revokedAt == nil }
        if devices.contains(where: { $0.needsPairing == true }) {
            return (devices.count == 1 ? "Your phone needs to reconnect" : "A phone needs to reconnect", paired)
        }
        if devices.contains(where: { $0.online == true }) { return ("Connected", true) }
        if !devices.isEmpty { return ("Paired, currently offline", true) }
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

    private func checkModel(_ context: DesktopAPIContext) async {
        if let current = try? await context.perform({ try await $0.admin.modelOverview() }) {
            guard !Task.isCancelled, context.isCurrent else { return }
            overview = current
            model = current.assignmentDisplays["agent"]
        } else {
            guard !Task.isCancelled, context.isCurrent else { return }
            // A connection without admin access can still report its answer model.
            let observed: ModelDisplay? = try? await context.request("GET", "agent/model")
            guard !Task.isCancelled, context.isCurrent else { return }
            model = observed
        }
    }
}
