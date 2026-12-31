// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import SwiftUI

struct DesktopDraftObservation: Equatable {
    let context: ObjectIdentifier?
    let request: UUID?

    /// One observed callback may act only for its captured context and request.
    @MainActor @discardableResult
    func apply(
        to chat: DesktopChat,
        context: DesktopAPIContext?,
        currentContext: DesktopAPIContext?,
        router: DesktopActionRouter,
        didPrepare: () -> Void
    )
        -> Bool {
        guard self.context == context.map(ObjectIdentifier.init), context === currentContext,
              request == router.pending?.id else { return false }
        guard let context, context.isCurrent else { chat.detach()
            return false
        }
        chat.attach(context.api, context: context)
        guard let pending = router.pending else { return false }
        chat.prepareLocalDraft(question: pending.question)
        didPrepare()
        let sends = router.sendsOnArrival(pending)
        guard router.consume(pending) else { return false }
        // A question just asked from Spotlight or Siri was already asked: send it instead of leaving it in the composer.
        if sends { chat.sendPreparedDraft(in: context) }
        return true
    }
}

struct DesktopModelObservation: Equatable {
    let api: ObjectIdentifier?
    let revision: Int
    var context: ObjectIdentifier?
}

struct DesktopAskView: View {
    @Environment(DesktopStore.self) private var store
    private let initialChat: DesktopChat?
    private let scrollObservation: (@Sendable (DesktopChatScrollObservation) -> Void)?

    @MainActor init(initialChat: DesktopChat? = nil, scrollObservation: (@Sendable (DesktopChatScrollObservation) -> Void)? = nil) {
        self.initialChat = initialChat
        self.scrollObservation = scrollObservation
    }

    var body: some View {
        let context = store.apiContext
        DesktopAskContent(context: context, chat: initialChat ?? store.askChat(for: context), scrollObservation: scrollObservation)
            .id(context.map(ObjectIdentifier.init))
    }
}

