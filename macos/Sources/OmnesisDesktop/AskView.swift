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
    @State private var artwork = DesktopSourceArtwork()
    @State private var navigation = AskNavigation()
    @State private var showHistory = false
    @FocusState private var composerFocused: Bool
    @State private var scrollGeometry: DesktopChatScrollGeometry?
    @State private var scrollTarget: String? = "chat-bottom"
    /// Whether the reader is following the latest message. Only the reader's own scrolling changes it, so a
    /// layout change (rows measured, a resize, a header arriving) never counts as scrolling away.
    @State private var following = true
    @State private var liveScrolling = false
    /// Set while the transcript itself is moving to the end, so its own scrolling is not read as the reader's.
    @State private var pinning = false
    /// The transcript's own scroll view, which knows the real end of its document.
    @State private var scroller = AskTranscriptScroller()
    private let scrollObservation: (@Sendable (DesktopChatScrollObservation) -> Void)?

    @MainActor init(
        context: DesktopAPIContext?,
        chat: DesktopChat,
        scrollObservation: (@Sendable (DesktopChatScrollObservation) -> Void)?
    ) {
        self.context = context
        self.chat = chat
        self.scrollObservation = scrollObservation
    }

    private var engine: AgentCoordinator {
        chat.engine
    }

    private func followsLatest(_ context: DesktopChatScrollObservation.Kind) -> Bool {
        let geometry = scrollGeometry
        let follows = (following && !liveScrolling) || (geometry?.nearLatest ?? true)
        scrollObservation?(DesktopChatScrollObservation(
            kind: context, prior: geometry, followsLatest: follows, target: .init(scrollTarget)
        ))
        return follows
    }

    /// Scrolls to the end once the current layout pass has finished. A scroll made inside the pass that resized the
    /// transcript lands against row heights SwiftUI is still estimating, and can stop short of the real end.
    ///
    /// The scroll view itself is moved to the end of its document. Asking SwiftUI to scroll to the bottom marker
    /// uses where the marker was before the latest rows grew, so it can stop short again and again by the height of
    /// the newest text, and it would undo the scroll view's own move to the end.
    private func scrollToEnd(_ proxy: ScrollViewProxy) {
        DispatchQueue.main.async { [scroller] in
            if !scroller.scrollToEnd() { proxy.scrollTo("chat-bottom", anchor: .bottom) }
        }
    }

    private var transcriptPosition: Binding<String?> {
        guard let scrollObservation else { return $scrollTarget }
        return Binding(get: { scrollTarget }, set: { value, transaction in
            scrollObservation(DesktopChatScrollObservation(
                kind: .bindingWriteback, target: .init(scrollTarget), requestedTarget: .init(value)
            ))
            $scrollTarget.transaction(transaction).wrappedValue = value
        })
    }

    var body: some View {
        GeometryReader { geometry in
            let layout = DesktopChatLayout(
                width: geometry.size.width, historyRequested: showHistory, sourcesRequested: navigation.showsSources,
                cited: !engine.trailAnnotations.byDoc.isEmpty || !engine.recordCitations.isEmpty
            )
            HStack(spacing: 0) {
                if layout.showsHistory {
                    AskConversationList(context: context, open: { id in
                        if id != chat.conversationId { chat.requestOpen(id, in: context) }
                    }, startNew: startConversation)
                        .frame(width: DesktopChatLayout.historyWidth).frame(maxHeight: .infinity)
                    Rectangle().fill(DesktopTheme.border).frame(width: DesktopChatLayout.separatorWidth)
                }
                reading.frame(width: layout.readingWidth).frame(maxHeight: .infinity)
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
            .frame(width: geometry.size.width, height: geometry.size.height)
            .onChange(of: layout.showsReading, initial: true) { composerFocused = layout.showsReading }
            .onChange(of: layout.docked, initial: true) { navigation.sourcesDocked = layout.docked }
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    if !layout.docked, !engine.citations.isEmpty || !engine.recordCitations.isEmpty {
                        Button("Sources", systemImage: "doc.text.magnifyingglass") { navigation.showsSources.toggle() }
                            .accessibilityIdentifier("chat-evidence").help("Read the documents this conversation cites")
                            .disabled(chat.opening)
                    }
                    Button("Conversation history", systemImage: "clock") {
                        if navigation.showsSources, !layout.showsHistory {
                            navigation.showsSources = false
                            showHistory = true
                        } else { showHistory.toggle() }
                    }
                    .accessibilityIdentifier("chat-history")
                    .help(layout.showsHistory ? "Hide conversation history" : "Show conversation history")
                    Button("New conversation", systemImage: "square.and.pencil") { startConversation() }
                        .accessibilityIdentifier("chat-new").help("New conversation")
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
        .onChange(of: store.descriptors.count + store.sources.count, initial: true) {
            artwork.update(descriptors: store.descriptors, sources: store.sources)
        }
        .onChange(of: chat.conversationId) {
            scrollTarget = "chat-bottom"
            following = true
            scrollObservation?(DesktopChatScrollObservation(kind: .conversationReset))
            scrollGeometry = nil
        }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            scrollObservation?(DesktopChatScrollObservation(kind: .apiReset))
            scrollGeometry = nil
        }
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

    private var reading: some View {
        VStack(spacing: 0) {
            if chat.hasTranscript || chat.opening && engine.transcriptLoading {
                if let model = chat.model, model.configured, model.available { AskModelHeader(model: model) }
                transcript
            } else {
                Spacer(minLength: DesktopDesignTokens.Space.regular)
                emptyState
            }
            notices
            // Stays while no model is chosen, so a question started elsewhere is kept until one can answer it.
            AskComposer(context: context, focus: $composerFocused, placeholder: placeholder)
                .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth)
                .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
                .padding(.bottom, chat.hasTranscript ? DesktopDesignTokens.Space.section : 0)
            if !chat.hasTranscript { Spacer(minLength: DesktopDesignTokens.Space.wide) }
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
            AskChooseModelCard().padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
                .padding(.bottom, DesktopDesignTokens.Space.section)
        } else {
            VStack(spacing: DesktopDesignTokens.Space.regular) {
                DesktopBrandMark(size: 40)
                Text("Ask about your information")
                    .font(DesktopDesignTokens.Typography.emptyTitle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-empty-title").accessibilityAddTraits(.isHeader)
                Text(emptyDescription)
                    .font(DesktopDesignTokens.Typography.body).lineSpacing(4)
                    .foregroundStyle(DesktopTheme.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
                if let model = chat.model, model.configured, model.available { AskModelHeader(model: model, centered: true) }
                if store.sourcesLoaded, store.sources.isEmpty {
                    Button("Add a source") { store.destination = .sources }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
            .padding(.bottom, DesktopDesignTokens.Space.section).frame(maxWidth: .infinity)
        }
    }

    private var emptyDescription: String {
        guard store.sourcesLoaded
        else {
            return "Ask about anything in your library. Omnesis answers from your own information and shows where each fact came from."
        }
        if store.sources.isEmpty {
            return "Add your first source to give Omnesis information to search. Your originals stay where they are."
        }
        return "Ask about anything in your library. Omnesis answers from your own information and shows where each fact came from."
    }

    private var transcript: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 28) {
                        if engine.hasOlderMessages {
                            ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 8)
                                .onAppear { Task { await engine.loadOlderMessages() } }
                                .accessibilityLabel("Loading earlier messages")
                        }
                        if let origin = engine.conversationOrigin { AskOriginCard(origin: origin) }
                        ForEach(engine.turns) { turn in
                            AskTurnView(turn: turn).id(turn.id)
                        }
                        if engine.workingIndicatorActive { AskWorkingIndicator().padding(.leading, 26) }
                        if !engine.planItems.isEmpty { AskPlanPanel(items: engine.planItems) }
                        if engine.isResearchWorkspaceActive { AskResearchWorkspace(panels: engine.researchPanels) }
                        Color.clear.frame(height: 1).id("chat-bottom")
                    }
                    .scrollTargetLayout().padding(.horizontal, 32).padding(.vertical, 24)
                    .onGeometryChange(for: DesktopChatScrollGeometry.self) { geometry in
                        DesktopChatScrollGeometry(
                            contentEnd: geometry.frame(in: .named("chat-scroll")).maxY,
                            viewportHeight: geometry.bounds(of: .named("chat-scroll"))?.height,
                            contentHeight: geometry.size.height
                        )
                    } action: { raw in
                        let prior = scrollGeometry
                        let candidate = raw.normalized(displayScale: displayScale)
                        let decision: DesktopChatScrollObservation.Decision =
                            candidate == nil ? .invalid : candidate == prior ? .unchanged : .assignmentRequested
                        scrollObservation?(DesktopChatScrollObservation(
                            kind: .geometry, raw: raw, prior: prior, candidate: candidate, decision: decision,
                            displayScale: displayScale, target: .init(scrollTarget)
                        ))
                        if let candidate, candidate != prior { scrollGeometry = candidate }
                        guard let candidate, !liveScrolling else { return }
                        let atEnd = candidate.nearLatest ?? true
                        if pinning {
                            // Rows measured on the way down can leave the first move short; keep going to the end.
                            if atEnd { pinning = false } else { scrollToEnd(proxy) }
                        } else if let prior, candidate.sameSize(as: prior) {
                            // Only the position moved, so the reader scrolled: by wheel or keyboard.
                            if candidate.contentEnd != prior.contentEnd { following = atEnd }
                        } else if following {
                            // The layout changed under a reader who follows the latest message. The position binding
                            // may already name the bottom, so only an explicit scroll keeps the end in view, and it is
                            // made even when this measurement reads as the end: rows not yet measured can make the
                            // scroll view's own end differ from it.
                            pinning = !atEnd
                            scrollToEnd(proxy)
                        }
                    }
                    .background(AskLiveScroll(scroller: scroller, followsEnd: { following && !liveScrolling }) { live in
                        liveScrolling = live
                        if live { pinning = false }
                        if !live { following = scrollGeometry?.nearLatest ?? following }
                    })
                    .frame(maxWidth: 760).frame(maxWidth: .infinity)
                }
                .scrollPosition(id: transcriptPosition, anchor: .bottom)
                .accessibilityIdentifier("chat-transcript").coordinateSpace(name: "chat-scroll")
                .onChange(of: engine.transcriptVersion) {
                    if followsLatest(.streamEvaluation), scrollTarget != "chat-bottom" {
                        scrollObservation?(DesktopChatScrollObservation(
                            kind: .streamRequest, target: .init(scrollTarget), requestedTarget: .bottom
                        ))
                        scrollTarget = "chat-bottom"
                    }
                }
                .onChange(of: engine.pendingReadingAnchor, initial: true) {
                    // A reopened conversation starts at the top of the reply not yet read; a turn
                    // already in flight follows the bottom instead.
                    guard engine.pendingReadingAnchor != nil, let anchor = engine.takeReadingAnchor(), !engine.busy else { return }
                    following = false
                    pinning = false
                    proxy.scrollTo(anchor, anchor: .top)
                }
            }
            HStack {
                Spacer()
                if !followsLatest(.footerEvaluation) {
                    Button("Jump to latest", systemImage: "arrow.down") {
                        scrollObservation?(DesktopChatScrollObservation(
                            kind: .jumpRequest, target: .init(scrollTarget), requestedTarget: .bottom
                        ))
                        following = true
                        pinning = true
                        scrollTarget = "chat-bottom"
                    }.buttonStyle(DesktopButtonStyle())
                        .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: 8))
                        .accessibilityIdentifier("chat-jump-latest")
                        .help("Return to the latest message")
                }
            }.frame(height: 34).padding(.horizontal, 24).padding(.bottom, 8)
        }
    }

    /// One plain sentence about the state of the conversation, when there is something to say.
    private var notices: some View {
        Group {
            if chat.opening {
                ProgressView("Opening conversation…").controlSize(.small)
            } else if let failure = chat.terminalFailure {
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Text(failure).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    Button("Start a new conversation") { startConversation() }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            } else if chat.waitingToSend, chat.needsModel || chat.modelCheckFailure != nil {
                Label("Omnesis will send your question as soon as an AI model can answer it.", systemImage: "clock")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .accessibilityIdentifier("chat-held-question")
            } else if chat.needsModel, chat.hasTranscript {
                AskChooseModelCard(compact: true)
            } else if let failure = chat.modelCheckFailure ?? chat.failure {
                Label(failure, systemImage: "wifi.exclamationmark")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin)
        .padding(.bottom, DesktopDesignTokens.Space.medium)
    }

    private func startConversation() {
        DesktopActionRouter.shared.enqueue(question: nil)
    }
}

