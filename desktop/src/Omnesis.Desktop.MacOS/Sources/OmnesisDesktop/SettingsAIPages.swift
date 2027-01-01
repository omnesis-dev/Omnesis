// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

// MARK: - ChatGPT

/// Signing in with a ChatGPT plan: one button, a code to enter in the browser, and Omnesis notices
/// by itself when the sign-in is done.
struct DesktopChatGPTSignInPage: View {
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var flow: CodexLoginFlow?
    @State private var starting = false
    /// A sign-in this page started has not ended.
    @State private var waiting = false
    @State private var startOnArrival: Bool
    @State private var problem: String?
    @State private var replacement: String?
    @State private var confirmingSignOut = false
    @StateObject private var actions = DesktopActionRunner()

    init(model: DesktopAISettingsModel, initialFlow: CodexLoginFlow? = nil, startOnArrival: Bool = false) {
        _startOnArrival = State(initialValue: startOnArrival)
        self.model = model
        _flow = State(initialValue: initialFlow)
    }

    private var signedIn: Bool {
        model.overview?.inference.codex?.loggedIn == true
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: "ChatGPT",
            subtitle: "Use the ChatGPT plan you already have. ChatGPT receives what Omnesis needs to answer each question.",
            icon: AnyView(DesktopProviderMark(brandId: "openai", symbol: "bubble.left.fill", size: 44, context: model.context))
        ) {
            if model.overview?.inference.codex?.runtime?.supported == false {
                DesktopStatusCard(
                    kind: .attention, title: "ChatGPT needs an update on your library’s computer",
                    message: "Open the web portal in Settings, then update it under Models."
                )
                .accessibilityIdentifier("chatgpt-unsupported")
            } else if let flow, flow.status == "pending" {
                pending(flow)
            } else if starting || startOnArrival {
                DesktopStatusCard(kind: .working, title: "Opening ChatGPT…")
            } else if signedIn {
                signedInCard
                if let problem { DesktopInlineNotice(tone: .error, text: problem) }
                if case let .failed(message) = actions.phase("use") { DesktopInlineNotice(tone: .error, text: message) }
                if case let .failed(message) = actions.phase("sign-out") { DesktopInlineNotice(tone: .error, text: message) }
            } else {
                DesktopStatusCard(kind: problem == nil ? .off : .attention, title: problem == nil ? "Not signed in" : "Sign-in didn’t finish",
                                  message: problem ?? "Sign in once; Omnesis keeps you signed in.") {
                    Button(problem == nil ? "Sign In with ChatGPT" : "Try Again") {
                        beginSignIn()
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(starting)
                    .accessibilityIdentifier("chatgpt-sign-in")
                }
            }
        }
        .onAppear {
            guard startOnArrival else { return }
            startOnArrival = false
            if !signedIn, flow == nil { beginSignIn() }
        }
        .task(id: flow?.id) { await waitForSignIn() }
        .onDisappear {
            // Nobody would finish a sign-in whose code is gone from the screen.
            if waiting { model.context?.run { _ in await model.cancelChatGPTSignIn() } }
        }
        .confirmationDialog(
            "Switch to ChatGPT for answers?",
            isPresented: Binding(get: { replacement != nil }, set: { if !$0 { replacement = nil } }),
            presenting: replacement
        ) { id in
            Button("Use ChatGPT") { useForAnswers(replacingWith: id) }
                .accessibilityIdentifier("chatgpt-confirm-switch")
        } message: { _ in
            Text("ChatGPT will replace your current model and receive what it needs to answer your questions. Other AI services you chose may also receive information.")
        }
        .confirmationDialog("Sign out of ChatGPT?", isPresented: $confirmingSignOut) {
            Button("Sign Out", role: .destructive) { signOut() }
                .accessibilityIdentifier("chatgpt-sign-out-confirm")
        } message: {
            Text("Work that normally uses your model for answers goes back to it, if that isn’t ChatGPT too. Anything else that uses ChatGPT stops until you choose another model. ChatGPT on your other apps stays signed in.")
        }
    }

