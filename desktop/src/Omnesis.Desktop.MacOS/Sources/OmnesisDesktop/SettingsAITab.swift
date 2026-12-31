// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// A page the AI tab opens inside the window.
enum DesktopAIRoute: Hashable, Identifiable {
    case capability(String)
    case provider(DesktopAIProvider)
    case signInWithChatGPT, instructions

    var id: String {
        switch self {
        case .capability(let role): "capability-" + role
        case .provider(let provider): "provider-" + provider.id
        case .signInWithChatGPT: "sign-in-with-chatgpt"
        case .instructions: "instructions"
        }
    }
}

/// The same first choice on Setup and in AI settings. Never prompt over a saved choice.
struct DesktopChatGPTInvitation: View {
    let context: DesktopAPIContext?
    let signIn: () -> Void
    var alternatives: (() -> Void)?

    static func available(_ overview: ModelsOverview, restored: Bool) -> Bool {
        guard !restored, DesktopAIReadiness.resolve(overview).state == .notSet,
              let codex = overview.inference.codex else { return false }
        return codex.runtime?.supported == true && !codex.loggedIn
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopProviderMark(brandId: "openai", symbol: "bubble.left.fill", size: 40, context: context)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text("Get answers with ChatGPT").font(DesktopDesignTokens.Typography.section)
                        .accessibilityAddTraits(.isHeader)
                    Text("Use your ChatGPT account. No API key needed.")
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                }
            }
            Text("When you ask a question, Omnesis sends it and relevant information from your library to ChatGPT.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Button("Sign In with ChatGPT", action: signIn)
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("ai-hero-sign-in")
                if let alternatives {
                    Button("Other Options", action: alternatives)
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("setup-models")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .omnesisCard()
    }
}