/// The chat and its callbacks belong to one immutable library context.
private struct DesktopAskContent: View {
    private let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.displayScale) private var displayScale
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.desktopLibraryNavigator) private var navigator
    private let chat: DesktopChat
    /// This page's claim on the chat, so a page SwiftUI replaced cannot detach it from its successor.
    @State private var presence = UUID()
    private var artwork: DesktopSourceArtwork {
        store.sourceArtwork
    }

    @State private var navigation = AskNavigation()
    @FocusState private var composerFocused: Bool
    @State private var activityVisible = false
    @State private var followingLatest = true
    @State private var scroller: AskTranscriptScroller
    @State private var transcriptRows = AskTranscriptRows()
    @State private var prependRequest: UUID?

    @MainActor init(
        context: DesktopAPIContext?,
        chat: DesktopChat,
        scrollObservation: (@Sendable (DesktopChatScrollObservation) -> Void)?
    ) {
        self.context = context
        self.chat = chat
        _scroller = State(initialValue: AskTranscriptScroller(observation: scrollObservation))
    }

    private var engine: AgentCoordinator {
        chat.engine
    }

    var body: some View {
        GeometryReader { geometry in
            let layout = DesktopChatLayout(
                width: geometry.size.width, sourcesRequested: navigation.showsSources,
                cited: !engine.trailAnnotations.byDoc.isEmpty || !engine.recordCitations.isEmpty
            )
            HStack(spacing: 0) {
                if chat.sidebarRequest != nil {
                    VStack(alignment: .leading, spacing: 16) {
                        if let failure = chat.failure {
                            Label(failure, systemImage: "wifi.exclamationmark").foregroundStyle(DesktopTheme.secondary)
                        }
                        DesktopLoadingRows(count: 4, style: .chat)
                            .accessibilityLabel("Opening conversation")
                            .accessibilityIdentifier("chat-history-loading")
                    }
                    .padding(.horizontal, 32).padding(.vertical, 24)
                    .frame(maxWidth: 760, maxHeight: .infinity, alignment: .top)
                    .clipped()
                } else {
                    reading.frame(width: layout.readingWidth).frame(maxHeight: .infinity)
                        .background { if landing { AskLandingBackground() } }
                        .clipped().opacity(layout.showsReading ? 1 : 0)
                        .accessibilityHidden(!layout.showsReading).allowsHitTesting(layout.showsReading).disabled(!layout.showsReading)
                    if layout.showsSources {
                        if layout.showsReading {
                            Rectangle().fill(DesktopTheme.border).frame(width: DesktopChatLayout.separatorWidth)
                        }
                        DesktopChatSourcesView(close: layout.docked ? nil : { navigation.showsSources = false })
                            .frame(width: layout.sourcesWidth).frame(maxHeight: .infinity).clipped()
                    }
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
            .onChange(of: layout.showsReading, initial: true) { composerFocused = layout.showsReading }
            .onChange(of: layout.docked, initial: true) { navigation.sourcesDocked = layout.docked }
            .toolbar {
                // The system draws these, not the look a page gives its own buttons.
                ToolbarItemGroup(placement: .primaryAction) {
                    if chat.sidebarRequest == nil, !layout.docked, !engine.citations.isEmpty || !engine.recordCitations.isEmpty {
                        Button("Sources", systemImage: "doc.text.magnifyingglass") { navigation.showsSources.toggle() }
                            .accessibilityIdentifier("chat-evidence").help("Read the documents this conversation cites")
                            .disabled(chat.opening).buttonStyle(.automatic)
                    }
                    Button("New Conversation", systemImage: "square.and.pencil") { startConversation() }
                        .accessibilityIdentifier("chat-new").help("New Conversation").buttonStyle(.automatic)
                }
            }
            .onChange(of: DesktopDraftObservation(
                context: context.map(ObjectIdentifier.init), request: DesktopActionRouter.shared.pending?.id
            ), initial: true) { _, observation in
                observation.apply(to: chat, context: context, currentContext: store.apiContext, router: .shared) {
                    navigation.showsSources = false
                    composerFocused = layout.showsReading
                }
            }
        }
        .environment(chat)
        .environment(chat.engine)
        .environment(artwork)
        .environment(navigation)
        .omnesisTheme()
        .foregroundStyle(DesktopTheme.ink).tint(DesktopTheme.primary).background(DesktopTheme.canvas)
        .navigationTitle("Ask Omnesis")
        // A chosen citation opens as a library page; the request is cleared so it can be chosen again.
        .onChange(of: navigation.document) { _, ref in
            guard let ref else { return }
            navigation.document = nil
            navigator?.open(.document(DesktopDocumentSelection(
                id: ref.documentId, title: ref.title ?? "Document", originalURL: ref.url.flatMap(URL.init(string:))
            )))
        }
        .task(id: chat.sidebarRequest) { [request = chat.sidebarRequest] in
            guard let request, let context, store.apiContext === context else { return }
            chat.resumeSelection(request, in: context)
        }
        .task(id: DesktopModelObservation(
            api: context.map { ObjectIdentifier($0.api) }, revision: store.modelConfigurationRevision,
            context: context.map(ObjectIdentifier.init)
        )) {
            guard let context, context.isCurrent, store.apiContext === context else { return }
            chat.attach(context.api, context: context)
            async let art: Void = artwork.load(from: context.api)
            // Checked once here and on every Settings change, sharing the check binding started; the conversation
            // stream checks again while none can answer.
            await chat.checkModel(context.api, revision: store.modelConfigurationRevision)
            // Settings' rule decides which services carry a maker's logo.
            if let logoId = chat.model.flatMap({ DesktopProviderMark.logoId($0.providerId) }) {
                await artwork.loadProviderMark(logoId, from: context.api)
            }
            await art
        }
        .task(id: [engine.sessionId, chat.sessionId]) {
            // Queued follow-ups and the agent's open question come from the conversation's controls.
            // A stored transcript read without a live session has no controls to poll.
            guard engine.sessionId != nil, chat.sessionId != nil else { return }
            while !Task.isCancelled {
                let supported = await engine.refreshConversationControls()
                do { try await Task.sleep(for: .seconds(supported ? 2 : 60)) } catch { return }
            }
        }
        .onChange(of: chat.conversationId) { scroller.resetConversation() }
        .onChange(of: store.api.map(ObjectIdentifier.init)) { scroller.resetGeometry() }
        .onChange(of: chat.opening) { if chat.opening { navigation.showsSources = false } }
        .onChange(of: chat.announcementRevision) { AccessibilityNotification.Announcement(chat.announcement).post() }
        .onChange(of: scenePhase, initial: true) {
            engine.appActiveChanged(scenePhase == .active)
            if scenePhase == .active { chat.requestModelCheck(in: context) }
        }
        .onAppear {
            chat.present(by: presence)
            engine.agentSurfaceVisibilityChanged(true)
        }
        .onDisappear {
            if chat.dismiss(by: presence) { engine.agentSurfaceVisibilityChanged(false) }
        }
    }

    // MARK: - Reading column

    private var landing: Bool { !chat.hasTranscript && !chat.opening && !chat.needsModel }

    private var reading: some View {
        VStack(spacing: 0) {
            if chat.hasTranscript || chat.opening && engine.transcriptLoading {
                transcript
            } else {
                if landing, let model = chat.model, model.configured, model.available {
                    AskModelHeader(model: model, centered: true).padding(.top, DesktopDesignTokens.Space.regular)
                }
                Spacer(minLength: DesktopDesignTokens.Space.regular)
                emptyState
            }
            notices
            // Stays while no model is chosen, so a question started elsewhere is kept until one can answer it.
            AskComposer(context: context, focus: $composerFocused, placeholder: placeholder)
                .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth)
                .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
            if chat.hasTranscript {
                // The stored answers do not say which model wrote each one, so the line names only who answers next.
                VStack(spacing: 0) {
                    if let model = chat.model, model.configured, model.available { AskModelHeader(model: model, next: true) }
                }
                .padding(.top, DesktopDesignTokens.Space.small)
                .padding(.bottom, DesktopDesignTokens.Space.regular)
            } else {
                Spacer(minLength: DesktopDesignTokens.Space.wide)
            }
        }
    }

    private var placeholder: String {
        switch engine.conversationOrigin?.kind {
        case "task": "Ask about this task…"
        case "daily_brief": "Reply about today's brief…"
        default: "Ask Omnesis…"
        }
    }

    @ViewBuilder private var emptyState: some View {
        if chat.needsModel {
            AskChooseModelCard(chosen: chat.model).padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
                .padding(.bottom, DesktopDesignTokens.Space.section)
        } else {
            VStack(spacing: 26) {
                DesktopBlueMark(size: 100)
                Text("Ask Omnesis about your library")
                    .font(.system(size: 21, weight: .semibold)).multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-empty-title").accessibilityAddTraits(.isHeader)
                if store.sourcesLoaded, store.sources.isEmpty {
                    Text(store.state.usesLibraryOnly ? DesktopSourceSetupAction.useOnlyMessage :
                        "Add your first source to give Omnesis information to search. Your originals stay where they are.")
                        .font(DesktopDesignTokens.Typography.body).lineSpacing(4)
                        .foregroundStyle(DesktopTheme.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
                    DesktopSourceSetupAction()
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
            .padding(.bottom, DesktopDesignTokens.Space.section).frame(maxWidth: .infinity)
        }
    }

    private var transcript: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    // Loaded cursor pages remain materialized so native row anchors survive a prepend.
                    // Further pages are requested only when their header enters the viewport.
                    VStack(alignment: .leading, spacing: 28) {
                        if chat.opening, !chat.hasTranscript {
                            DesktopLoadingRows(count: 4, style: .chat).accessibilityLabel("Opening conversation")
                        }
                        if engine.hasOlderMessages {
                            AskActivityIndicator().frame(maxWidth: .infinity).padding(.vertical, 8)
                                .onGeometryChange(for: Bool.self) { geometry in
                                    guard let height = geometry.bounds(of: .named("chat-scroll"))?.height, height > 0 else { return false }
                                    let frame = geometry.frame(in: .named("chat-scroll"))
                                    return frame.maxY > 0 && frame.minY < height
                                } action: { visible in
                                    if visible { Task { await loadEarlierMessages() } }
                                }
                                .accessibilityLabel("Loading earlier messages")
                        }
                        if let origin = engine.conversationOrigin { AskOriginCard(origin: origin) }
                        ForEach(chat.visibleTurns) { turn in
                            AskTurnView(turn: turn).equatable()
                                .environment(
                                    \.askTranscriptTextRegistration,
                                    AskTranscriptTextRegistration(rowID: turn.id, rows: transcriptRows)
                                )
                                .background(AskTranscriptRowMarker(id: turn.id, rows: transcriptRows))
                                .id(turn.id)
                        }
                        if engine.workingIndicatorActive || (chat.opening && chat.sendingFirst), !activityVisible {
                            AskWorkingIndicator(version: engine.transcriptVersion).padding(.leading, 26)
                        }
                        if !engine.planItems.isEmpty { AskPlanPanel(items: engine.planItems) }
                        if engine.isResearchWorkspaceActive { AskResearchWorkspace(panels: engine.researchPanels) }
                    }
                    .padding(.horizontal, 32).padding(.vertical, 24)
                    // Only the visibility of Jump belongs in SwiftUI. Publishing every pixel of
                    // growth back into the page invalidates the entire layout as each line wraps.
                    .background(AskLiveScroll(scroller: scroller, displayScale: displayScale) { snapshot in
                        if followingLatest != snapshot.followsLatest { followingLatest = snapshot.followsLatest }
                    })
                    .frame(maxWidth: 760).frame(maxWidth: .infinity)
                }
                .onPreferenceChange(AskActivityVisible.self) { activityVisible = $0 }
                .scrollBounceBehavior(.basedOnSize)
                .accessibilityIdentifier("chat-transcript").coordinateSpace(name: "chat-scroll")
                .onChange(of: prependRequest) { _, request in
                    guard let request else { return }
                    prependRequest = nil
                    scroller.restorePrepend(request)
                }
                .onChange(of: engine.pendingReadingAnchor, initial: true) {
                    // A reopened conversation starts at the top of the reply not yet read; a turn
                    // already in flight follows the bottom instead.
                    guard engine.pendingReadingAnchor != nil, let anchor = engine.takeReadingAnchor(), !engine.busy else { return }
                    if scroller.view?.transcriptFits == true { return }
                    scroller.beginReadingEarlier()
                    proxy.scrollTo(anchor, anchor: .top)
                }
            }
            HStack {
                Spacer()
                if !followingLatest {
                    Button("Jump to Latest", systemImage: "arrow.down") { scroller.jumpToLatest()
                    }.buttonStyle(DesktopButtonStyle())
                        .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: 8))
                        .accessibilityIdentifier("chat-jump-latest")
                        .help("Return to the latest message")
                }
            }.frame(height: 34).padding(.horizontal, 24).padding(.bottom, 8)
        }
    }

    private func loadEarlierMessages() async {
        let engine = engine, session = engine.sessionId, context = context, store = store, scroller = scroller
        let chat = chat, revision = chat.attachRevision
        let current: @MainActor () -> Bool = {
            engine.sessionId == session && chat.attachRevision == revision && store.apiContext === context && (context?.isCurrent ?? true)
        }
        var operation: UUID?
        var existingRows: Set<String> = []
        let loaded = await engine.loadOlderMessages(beforePrepend: {
            guard current() else { return }
            existingRows = Set(engine.turns.map(\.id))
            operation = scroller.capturePrepend(rows: transcriptRows, isCurrent: current)
        })
        if !loaded, current(), engine.olderMessagesFailed { chat.failure = DesktopChat.earlierFailure }
        if loaded, chat.failure == DesktopChat.earlierFailure { chat.failure = nil }
        guard let operation else { return }
        guard loaded, current() else { scroller.cancelPrepend(operation)
            return
        }
        let expected = Dictionary(uniqueKeysWithValues: engine.turns.prefix { !existingRows.contains($0.id) }.map { turn in
            let textParts: Int = switch turn {
            case .user: 0
            case .assistant(let answer):
                answer.parts.reduce(0) { count, part in
                    if case .text = part { return count + 1 }
                    return count
                }
            }
            return (turn.id, textParts)
        })
        scroller.preparePrepend(operation, expecting: expected)
        prependRequest = operation
    }

    /// One plain sentence about the state of the conversation, when there is something to say.
    private var notices: some View {
        Group {
            if chat.opening {
                if !chat.sendingFirst, !engine.turns.isEmpty || !engine.transcriptLoading {
                    AskActivityIndicator(label: "Opening conversation…")
                }
            } else if let failure = chat.terminalFailure {
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Text(failure).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    Button("Start a New Conversation") { startConversation(asking: chat.input) }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("chat-start-new")
                }
            } else if chat.waitingToSend, chat.needsModel || chat.modelCheckFailure != nil {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                    if chat.needsModel, chat.hasTranscript { AskChooseModelCard(chosen: chat.model, compact: true) }
                    Label("Omnesis will send your question as soon as an AI model can answer it.", systemImage: "clock")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("chat-held-question")
                }
            } else if chat.needsModel, chat.hasTranscript {
                AskChooseModelCard(chosen: chat.model, compact: true)
            } else if let failure = chat.modelCheckFailure ?? chat.failure {
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
                    Label(failure, systemImage: chat.canDismissFailure ? "exclamationmark.triangle" : "wifi.exclamationmark")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("chat-notice")
                    if chat.canDismissFailure {
                        Spacer(minLength: 0)
                        Button("Close", systemImage: "xmark") { chat.failure = nil }
                            .labelStyle(.iconOnly).buttonStyle(DesktopButtonStyle(iconOnly: true)).help("Close")
                            .accessibilityIdentifier("chat-notice-close")
                    }
                }
            }
        }
        .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
        .padding(.bottom, DesktopDesignTokens.Space.medium)
    }

    /// Starts again, with the words not sent yet when the conversation they were written in cannot go on.
    private func startConversation(asking question: String? = nil) {
        if question != nil { chat.input = "" }
        DesktopActionRouter.shared.enqueue(question: question)
    }
}