    private func pending(_ flow: CodexLoginFlow) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(
                kind: .working,
                title: "Waiting for you to sign in…",
                message: "Finish in your browser. This page updates by itself."
            ) {
                Button("Cancel") {
                    model.context?.run { _ in
                        waiting = false
                        await model.cancelChatGPTSignIn()
                        self.flow = nil
                    }
                }
                .accessibilityIdentifier("chatgpt-cancel")
            }
            .accessibilityIdentifier("chatgpt-waiting")
            if let code = flow.userCode {
                DesktopSection(title: "Enter this code on the ChatGPT page") {
                    HStack(spacing: DesktopDesignTokens.Space.regular) {
                        Text(code).font(.system(size: 28, design: .monospaced)).textSelection(.enabled)
                            .accessibilityIdentifier("chatgpt-code")
                        Button("Copy Code", systemImage: "doc.on.doc") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(code, forType: .string)
                        }
                        Spacer()
                    }
                    .padding(DesktopDesignTokens.Space.regular)
                    .omnesisCard()
                }
            }
            if let link = flow.verificationUri, let url = URL(string: link) {
                Button("Open the ChatGPT Page Again", systemImage: "arrow.up.forward.square") { store.openBrowser(url) }
                    .accessibilityIdentifier("chatgpt-open-page")
            }
        }
    }

    private var answerStatus: String {
        if let id = model.chatGPTAnswerModel { return "Answering with \(id)." }
        if model.chatGPTRecommendation == nil { return "No ChatGPT model is available for answers right now." }
        if let display = model.overview?.assignmentDisplays["agent"], display.configured {
            return "Your chosen answer model is still \(display.modelName)."
        }
        return "ChatGPT is ready to use."
    }

    private var signedInCard: some View {
        DesktopStatusCard(
            kind: model.chatGPTRecommendation == nil ? .attention : .ready,
            title: "Signed in to ChatGPT",
            message: answerStatus
        ) {
            if model.chatGPTAnswerModel == nil, let id = model.chatGPTRecommendation {
                Button(actions.isWorking("use") ? "Setting up…" : "Use for Answers") {
                    if model.overview?.assignmentDisplays["agent"]?.configured == true { replacement = id }
                    else { useForAnswers() }
                }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .disabled(actions.isWorking("use") || actions.isWorking("sign-out"))
                .accessibilityIdentifier("chatgpt-use-for-answers")
            }
            if actions.isWorking("sign-out") {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    DesktopActivityIndicator().controlSize(.small)
                    Text("Signing out…").font(DesktopDesignTokens.Typography.secondary)
                }
                .accessibilityIdentifier("chatgpt-signing-out")
            } else {
                Menu {
                    Button("Sign Out of ChatGPT…", role: .destructive) { confirmingSignOut = true }
                } label: { DesktopMoreIcon().font(.system(size: 16)) }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("More actions for ChatGPT")
                    .disabled(actions.isWorking("use"))
                    .accessibilityIdentifier("chatgpt-actions")
            }
        }
        .accessibilityIdentifier("chatgpt-signed-in")
    }

    private func useForAnswers(replacingWith id: String? = nil) {
        problem = nil
        actions.run("use") {
            try await DesktopSettingsError.explained("Omnesis couldn’t start using ChatGPT. Check your answer model and try again.") {
                try await model.useChatGPT(confirmedReplacement: id)
            }
        }
    }

    private func beginSignIn() {
        guard !starting, let context = model.context, context.isCurrent else { return }
        starting = true
        context.run { _ in await start() }
    }

    private func start() async {
        problem = nil
        defer { starting = false }
        do {
            let started = try await model.startChatGPTSignIn()
            flow = started
            waiting = true
            if let link = started.verificationUri, let url = URL(string: link) {
                store.openBrowser(url)
            }
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t start the ChatGPT sign-in. Try again.")
        }
    }

    private func waitForSignIn() async {
        guard let expected = flow, expected.status == "pending" else { return }
        do {
            let end = try await model.chatGPTSignInEnd(expected.id)
            guard flow?.id == expected.id else { return }
            waiting = false
            switch end {
            case .signedIn: try await model.finishChatGPTSignIn()
            case .replaced: problem = "Another sign-in started. Start again to connect this Mac."
            case .ended(let reason):
                DesktopSettingsError.record(DesktopAPIError.message(reason ?? "no sign-in"), "ChatGPT sign-in ended")
                problem = "The sign-in was canceled or took too long. Try again."
            }
        } catch is CancellationError { return } catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t finish the ChatGPT sign-in. Try again.")
        }
        flow = nil
    }

    /// Signing out removes this app's ChatGPT sign-in from the library and from Keychain; the card
    /// shows the work while it runs and the reason when it fails.
    private func signOut() {
        guard model.context?.isCurrent == true else { return }
        actions.clear("use")
        problem = nil
        actions.run("sign-out") {
            try await DesktopSettingsError.explained("Omnesis couldn’t sign out of ChatGPT. Try again.") {
                try await model.signOutOfChatGPT()
            }
        }
    }
}

extension DesktopSettingsError {
    /// Runs a library action for an action button, turning a failure into the sentence shown under it.
    static func explained(_ fallback: String, _ action: () async throws -> Void) async throws {
        do { try await action() } catch is CancellationError { throw CancellationError() } catch {
            throw DesktopAPIError.message(sentence(error, fallback))
        }
    }
}