/// No AI model can answer yet. One sentence and one way to fix it; Ask notices the new model by itself.
private struct AskChooseModelCard: View {
    @Environment(DesktopStore.self) private var store
    var compact = false

    var body: some View {
        if compact {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: "sparkles").foregroundStyle(DesktopTheme.accent)
                Text("Choose an AI model to keep asking. You can still read this conversation.")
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
                Text("Choose an AI model to get answers")
                    .font(DesktopDesignTokens.Typography.pageTitle).multilineTextAlignment(.center)
                    .accessibilityIdentifier("chat-empty-title").accessibilityAddTraits(.isHeader)
                Text(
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
        Button("Choose a model") { store.openSettings("ai") }
            .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("chat-setup-model")
    }
}

/// Which model answers: provider and model name, and a lock when it runs confidentially.
struct AskModelHeader: View {
    @Environment(DesktopSourceArtwork.self) private var artwork
    @Environment(\.colorScheme) private var colorScheme
    let model: ModelDisplay
    var centered = false

    var body: some View {
        HStack(spacing: 6) {
            if let logoId = DesktopProviderMark.logoId(model.providerId),
               let mark = artwork.providerMark(logoId, dark: colorScheme == .dark) {
                Image(nsImage: mark).renderingMode(.template).resizable().interpolation(.high).aspectRatio(contentMode: .fit).frame(width: 12, height: 12)
            } else {
                Image(systemName: "sparkles").font(.system(size: 10, weight: .semibold))
            }
            Text(model.providerLabel.isEmpty ? model.modelName : "\(model.providerLabel) · \(model.modelName)").lineLimit(1)
            if model.confidential {
                Image(systemName: "lock.shield").font(.system(size: 10, weight: .semibold))
                    .help("Your questions reach this model only encrypted, inside verified secure hardware.")
                    .accessibilityLabel("Confidential")
            }
        }
        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
        .frame(maxWidth: centered ? nil : .infinity, alignment: .center)
        .padding(.top, centered ? 0 : DesktopDesignTokens.Space.small)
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
            if let due = task.due { detail.append("Due \(due)") }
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

struct DesktopChatScrollGeometry: Equatable, Sendable {
    var contentEnd: CGFloat?
    var viewportHeight: CGFloat?
    var contentHeight: CGFloat?

    /// Same viewport and content size, so any difference is the scroll position alone.
    func sameSize(as other: Self) -> Bool {
        viewportHeight == other.viewportHeight && contentHeight == other.contentHeight
    }

    /// How far above the end the transcript can rest and still count as showing the latest message.
    static let latestTolerance: CGFloat = 44

    var nearLatest: Bool? {
        guard let contentEnd, let viewportHeight else { return nil }
        return contentEnd <= viewportHeight + Self.latestTolerance
    }

    func normalized(displayScale: CGFloat) -> Self? {
        guard let contentEnd, contentEnd.isFinite, let viewportHeight, viewportHeight.isFinite, viewportHeight > 0,
              displayScale.isFinite, displayScale > 0 else { return nil }
        let endPixels = contentEnd * displayScale, heightPixels = viewportHeight * displayScale
        guard endPixels.isFinite, heightPixels.isFinite else { return nil }
        let end = endPixels.rounded() / displayScale, height = heightPixels.rounded() / displayScale
        guard end.isFinite, height.isFinite, height > 0 else { return nil }
        let content = contentHeight.flatMap { $0.isFinite ? ($0 * displayScale).rounded() / displayScale : nil }
        return Self(contentEnd: end, viewportHeight: height, contentHeight: content)
    }
}

/// Tells the transcript when the reader starts and stops scrolling it by hand: a trackpad or Magic Mouse gesture, or
/// dragging the scroller. Placed inside the scroll view's content so it finds that scroll view and no other.
///
/// It also keeps the end of the transcript in view while it grows. The transcript's document can reach its new height after SwiftUI has measured the content and scrolled to the
/// end, and SwiftUI then reports nothing further, which leaves the newest text below the window. So while the reader
/// follows the latest message, every change in the document's height scrolls the scroll view itself to its end.
private struct AskLiveScroll: NSViewRepresentable {
    let scroller: AskTranscriptScroller
    let followsEnd: () -> Bool
    let changed: (Bool) -> Void

    func makeNSView(context _: Context) -> AskLiveScrollView {
        let view = AskLiveScrollView()
        view.followsEnd = followsEnd
        view.changed = changed
        scroller.view = view
        return view
    }

    func updateNSView(_ view: AskLiveScrollView, context _: Context) {
        view.followsEnd = followsEnd
        view.changed = changed
        scroller.view = view
    }
}

/// Reaches the transcript's scroll view from the page, to move it to the end of its document.
@MainActor
private final class AskTranscriptScroller {
    weak var view: AskLiveScrollView?

    /// False when the transcript's scroll view is not there yet.
    func scrollToEnd() -> Bool {
        guard let view else { return false }
        view.scrollToDocumentEnd()
        return true
    }
}

private final class AskLiveScrollView: NSView {
    var followsEnd: (() -> Bool)?
    var changed: ((Bool) -> Void)?
    private var observers: [NSObjectProtocol] = []
    private var documentHeight: CGFloat?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        documentHeight = nil
        guard window != nil, let scroll = enclosingScrollView else { return }
        observers = [(NSScrollView.willStartLiveScrollNotification, true), (NSScrollView.didEndLiveScrollNotification, false)]
            .map { name, live in
                NotificationCenter.default.addObserver(forName: name, object: scroll, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.changed?(live) }
                }
            }
        guard let document = scroll.documentView else { return }
        document.postsFrameChangedNotifications = true
        documentHeight = document.frame.height
        observers.append(NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: document, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.documentResized() }
        })
    }

    private func documentResized() {
        guard let scroll = enclosingScrollView, let document = scroll.documentView else { return }
        let height = document.frame.height
        guard let previous = documentHeight, height != previous else {
            documentHeight = height
            return
        }
        documentHeight = height
        // Only a reader who was at the end before the change is kept there. Rows measured while a reader scrolls up
        // also resize the document, and must not pull that reader back down.
        let clip = scroll.contentView.bounds
        let gapBefore = document.isFlipped ? previous - clip.maxY : clip.minY - document.bounds.minY
        guard gapBefore <= DesktopChatScrollGeometry.latestTolerance else { return }
        scrollToDocumentEnd()
        // SwiftUI can still place the content within the same update that resized the document; look again once
        // it has finished.
        DispatchQueue.main.async { [weak self] in self?.scrollToDocumentEnd() }
    }

    /// Moves the scroll view to the end of its document while the reader follows the latest message.
    func scrollToDocumentEnd() {
        guard followsEnd?() == true, let scroll = enclosingScrollView, let document = scroll.documentView else { return }
        let clip = scroll.contentView
        let end = document.isFlipped ? max(0, document.bounds.maxY - clip.bounds.height) : document.bounds.minY
        guard abs(clip.bounds.origin.y - end) > 0.5 else { return }
        clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: end))
        scroll.reflectScrolledClipView(clip)
    }

    override func hitTest(_: NSPoint) -> NSView? {
        nil
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }
}

struct DesktopChatScrollObservation: Sendable {
    enum Kind: String,
        Sendable { case geometry, footerEvaluation, streamEvaluation, conversationReset, apiReset, bindingWriteback, streamRequest,
                    jumpRequest
    }

    enum Target: String, Sendable {
        case none, bottom, row
        init(_ id: String?) {
            self = id == nil ? .none : id == "chat-bottom" ? .bottom : .row
        }
    }

    enum Decision: String, Sendable { case invalid, unchanged, assignmentRequested }
    let kind: Kind
    var raw: DesktopChatScrollGeometry?
    var prior: DesktopChatScrollGeometry?
    var candidate: DesktopChatScrollGeometry?
    var decision: Decision?
    var displayScale: CGFloat?
    var followsLatest: Bool?
    var target: Target?
    var requestedTarget: Target?
}

#Preview("Ask empty · Light") {
    DesktopAskView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .light)
        .frame(width: 860, height: 600)
}

#Preview("Ask empty · Dark") {
    DesktopAskView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .dark)
        .frame(width: 1080, height: 740)
}
