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
                Button("Sign in with ChatGPT", action: signIn)
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("ai-hero-sign-in")
                if let alternatives {
                    Button("Other options", action: alternatives)
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("setup-models")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .omnesisCard()
    }
}

/// Settings › AI: whether Omnesis can answer, what each kind of AI work uses, and the services to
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
                    overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home"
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
        .onAppear { model.observe = { [weak store] in store?.observeModelOverview($0) } }
    }

    // MARK: Hero

    @ViewBuilder
    private var hero: some View {
        let restored = store.reviewModelsAfterRestore
        if let readiness = model.readiness {
            switch readiness.state {
            case .ready:
                DesktopStatusCard(
                    kind: .ready,
                    title: "Omnesis can answer questions",
                    message: "Using \(readiness.model) via \(readiness.provider)"
                ) {
                    Button("Change model or service") { route = .capability("agent") }.accessibilityIdentifier("ai-hero-change")
                }
                .accessibilityIdentifier("ai-hero")
            case .unavailable:
                DesktopStatusCard(
                    kind: .attention,
                    title: "Omnesis can’t answer right now",
                    message: "\(readiness.model) via \(readiness.provider) isn’t responding. Choose another model or reconnect the service."
                ) {
                    Button("Change model or service") { route = .capability("agent") }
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
        } else {
            DesktopStatusCard(kind: .working, title: "Checking your AI setup…").accessibilityIdentifier("ai-hero")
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
            DesktopTileGrid(minimum: 150) {
                ForEach(featured) { provider in
                    DesktopAIProviderTile(provider: provider, context: model.context) { route = .provider(provider) }
                }
            }
        }
    }

    private func capabilities(_ overview: ModelsOverview) -> some View {
        DesktopSection(title: "What AI does in Omnesis") {
            DesktopTileGrid(minimum: 220) {
                ForEach(DesktopAIRolePresentation.visible(overview)) { capability in
                    DesktopAICapabilityCard(
                        capability: capability, overview: overview, context: model.context,
                        setup: model.setupLine(for: capability.role),
                        progress: capability.role == DesktopImageSearch.role ? model.imageSearch?.progress : nil,
                        failing: capability.role == DesktopImageSearch.role && model.imageSearch?.status.state == .unavailable
                    ) {
                        route = .capability(capability.role)
                    }
                }
            }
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
        case .credential(let fileKey): DesktopAIKeyPage(provider: provider, target: .credential(fileKey), model: model)
        case .preset(let id): DesktopAIKeyPage(provider: provider, target: .preset(id), model: model)
        case .local: DesktopAILocalModelsPage(model: model, title: provider.name)
        case .server(let preset): DesktopAIServerPage(provider: provider, preset: preset, model: model)
        case .more: DesktopAIMoreServicesPage(model: model)
        }
    }
}

/// A tile for an AI service: its mark, name, how it connects, and a check once connected.
struct DesktopAIProviderTile: View {
    let provider: DesktopAIProvider
    var context: DesktopAPIContext?
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(alignment: .top) {
                    DesktopProviderMark(brandId: provider.brandId, symbol: provider.symbol, size: 32, context: context)
                    Spacer()
                    if provider.connected {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success)
                            .font(.system(size: 16, weight: .semibold))
                    }
                }
                Text(provider.name).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                Text(provider.connected ? "Connected" : provider.detail)
                    .font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(provider.connected ? DesktopTheme.success : DesktopTheme.secondary)
                    .lineLimit(2).multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 92, alignment: .topLeading)
            .padding(DesktopDesignTokens.Space.medium)
            .background(hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
                .strokeBorder(provider.connected ? DesktopTheme.success.opacity(0.45) : DesktopTheme.border))
            .contentShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(provider.connected ? "\(provider.name), connected" : "\(provider.name), \(provider.detail)")
        .accessibilityIdentifier("ai-provider-" + provider.id)
    }
}

/// One kind of AI work: what it does, whether it is set up, and the model it uses.
struct DesktopAICapabilityCard: View {
    let capability: CapabilityMeta
    let overview: ModelsOverview
    var context: DesktopAPIContext?
    /// The private model the library is setting up for this work on its own, while it is unassigned.
    var setup: (setup: DesktopLocalModelSetup, line: String)?
    /// How far the work itself is, in place of what it does.
    var progress: String?
    /// The work itself is not getting done, though its model is listed as available.
    var failing = false
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        let presentation = DesktopAIRolePresentation.presentation(for: capability)
        let display = overview.assignmentDisplays[capability.role]
        let configured = display?.configured == true
        let status: (DesktopStatusKind, String) = capability.unresolvedModelReason(in: overview) != nil
            ? (.attention, "Unavailable") : configured
            ? (display?.available == true && !failing ? (.ready, "Ready") : (.attention, "Not responding"))
            : setup?.setup.settingUp == true ? (.working, "Setting up") : (.off, "Not set up")
        Button(action: action) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(alignment: .top) {
                    Image(systemName: presentation.symbol).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(DesktopTheme.accent)
                        .frame(width: 30, height: 30)
                        .background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                    Spacer()
                    DesktopStatusBadge(kind: status.0, label: status.1, compact: true)
                }
                Text(presentation.title).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                if let choice = capability.modelChoiceLabel(in: overview) {
                    Text(choice).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).foregroundStyle(DesktopTheme.accent)
                } else if !capability.defaultsToAgent || overview.modelSettings[capability.role]?.assignment == nil {
                    Text(progress ?? presentation.detail).font(DesktopDesignTokens.Typography.secondary)
                        .foregroundStyle(DesktopTheme.secondary).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Rectangle().fill(DesktopTheme.separator).frame(height: 1)
                HStack(spacing: 6) {
                    if let display, configured {
                        DesktopProviderMark(brandId: display.providerId, size: 16, context: context)
                        Text(DesktopAIProviderCatalog.plainModelName(display.modelName))
                            .font(DesktopDesignTokens.Typography.metadata.weight(.medium)).lineLimit(1)
                        Text(DesktopAIProviderCatalog.plainProviderName(display.providerLabel))
                            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                    } else if let setup {
                        Text(setup.line).font(DesktopDesignTokens.Typography.metadata)
                            .foregroundStyle(DesktopTheme.secondary).lineLimit(2)
                            .accessibilityIdentifier("model-setup-" + capability.role)
                    } else {
                        Text("Choose a model").font(DesktopDesignTokens.Typography.metadata.weight(.medium))
                            .foregroundStyle(DesktopTheme.accent)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 148, alignment: .topLeading)
            .padding(DesktopDesignTokens.Space.regular)
            .background(hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .contentShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(presentation.title), \(status.1)")
        .accessibilityValue([capability.modelChoiceLabel(in: overview), progress, accessibilityDetail].compactMap(\.self)
            .joined(separator: " · "))
        .accessibilityIdentifier("model-capability-" + capability.role)
    }

    private var accessibilityDetail: String {
        if let display = overview.assignmentDisplays[capability.role], display.configured {
            return "\(DesktopAIProviderCatalog.plainModelName(display.modelName)) · \(DesktopAIProviderCatalog.plainProviderName(display.providerLabel))"
        }
        return setup?.line ?? "Choose a model"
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