// MARK: - Private models

/// Models that run on the computer that keeps the library: download one, then use it.
struct DesktopAILocalModelsPage: View {
    let model: DesktopAISettingsModel
    let title: String
    @State private var problem: String?
    @State private var busy: String?

    private var entries: [CatalogEntry] {
        let all = model.overview?.catalog.filter { $0.kind == "gguf" && $0.roles.contains("agent") } ?? []
        return all.filter { $0.recommended == true } + all.filter { $0.recommended != true }
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: title,
            subtitle: "Private models run on your library’s computer, so nothing leaves it. They are slower than AI services and use its memory.",
            icon: AnyView(DesktopProviderMark(brandId: "local", symbol: "desktopcomputer", size: 44))
        ) {
            if entries.isEmpty {
                DesktopEmptyState(symbol: "desktopcomputer", title: "No private models are offered for answers")
            } else {
                DesktopSection(title: "Models for answers") {
                    DesktopRowGroup {
                        ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                            if index > 0 { DesktopRowSeparator() }
                            row(entry)
                        }
                    }
                }
            }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
    }

    private func row(_ entry: CatalogEntry) -> some View {
        let installed = model.overview?.installed.contains { $0.id == entry.id } == true
        let download = model.overview?.activeDownloads.first { $0.modelId == entry.id }
        let inUse = model.overview?.inference.assignments["agent"]?.model == entry.id
        let size = entry.sizeBytes.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }
        let detail = [entry.recommended == true ? "Recommended" : nil, size].compactMap(\.self).joined(separator: " · ")
        return DesktopListRow(title: entry.name, detail: detail.isEmpty ? nil : detail) {
            if let download {
                let total = max(download.progress.totalBytes, 1)
                ProgressView(value: Double(download.progress.downloadedBytes), total: Double(total)).frame(width: 120)
                    .accessibilityLabel("Downloading")
                Button("Cancel") { model.context?.run { _ in await cancel(entry) } }
                    .disabled(busy != nil)
                    .accessibilityIdentifier("download-cancel-" + entry.id)
            } else if inUse {
                DesktopStatusBadge(kind: .ready, label: "In use", compact: true)
            } else if installed {
                Button(busy == entry.id ? "Starting…" : "Use") {
                    model.context?.run { _ in await use(entry) }
                }.disabled(busy != nil)
            } else {
                Button(busy == entry.id ? "Starting…" : "Download") {
                    model.context?.run { _ in await startDownload(entry) }
                }.disabled(busy != nil)
            }
        }
        .accessibilityIdentifier("ai-local-" + entry.id)
    }

    private func startDownload(_ entry: CatalogEntry) async {
        busy = entry.id
        defer { busy = nil }
        do { try await model.download(entry) } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "The download didn’t start. Check the free space on your library’s computer and try again.")
        }
    }

    private func cancel(_ entry: CatalogEntry) async {
        busy = entry.id
        defer { busy = nil }
        do { try await model.cancelDownload(entry.id) } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "The download didn’t stop. Try again.")
        }
    }

    private func use(_ entry: CatalogEntry) async {
        busy = entry.id
        defer { busy = nil }
        let choice = DesktopModelChoice(id: "local/" + entry.id, title: entry.name, onHost: true, apply: .activate(entry.id, "agent"))
        do { try await model.apply(choice, for: "agent") } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t start this model. Try again.")
        }
    }
}

// MARK: - Every service

/// A searchable grid of every AI service Omnesis can connect.
struct DesktopAIMoreServicesPage: View {
    let model: DesktopAISettingsModel
    var includeFeatured = false
    @Environment(DesktopStore.self) private var store
    @State private var query = ""
    @State private var route: DesktopAIProvider?

    private var providers: [DesktopAIProvider] {
        guard let overview = model.overview else { return [] }
        let featured = includeFeatured
            ? DesktopAIProviderCatalog.featured(
                overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home",
                roleProviders: model.servicesOfOneWork
            )
                .filter { $0.kind != .more }
            : []
        let all = featured + DesktopAIProviderCatalog.more(
            overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home",
            roleProviders: model.servicesOfOneWork
        )
        + [DesktopAIProvider(
            kind: .server(preset: nil), name: "Another server",
            detail: "Any server that speaks the OpenAI format, such as one you run yourself", brandId: "", symbol: "server.rack"
        )]
        let words = query.trimmingCharacters(in: .whitespaces)
        return words.isEmpty ? all : all.filter { $0.name.localizedCaseInsensitiveContains(words) }
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: includeFeatured ? "Connect an AI service" : "More AI services",
            subtitle: "Connect a service you have an account with, or one running on your own computer."
        ) {
            DesktopLabeledField(label: "Find a service", text: $query, placeholder: "Search by name", identifier: "ai-services-search")
                .frame(maxWidth: 360)
            if providers.isEmpty {
                DesktopEmptyState(symbol: "magnifyingglass", title: "No service matches “\(query)”")
            } else {
                DesktopRowList(items: providers) { provider in
                    DesktopAIProviderRow(provider: provider, context: model.context) { route = provider }
                }
            }
        }
        .desktopPage(item: $route) { DesktopAIProviderPage(provider: $0, model: model) }
    }
}