/// Settings › AI: what stops Omnesis from answering, if anything, what each kind of AI work uses, and the services to
/// connect.
struct DesktopModelsView: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: DesktopAISettingsModel
    @State private var route: DesktopAIRoute?
    @State private var working = false
    @State private var problem: String?
    private let loadModels: Bool

    init(
        initialOverview: ModelsOverview? = nil,
        initialCredentials: [ModelCredentialEntry] = [],
        loadModels: Bool = true,
        context: DesktopAPIContext? = nil
    ) {
        _model = State(initialValue: DesktopAISettingsModel(context: context, overview: initialOverview, credentials: initialCredentials))
        self.loadModels = loadModels
    }

    var body: some View {
        DesktopSettingsPane {
            if let overview = model.overview {
                let ready = model.readiness?.state == .ready
                let featured = DesktopAIProviderCatalog.featured(
                    overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home",
                    roleProviders: model.servicesOfOneWork
                )
                if DesktopChatGPTInvitation.available(overview, restored: store.reviewModelsAfterRestore) {
                    DesktopChatGPTInvitation(context: model.context, signIn: { route = .signInWithChatGPT })
                    let alternatives = featured.filter { $0.kind != .chatGPT }
                    if !alternatives.isEmpty { providers(alternatives, title: "Other options") }
                } else {
                    hero
                    if !ready, !featured.isEmpty { providers(featured, title: "Connect a service you already use") }
                }
                capabilities(overview)
                if ready, !featured.isEmpty { providers(featured, title: "AI services") }
                DesktopSection(title: "Standing instructions") {
                    DesktopRowGroup {
                        DesktopListRow(
                            title: "Instructions for every answer",
                            detail: "Tell Omnesis about you and how you like answers written.",
                            art: DesktopIdentityArt(symbol: "text.quote")
                        ) { route = .instructions }
                            .accessibilityIdentifier("ai-instructions")
                    }
                }
            } else {
                hero
                if model.loadProblem == nil { DesktopLoadingRows(count: 3) }
            }
        }
        .desktopPage(item: $route) { destination($0) }
        .desktopSettingsKeepsCurrent(every: { model.refreshInterval }, id: model.context?.id) {
            if loadModels { await model.load() }
        }
        .desktopKeepsModelPendingCurrent(model)
        .onChange(of: store.imageUnderstanding) { _, on in
            // The library lists the work with pictures only while the owner has it on.
            if !on, case .capability(let role) = route, DesktopImageDescriptions.readsPictures(role) { route = nil }
            if loadModels { model.context?.run { _ in await model.load() } }
        }
        .onAppear { model.observe = { [weak store] in store?.observeModelOverview($0) } }
    }

    // MARK: What needs attention

    @ViewBuilder
    private var hero: some View {
        let restored = store.reviewModelsAfterRestore
        if let readiness = model.readiness {
            switch readiness.state {
            case .ready: EmptyView()
            case .unavailable where model.starting("agent"): EmptyView()
            case .unavailable:
                DesktopStatusCard(
                    kind: .attention,
                    title: "Omnesis can’t answer right now",
                    message: "\(readiness.model) via \(readiness.provider) isn’t responding. Choose another model or reconnect the service."
                ) {
                    Button("Change Model or Service") { route = .capability("agent") }
                        .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("ai-hero-change")
                }
                .accessibilityIdentifier("ai-hero")
            case .chooseChatGPTModel:
                DesktopStatusCard(
                    kind: .attention,
                    title: "Finish setting up ChatGPT",
                    message: problem ?? "You’re signed in. Use ChatGPT to answer your questions."
                ) {
                    Button(working ? "Setting up…" : "Use ChatGPT") {
                        model.context?.run { _ in await useChatGPT() }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(working)
                    .accessibilityIdentifier("ai-hero-use-chatgpt")
                }
                .accessibilityIdentifier("ai-hero")
            case .notSet:
                DesktopStatusCard(
                    kind: .attention,
                    title: "Choose an AI model to get answers",
                    message: restored
                        ? "Your services were kept after restoring. Choose which one answers your questions."
                        : "Search works without one. Choose how Omnesis answers questions below."
                )
                .accessibilityIdentifier("ai-hero")
            }
        } else if let problem = model.loadProblem {
            DesktopStatusCard(kind: .attention, title: "AI settings aren’t available right now", message: problem)
                .accessibilityIdentifier("ai-hero")
        }
    }

    private func useChatGPT() async {
        working = true
        defer { working = false }
        do {
            try await model.useChatGPT()
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t start using ChatGPT. Try again.")
        }
    }

    // MARK: Sections

    private func providers(_ featured: [DesktopAIProvider], title: String) -> some View {
        DesktopSection(title: title) {
            DesktopRowList(items: featured) { provider in
                DesktopAIProviderRow(provider: provider, context: model.context) { route = .provider(provider) }
            }
        }
    }

    private func capabilities(_ overview: ModelsOverview) -> some View {
        DesktopSection(title: "What AI does in Omnesis") {
            DesktopRowList(items: DesktopAIRolePresentation.visible(overview)) { capability in
                DesktopAICapabilityRow(
                    capability: capability, overview: overview, setup: model.setupLine(for: capability.role),
                    progress: progress(capability.role), failing: failing(capability.role), starting: model.starting(capability.role)
                ) {
                    route = .capability(capability.role)
                }
            }
        }
    }

    /// The work waiting for a model, or how far one that works through the kept pictures has got.
    private func progress(_ role: String) -> String? {
        if let waiting = model.pending.pending(role)?.listLine { return waiting }
        switch role {
        case DesktopImageSearch.role: return model.imageSearch?.progress
        case DesktopImageDescriptions.role: return DesktopImageDescriptions.progress(model.imageDescriptions)
        default: return nil
        }
    }

    private func failing(_ role: String) -> Bool {
        switch role {
        case DesktopImageSearch.role: model.imageSearch?.status.state == .unavailable
        case DesktopImageDescriptions.role: model.imageDescriptions?.state == .unavailable
        default: false
        }
    }

    // MARK: Pages

    @ViewBuilder
    private func destination(_ route: DesktopAIRoute) -> some View {
        switch route {
        case .capability(let role): DesktopModelCapabilityPage(role: role, model: model)
        case .provider(let provider): DesktopAIProviderPage(provider: provider, model: model)
        case .signInWithChatGPT: DesktopChatGPTSignInPage(model: model, startOnArrival: true)
        case .instructions: DesktopStandingInstructionsPage(context: model.context)
        }
    }
}