/// No AI model can answer yet. One sentence and one way to fix it; Ask notices the new model by itself.
private struct AskChooseModelCard: View {
    @Environment(DesktopStore.self) private var store
    let chosen: ModelDisplay?
    var compact = false

    var body: some View {
        let silent = chosen.flatMap(AskModelHeader.notResponding)
        if compact {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: "sparkles").foregroundStyle(DesktopTheme.accent)
                Text((silent ?? "Choose an AI model to keep asking.") + " You can still read this conversation.")
                    .font(DesktopDesignTokens.Typography.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                button
            }
            .padding(DesktopDesignTokens.Space.medium)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        } else {
            VStack(spacing: DesktopDesignTokens.Space.regular) {
                Image(systemName: "sparkles").font(.system(size: 26, weight: .medium)).foregroundStyle(DesktopTheme.accent)
                    .frame(width: 56, height: 56).background(DesktopTheme.accent.opacity(0.12), in: Circle())
                    .accessibilityHidden(true)
                Text(silent == nil ? "Choose an AI model to get answers" : "Omnesis can’t answer right now")
                    .font(DesktopDesignTokens.Typography.pageTitle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-empty-title").accessibilityAddTraits(.isHeader)
                Text(
                    silent.map { $0 + " Until it does, or you choose another model, you can still search your library and read past conversations." } ??
                        "Omnesis uses an AI model to answer questions about your information. Until you choose one, you can still search your library and read past conversations."
                )
                .font(DesktopDesignTokens.Typography.body).lineSpacing(4).foregroundStyle(DesktopTheme.secondary)
                .multilineTextAlignment(.center).frame(maxWidth: 400)
                button.padding(.top, DesktopDesignTokens.Space.xSmall)
            }
            .padding(DesktopDesignTokens.Space.wide)
            .frame(maxWidth: 520)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.composer))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.composer).strokeBorder(DesktopTheme.border))
            .frame(maxWidth: .infinity)
        }
    }

    private var button: some View {
        Button("Choose a Model") { store.openSettings("ai") }
            .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("chat-setup-model")
    }
}

