// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Where one watch's matches go now, for the page that changes it.
struct DesktopWatchDestination: Identifiable, Equatable {
    /// The assistant that asked for the watch, or an address of the owner's.
    enum Format: Hashable { case keeper, signed, claudeTask }

    let watchId: String
    let hook: WatchHook?
    /// The connection that keeps the watch.
    let grantId: String?
    let keeper: String
    let connections: [WatchAskConnection]

    var id: String {
        watchId
    }

    var format: Format {
        switch hook?.format {
        case nil: .keeper
        case "claude_task": .claudeTask
        default: .signed
        }
    }
}

/// What the owner chose, and what is missing from it.
struct DesktopWatchDestinationDraft: Equatable {
    let from: DesktopWatchDestination
    var format: DesktopWatchDestination.Format
    var address: String
    var token = ""
    var asker: String

    init(_ from: DesktopWatchDestination) {
        self.from = from
        format = from.format
        address = from.hook?.url ?? ""
        asker = from.hook?.askGrantId ?? from.grantId ?? ""
    }

    /// What is saved. Nil while something is missing, and for the assistant that asked, which needs no address.
    var choice: WatchHookDestination? {
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !address.isEmpty else { return nil }
        switch format {
        case .keeper: return nil
        case .signed: return .signed(url: address)
        case .claudeTask: return token.isEmpty ? nil : .claudeTask(url: address, token: token, askGrantId: asker.isEmpty ? nil : asker)
        }
    }

    var ready: Bool {
        format == .keeper ? from.hook != nil : choice != nil
    }
}

/// Where one watch's matches go: to the assistant that asked, or to an address of the owner's.
struct DesktopWatchDestinationView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let from: DesktopWatchDestination
    @State private var draft: DesktopWatchDestinationDraft
    @State private var failure: String?
    @State private var saving = false
    @State private var returning = false
    /// Shown once: the library never gives it again.
    @State private var secret: String?

    @MainActor init(from: DesktopWatchDestination) {
        self.from = from
        _draft = State(initialValue: DesktopWatchDestinationDraft(from))
    }

    var body: some View {
        if let secret { given(secret) } else { choices }
    }

    private var choices: some View {
        DesktopPage(
            title: "Where matches go",
            subtitle: draft.format == .keeper ? nil : "Matches then go only there, no longer to \(from.keeper).",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            if let failure { DesktopInlineFailure(message: failure).accessibilityIdentifier("watch-destination-failure") }
            DesktopRadioGroup(title: "Send matches to", selection: $draft.format, choices: [
                DesktopRadioChoice(
                    value: .keeper, title: from.keeper.prefix(1).uppercased() + from.keeper.dropFirst(),
                    detail: "The assistant that asked for this watch."
                ),
                DesktopRadioChoice(
                    value: .signed, title: "A signed webhook", detail: "Any address of yours. A private one may use plain http."
                ),
                DesktopRadioChoice(
                    value: .claudeTask, title: "A Claude scheduled task",
                    detail: "The task learns what the watch saw by asking Omnesis."
                ),
            ])
            .accessibilityIdentifier("watch-destination-format")
            if draft.format != .keeper { fields }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("watch-destination-cancel")
                DesktopActionButton(
                    title: "Save", workingTitle: "Saving…", doneTitle: "Saved", primary: true, showsFailure: false,
                    identifier: "watch-destination-save"
                ) {
                    guard draft.format == .keeper else { return try await save() }
                    returning = true
                    // Nothing is saved until the owner agreed.
                    throw CancellationError()
                }
                .disabled(!draft.ready || saving)
            }
        }
        .disabled(saving)
        .confirmationDialog("Send matches to \(from.keeper) again?", isPresented: $returning, titleVisibility: .visible) {
            Button("Change Destination") { Task { await returnToKeeper() } }
                .accessibilityIdentifier("watch-hook-remove-confirm")
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("They no longer go to the address you chose, and its secret stops working.")
        }
    }

    @ViewBuilder
    private var fields: some View {
        let task = draft.format == .claudeTask
        field(task ? "API trigger address" : "Address") {
            TextField("https://", text: $draft.address).desktopField().accessibilityLabel(task ? "API trigger address" : "Address")
                .accessibilityIdentifier("watch-destination-url")
        }
        if task {
            field("API token") {
                SecureField("", text: $draft.token).desktopField().privacySensitive().accessibilityLabel("API token")
                    .accessibilityIdentifier("watch-destination-token")
            }
            if !from.connections.isEmpty {
                field("It asks Omnesis through") {
                    Picker("It asks Omnesis through", selection: $draft.asker) {
                        // The connection that asks now may no longer be one that can.
                        if !from.connections.contains(where: { $0.grantId == draft.asker }) {
                            Text("Choose a Connection").tag(draft.asker)
                        }
                        ForEach(from.connections, id: \.grantId) { Text($0.name).tag($0.grantId) }
                    }
                    .labelsHidden().fixedSize().accessibilityIdentifier("watch-destination-ask")
                }
            }
        }
    }

    private func field(_ label: String, @ViewBuilder _ control: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            Text(label).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).accessibilityHidden(true)
            control()
        }
    }

    private func given(_ secret: String) -> some View {
        DesktopPage(
            title: "Give this secret to the receiver now", subtitle: "It checks each match with it. Omnesis does not show it again.",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            DesktopSection(title: "Signing secret") {
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                    Text(secret).font(.system(.body, design: .monospaced)).textSelection(.enabled).privacySensitive()
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("watch-destination-secret")
                    DesktopCopyButton(title: "Copy", value: secret, secret: true)
                }
                .padding(DesktopDesignTokens.Space.regular)
                .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            }
            HStack {
                Spacer()
                Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("watch-destination-done")
            }
        }
    }

    // MARK: Saving

    private func save() async throws {
        guard let choice = draft.choice else { return }
        let saved = try await send("This destination could not be saved.") { client in
            try await client.saveWatchHook(choice, watchId: from.watchId, stepUp: DesktopStepUpBrowser.confirm)
        }
        draft.token = ""
        if let given = saved.secret { secret = given } else { dismiss() }
    }

    /// Matches go to the assistant that asked again, once the owner agreed to end the other way.
    private func returnToKeeper() async {
        do {
            try await send("This destination could not be changed.") { try await $0.removeWatchTask(watchId: from.watchId) }
        } catch { return }
        dismiss()
    }

    /// Sends one change. A refusal is said on the page and thrown for the button.
    private func send<Value>(
        _ fallback: String, _ work: @escaping @MainActor (WatchesClient) async throws -> Value
    ) async throws
        -> Value {
        failure = nil
        saving = true
        defer { saving = false }
        do {
            guard let context = store.apiContext else {
                throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
            }
            return try await context.perform { try await work(DesktopApprovalCenter.watches($0)) }
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { throw error }
            if case .message(let message)? = error as? DesktopAPIError { failure = message } else {
                failure = DesktopStepUpMessage.watch(error, to: "change this") ?? DesktopPlainFailure.message(error, fallback: fallback)
            }
            throw error
        }
    }
}
