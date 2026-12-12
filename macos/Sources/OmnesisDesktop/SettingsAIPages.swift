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
    @State private var problem: String?
    @State private var finished = false
    @State private var confirmingSignOut = false
    @State private var openedBrowser = false
    @StateObject private var actions = DesktopActionRunner()

    init(model: DesktopAISettingsModel, initialFlow: CodexLoginFlow? = nil) {
        self.model = model
        _flow = State(initialValue: initialFlow)
        _openedBrowser = State(initialValue: initialFlow != nil)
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
            if let flow, flow.status == "pending" {
                pending(flow)
            } else if signedIn {
                signedInCard
                if finished { DesktopInlineNotice(tone: .success, text: "You’re signed in. Omnesis now answers with ChatGPT.") }
                if case let .failed(message) = actions.phase("sign-out") { DesktopInlineNotice(tone: .error, text: message) }
            } else {
                DesktopStatusCard(kind: problem == nil ? .off : .attention, title: problem == nil ? "Not signed in" : "Sign-in didn’t finish",
                                  message: problem ?? "Sign in once; Omnesis keeps you signed in.") {
                    Button(starting ? "Opening…" : problem == nil ? "Sign in with ChatGPT" : "Try again") {
                        model.context?.run { _ in await start() }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(starting)
                    .accessibilityIdentifier("chatgpt-sign-in")
                }
            }
        }
        .task(id: flow?.id) { await waitForSignIn() }
        .confirmationDialog("Sign out of ChatGPT?", isPresented: $confirmingSignOut) {
            Button("Sign out", role: .destructive) { signOut() }
                .accessibilityIdentifier("chatgpt-sign-out-confirm")
        } message: {
            Text("Anything that uses ChatGPT stops until you sign in again or choose another model. ChatGPT on your other apps stays signed in.")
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
                        Text(code).font(.system(size: 28, weight: .semibold, design: .monospaced)).textSelection(.enabled)
                            .accessibilityIdentifier("chatgpt-code")
                        Button("Copy code", systemImage: "doc.on.doc") {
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
                Button("Open the ChatGPT page again", systemImage: "arrow.up.forward.square") { store.openBrowser(url) }
                    .accessibilityIdentifier("chatgpt-open-page")
            }
        }
    }

    private var signedInCard: some View {
        let display = model.overview?.assignmentDisplays["agent"]
        let usesChatGPT = display?.configured == true && display?.providerId == "openai"
            && (model.overview?.inference.assignments["agent"]?.kind == "codex" || display?.providerLabel == "ChatGPT")
        return DesktopStatusCard(
            kind: .ready,
            title: "Signed in to ChatGPT",
            message: usesChatGPT ? "Answering with \(display?.modelName ?? "ChatGPT")." : "ChatGPT is ready to use."
        ) {
            if !usesChatGPT {
                DesktopActionButton(title: "Use for answers", workingTitle: "Setting up…", doneTitle: "In use", primary: true) {
                    try await DesktopSettingsError.explained("Omnesis couldn’t start using ChatGPT. Try again.") {
                        try await model.useChatGPT()
                    }
                }
                .accessibilityIdentifier("chatgpt-use-for-answers")
            }
            if actions.isWorking("sign-out") {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    ProgressView().controlSize(.small)
                    Text("Signing out…").font(DesktopDesignTokens.Typography.secondary)
                }
                .accessibilityIdentifier("chatgpt-signing-out")
            } else {
                Menu {
                    Button("Sign out of ChatGPT…", role: .destructive) { confirmingSignOut = true }
                } label: { Image(systemName: "ellipsis.circle").font(.system(size: 16)) }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("More actions for ChatGPT")
                    .accessibilityIdentifier("chatgpt-actions")
            }
        }
        .accessibilityIdentifier("chatgpt-signed-in")
    }

    private func start() async {
        starting = true
        problem = nil
        defer { starting = false }
        do {
            let started = try await model.startChatGPTSignIn()
            flow = started
            if !openedBrowser, let link = started.verificationUri, let url = URL(string: link) {
                openedBrowser = true
                store.openBrowser(url)
            }
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t start the ChatGPT sign-in. Try again.")
        }
    }

    /// Checks every few seconds while a sign-in is open; the sign-in itself happens in the browser.
    private func waitForSignIn() async {
        while !Task.isCancelled, flow?.status == "pending" {
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            do {
                let current = try await model.chatGPTSignIn()
                switch current?.status {
                case "pending": continue
                case "complete":
                    try await model.finishChatGPTSignIn()
                    finished = true
                    flow = nil
                default:
                    DesktopSettingsError.record(DesktopAPIError.message(current?.reason ?? "no sign-in"), "ChatGPT sign-in ended")
                    problem = "The sign-in was canceled or took too long. Try again."
                    flow = nil
                }
            } catch is CancellationError { return } catch {
                problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t finish the ChatGPT sign-in. Try again.")
                flow = nil
            }
        }
    }

    /// Signing out removes this app's ChatGPT sign-in from the library and from Keychain; the card
    /// shows the work while it runs and the reason when it fails.
    private func signOut() {
        guard model.context?.isCurrent == true else { return }
        finished = false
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
            ? DesktopAIProviderCatalog.featured(overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home")
                .filter { $0.kind != .more }
            : []
        let all = featured + DesktopAIProviderCatalog.more(overview, credentials: model.credentials)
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
                DesktopTileGrid(minimum: 150) {
                    ForEach(providers) { provider in
                        DesktopAIProviderTile(provider: provider, context: model.context) { route = provider }
                    }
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
    @State private var text = ""
    @State private var saved = ""
    @State private var version: Double?
    @State private var exists = false
    @State private var loaded = false
    @State private var saving = false
    @State private var notice: String?
    @State private var problem: String?

    private struct Instructions: Decodable {
        let exists: Bool
        let content: String
        let updatedAt: Double?
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: "Standing instructions",
            subtitle: "Omnesis reads these before every answer. Write in plain sentences, for example “I live in Lisbon” or “Keep answers short”."
        ) {
            if !loaded, problem == nil {
                DesktopLoadingRows(count: 2)
            } else {
                TextEditor(text: $text)
                    .font(DesktopDesignTokens.Typography.body)
                    .scrollContentBackground(.hidden)
                    .padding(DesktopDesignTokens.Space.small)
                    .frame(minHeight: 260)
                    .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                    .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.strongBorder.opacity(0.55)))
                    .accessibilityLabel("Standing instructions")
                    .accessibilityIdentifier("instructions-editor")
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Button(saving ? "Saving…" : "Save") { context?.run { _ in await save() } }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(saving || text == saved)
                        .keyboardShortcut("s", modifiers: .command)
                        .accessibilityIdentifier("instructions-save")
                    if text != saved { Text("Not saved yet").font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary) }
                }
            }
            if let notice { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .task(id: context?.id) { await load() }
    }

    private func load() async {
        guard let context else { return }
        do {
            let value: Instructions = try await context.request("GET", "admin/instructions")
            text = value.content
            saved = value.content
            version = value.updatedAt
            exists = value.exists
            loaded = true
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t open your standing instructions.")
        }
    }

    private func save() async {
        guard let context else { return }
        saving = true
        notice = nil
        problem = nil
        defer { saving = false }
        do {
            let value: Instructions = try await context.request(
                "PUT", "admin/instructions",
                body: ["content": text, "expectedUpdatedAt": exists ? (version.map { $0 as Any } ?? NSNull()) : NSNull()]
            )
            saved = value.content
            version = value.updatedAt
            exists = value.exists
            notice = "Saved. Omnesis uses these from the next answer."
        } catch DesktopAPIError.refusal(409, _, _) {
            let draft = text
            await load()
            text = draft
            problem = "These instructions changed somewhere else. Your text is kept here; save again to replace them."
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t save your instructions. Try again.")
        }
    }
}