/// Which model answers: provider and model name, and a lock when it runs confidentially.
struct AskModelHeader: View {
    @Environment(DesktopSourceArtwork.self) private var artwork
    @Environment(\.colorScheme) private var colorScheme
    let model: ModelDisplay
    var centered = false
    /// Under a conversation, the line names who answers the next question; earlier answers may be someone else's.
    var next = false

    /// "ChatGPT · gpt-6.2-sol", or "Next answer: ChatGPT · gpt-6.2-sol" under a conversation.
    static func line(_ model: ModelDisplay, next: Bool) -> String {
        let provider = DesktopAIProviderCatalog.plainProviderName(model.providerLabel)
        let name = DesktopAIProviderCatalog.plainModelName(model.modelName)
        let who = provider.isEmpty ? name : "\(provider) · \(name)"
        return next ? "Next answer: \(who)" : who
    }

    /// "gpt-6.2-sol from ChatGPT isn’t responding." for a model that was chosen and does not answer; nil when none was
    /// chosen, or it answers. A label that only says how the library reaches the model is left out.
    static func notResponding(_ model: ModelDisplay) -> String? {
        guard model.configured, !model.available else { return nil }
        let provider = DesktopAIProviderCatalog.plainProviderName(model.providerLabel)
        let name = DesktopAIProviderCatalog.plainModelName(model.modelName)
        if name.isEmpty { return "\(provider.isEmpty ? "The chosen model" : provider) isn’t responding." }
        let unnamed = ["", DesktopAIProviderCatalog.privateModel, DesktopAIProviderCatalog.ownServer].contains(provider)
        return "\(name)\(unnamed ? "" : " from \(provider)") isn’t responding."
    }