// MARK: - Standing instructions

/// OMNESIS.md: what Omnesis should know about the person and how to write every answer.
struct DesktopStandingInstructionsPage: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var text = ""
    @State private var saved = ""
    @State private var version: Double?
    @State private var limit: Int?
    @State private var loaded = false
    @State private var unreadable = false
    @State private var saving = false
    @State private var notice: String?
    @State private var problem: String?

    private static let changedElsewhere =
        "These instructions changed somewhere else. Your text is kept here; save again to replace them."

    private struct Instructions: Decodable {
        let exists: Bool
        let content: String
        let updatedAt: Double?
        /// The most the library keeps; nil from one that does not say.
        let maxBytes: Int?
    }

    /// By how much the text is over what the library keeps, if it is.
    static func excess(_ text: String, limit: Int?) -> Int? {
        limit.map { text.utf8.count - $0 }.flatMap { $0 > 0 ? $0 : nil }
    }

    private var tooLong: Int? {
        Self.excess(text, limit: limit)
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: "Standing instructions",
            subtitle: "Omnesis reads these before every answer. Write in plain sentences, for example “I live in Lisbon” or “Keep answers short”."
        ) {
            if unreadable {
                DesktopStatusCard(kind: .attention, title: "Omnesis couldn’t open your standing instructions.") {
                    Button("Try Again") { context?.run { _ in await load() } }
                        .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("instructions-retry")
                }
                .accessibilityIdentifier("instructions-unreadable")
            }
            if !loaded, !unreadable {
                DesktopLoadingRows(count: 2)
            } else if loaded {
                TextEditor(text: $text)
                    .font(DesktopDesignTokens.Typography.body)
                    .frame(minHeight: 260)
                    .desktopTextArea()
                    .accessibilityLabel("Standing instructions")
                    .accessibilityIdentifier("instructions-editor")
                if let tooLong {
                    DesktopInlineNotice(tone: .error, text: "This is too long. Shorten it by about \(tooLong.formatted()) characters.")
                }
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Button(saving ? "Saving…" : "Save") { context?.run { _ in await save() } }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(saving || text == saved || tooLong != nil)
                        .keyboardShortcut("s", modifiers: .command)
                        .accessibilityIdentifier("instructions-save")
                    if text != saved { Text("Not saved yet").font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary) }
                }
            }
            if let notice { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .task(id: context?.id) { await load() }
        // Kept as they are typed: the page can close, or the library reconnect, before they are saved.
        .onChange(of: text) { if loaded { keepUnsaved() } }
    }

    private func keepUnsaved() {
        store.unsentInstructions = text == saved ? nil : .init(text: text, saved: saved)
    }

    private func load() async {
        guard let context else { return }
        unreadable = false
        do {
            let value: Instructions = try await context.request("GET", "admin/instructions")
            let unsaved = store.unsentInstructions
            text = unsaved?.text ?? value.content
            saved = value.content
            version = value.exists ? value.updatedAt : nil
            limit = value.maxBytes
            loaded = true
            problem = unsaved.map { $0.saved != value.content && $0.text != value.content } == true ? Self.changedElsewhere : nil
        } catch is CancellationError {} catch {
            DesktopSettingsError.record(error, "Reading the standing instructions failed")
            unreadable = true
        }
    }

    private func save() async {
        guard let context else { return }
        saving = true
        notice = nil
        problem = nil
        defer { saving = false }
        do {
            let expected: Any = version.map { $0 as Any } ?? NSNull()
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // Nothing to say is the same as no instructions.
                try await context.mutate("DELETE", "admin/instructions", body: ["expectedUpdatedAt": expected])
                (text, saved, version) = ("", "", nil)
            } else {
                let value: Instructions = try await context.request(
                    "PUT", "admin/instructions", body: ["content": text, "expectedUpdatedAt": expected]
                )
                saved = value.content
                version = value.updatedAt
            }
            keepUnsaved()
            notice = "Saved. Omnesis uses these from the next answer."
        } catch DesktopAPIError.refusal(409, _, _) {
            await load()
            problem = Self.changedElsewhere
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t save your instructions. Try again.")
        }
    }
}