/// The page for one AI service, chosen by how it connects.
struct DesktopAIProviderPage: View {
    let provider: DesktopAIProvider
    let model: DesktopAISettingsModel

    var body: some View {
        switch provider.kind {
        case .chatGPT: DesktopChatGPTSignInPage(model: model)
        case .claudeCode: DesktopClaudeCodePage(model: model)
        case .credential(let fileKey): DesktopAIKeyPage(provider: provider, target: .credential(fileKey), model: model)
        case .preset(let id): DesktopAIKeyPage(provider: provider, target: .preset(id), model: model)
        case .backend(let key): DesktopAIKeyPage(provider: provider, target: .backend(key), model: model)
        case .local: DesktopAILocalModelsPage(model: model, title: provider.name)
        case .server(let preset): DesktopAIServerPage(provider: provider, preset: preset, model: model)
        case .more: DesktopAIMoreServicesPage(model: model)
        }
    }
}

/// An AI service: its mark, name, how it connects, and whether it is connected.
struct DesktopAIProviderRow: View {
    let provider: DesktopAIProvider
    var context: DesktopAPIContext?
    let action: () -> Void

    var body: some View {
        DesktopSettingsRow(
            title: provider.name,
            detail: provider.connected ? nil : provider.detail,
            mark: DesktopProviderMark(brandId: provider.brandId, symbol: provider.symbol, size: 28, context: context),
            value: provider.connected && !provider.silent ? "Connected" : nil,
            status: provider.silent ? (.attention, "Not responding") : nil,
            confidential: provider.confidential,
            identifier: "ai-provider-" + provider.id,
            open: action
        )
    }
}

/// One kind of AI work: what it does and the model it uses. A badge appears only when that model
/// cannot be used, or while the library is setting one up.
struct DesktopAICapabilityRow: View {
    let capability: CapabilityMeta
    let overview: ModelsOverview
    /// The private model the library is setting up for this work on its own, while it is unassigned.
    var setup: (setup: DesktopLocalModelSetup, line: String)?
    /// How far the work itself is, in place of what it does.
    var progress: String?
    /// The work itself is not getting done, though its model is listed as available.
    var failing = false
    /// The model was just chosen and is still loading.
    var starting = false
    let action: () -> Void

    private var assigned: ModelDisplay? {
        overview.assignmentDisplays[capability.role].flatMap { $0.configured ? $0 : nil }
    }

    private var broken: Bool { capability.brokenModelReason(in: overview) != nil }

    private var value: String? {
        if let assigned {
            let model = DesktopAIProviderCatalog.plainModelName(assigned.modelName)
            return model + " · " + DesktopAIProviderCatalog.plainProviderName(assigned.providerLabel)
        }
        return broken || setup?.setup.settingUp == true ? nil : "Not set up"
    }

    private var status: (DesktopStatusKind, String)? {
        if broken { return (.attention, "Unavailable") }
        if starting { return (.working, "Starting") }
        if let assigned {
            if assigned.available, !failing { return nil }
            let assignment = overview.inference.assignments[capability.role]
            if !assigned.available, assignment?.saysWhatToDo == true { return (.attention, "Unavailable") }
            let builtIn = assignment?.nativeRuntime != nil
            return (.attention, builtIn && !assigned.available ? "Can’t run yet" : "Not responding")
        }
        return setup?.setup.settingUp == true ? (.working, "Setting up") : nil
    }

    var body: some View {
        let presentation = DesktopAIRolePresentation.presentation(for: capability)
        DesktopSettingsRow(
            title: presentation.title,
            detail: capability.modelChoiceLabel(in: overview) ?? (assigned == nil ? setup?.line : nil) ?? progress ?? presentation.detail,
            symbol: presentation.symbol,
            value: value,
            status: status,
            confidential: assigned?.confidential == true,
            identifier: "model-capability-" + capability.role,
            open: action
        )
    }
}

#Preview("AI · Light") {
    DesktopModelsView(loadModels: false).environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .light)
        .frame(width: 860, height: 700)
}

#Preview("AI · Dark") {
    DesktopModelsView(loadModels: false).environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .dark)
        .frame(width: 860, height: 700)
}