    var body: some View {
        HStack(spacing: 6) {
            if let logoId = DesktopProviderMark.logoId(model.providerId),
               let mark = artwork.providerMark(logoId, dark: colorScheme == .dark) {
                Image(nsImage: mark).renderingMode(.template).resizable().interpolation(.high).aspectRatio(contentMode: .fit).frame(
                    width: 12,
                    height: 12
                )
            } else {
                Image(systemName: "sparkles").font(.system(size: 10, weight: .semibold))
            }
            Text(Self.line(model, next: next)).lineLimit(1)
            if model.confidential {
                Image(systemName: "lock.shield").font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(DesktopTheme.success)
                    .help("Your questions reach this model only encrypted, inside verified secure hardware.")
                    .accessibilityLabel("Confidential")
            }
        }
        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
        .frame(maxWidth: centered ? nil : .infinity, alignment: .center)
        .accessibilityElement(children: .combine).accessibilityIdentifier("chat-model")
    }
}

/// What a conversation was started from: a watch that fired, a task, or the morning brief.
private struct AskOriginCard: View {
    let origin: ConversationOrigin

    var body: some View {
        if let content {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: content.symbol).font(.system(size: 14, weight: .medium)).foregroundStyle(DesktopTheme.accent)
                    .frame(width: 30, height: 30).background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 3) {
                    Text(content.kind).font(DesktopDesignTokens.Typography.caption.weight(.semibold))
                        .foregroundStyle(DesktopTheme.tertiary).textCase(.uppercase)
                    Text(content.title).font(DesktopDesignTokens.Typography.body.weight(.semibold)).lineLimit(2)
                    if let detail = content.detail {
                        Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary).lineLimit(3)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(DesktopDesignTokens.Space.medium)
            .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .accessibilityElement(children: .combine).accessibilityIdentifier("chat-origin")
        }
    }

    private var content: (kind: String, symbol: String, title: String, detail: String?)? {
        switch origin.kind {
        case "watch_firing":
            guard let watch = origin.watch else { return nil }
            let fired = Date(timeIntervalSince1970: Double(watch.firedAt) / 1000).formatted(date: .abbreviated, time: .shortened)
            return ("Watch", "eye", watch.name, "\(watch.condition) · Noticed \(fired)")
        case "task":
            guard let task = origin.task else { return nil }
            var detail = [Self.state(task.state)]
            if let due = task.due { detail.append("Due \(DesktopFriendlyDate.plainDay(due))") }
            if task.sourceCount > 0 { detail.append(task.sourceCount == 1 ? "1 document" : "\(task.sourceCount) documents") }
            return ("Task", "checklist", task.title, detail.joined(separator: " · "))
        case "daily_brief":
            return ("Morning brief", "sun.max", "Your morning brief", "Reply to ask about anything in it.")
        default:
            return nil
        }
    }

    private static func state(_ state: String) -> String {
        switch state {
        case "open": "Open"
        case "snoozed": "Snoozed"
        case "done": "Done"
        case "dismissed": "Dismissed"
        default: state
        }
    }
}

#Preview("Ask empty · Light") {
    DesktopAskView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .light)
        .frame(width: 860, height: 600)
}

#Preview("Ask empty · Dark") {
    DesktopAskView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .dark)
        .frame(width: 1080, height: 740)
}

/// Same three layers as the portal's new conversation page, confined to the reading pane.
private struct AskLandingBackground: View {
    @Environment(\.desktopReduceTransparency) private var reduceTransparency
    @Environment(\.desktopContrast) private var contrast

    var body: some View {
        let base = DesktopTheme.Landing.base
        let lift = DesktopTheme.Landing.lift
        let halo = DesktopTheme.Landing.halo
        let edge = DesktopTheme.Landing.edge
        ZStack {
            base
            if !reduceTransparency && contrast != .increased {
                LinearGradient(stops: [
                    .init(color: base, location: 0), .init(color: lift, location: 0.4), .init(color: base, location: 0.92),
                ], startPoint: .top, endPoint: .bottom)
                RadialGradient(stops: [
                    .init(color: halo.opacity(0.34), location: 0), .init(color: halo.opacity(0.10), location: 0.34),
                    .init(color: halo.opacity(0.018), location: 0.62), .init(color: halo.opacity(0), location: 1),
                ], center: UnitPoint(x: 0.5, y: 0.42), startRadius: 0, endRadius: 470)
                EllipticalGradient(colors: [edge.opacity(0), edge.opacity(0.55)], startRadiusFraction: 0.3744, endRadiusFraction: 0.78)
            }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}
