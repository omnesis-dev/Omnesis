// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Where a connected app's watch sends its firings, a test of it, and the way
/// to send them elsewhere: a webhook or a Claude task of the watch's own.
@available(iOS 17.0, *)
struct WatchDeliveryView: View {
    let page: WatchPage
    let controller: WatchPageController
    /// Re-reads the watch, whose route a hook change moves.
    let onChanged: () async -> Void

    @Environment(AppStore.self) private var store
    @State private var editing = false

    private var app: String {
        watchAppName(agent: page.externalAgent, disclosure: page.disclosure) ?? String(localized: "the app")
    }

    var body: some View {
        WatchDeliveryContent(
            page: page,
            app: app,
            hookState: controller.hookState,
            hookFailure: controller.hookFailure,
            canEditHook: store.statusSnapshot?.capabilities.supportsOwnerActions == true,
            busy: controller.busy,
            lastAction: controller.lastAction,
            notice: controller.notice,
            failure: controller.failure,
            secret: controller.secret,
            actions: WatchDeliveryActions(
                testRoute: { run { await controller.testRoute(client: $0) } },
                editHook: { editing = true },
                testHook: { run { await controller.testHook(client: $0) } },
                rotateHook: { run { await controller.rotateHook(client: $0, stepUp: StepUpSystemBrowser.confirm) } },
                removeHook: { run { _ = await controller.removeHook(client: $0) } },
                forgetSecret: { controller.forgetSecret() }
            )
        )
        .navigationTitle("Delivery")
        .navigationBarTitleDisplayMode(.inline)
        .task { if let client = store.watches { await controller.loadHook(client: client) } }
        .refreshable { await reload() }
        .sheet(isPresented: $editing) {
            WatchHookEditor(
                app: app,
                hook: controller.hookState?.hook,
                askConnections: controller.hookState?.askConnections ?? [],
                busy: controller.busy != nil,
                failure: controller.lastAction == .saveHook ? controller.failure : nil,
                onSave: save,
                onUseApp: {
                    editing = false
                    run { _ = await controller.removeHook(client: $0) }
                },
                onCancel: { editing = false }
            )
            .omnesisColorScheme()
        }
    }

    private func save(_ destination: WatchHookDestination) {
        guard let client = store.watches else { return }
        Task {
            if await controller.saveHook(destination, client: client, stepUp: StepUpSystemBrowser.confirm) { editing = false }
            await reload()
        }
    }

    private func run(_ action: @escaping (WatchesClient) async -> Void) {
        guard let client = store.watches else { return }
        Task {
            await action(client)
            await reload()
        }
    }

    private func reload() async {
        if let client = store.watches { await controller.loadHook(client: client) }
        await onChanged()
    }
}

@available(iOS 17.0, *)
struct WatchDeliveryActions {
    var testRoute: () -> Void = {}
    var editHook: () -> Void = {}
    var testHook: () -> Void = {}
    var rotateHook: () -> Void = {}
    var removeHook: () -> Void = {}
    var forgetSecret: () -> Void = {}
}

/// Rendering split from the fetch so every state is previewable.
@available(iOS 17.0, *)
struct WatchDeliveryContent: View {
    let page: WatchPage
    let app: String
    let hookState: WatchHookState?
    var hookFailure: String?
    /// Whether the gateway takes a hook from the app (`ownerActions`). One
    /// that does not still removes a hook, which asks for nothing.
    var canEditHook = false
    var busy: WatchPageAction?
    /// The action `notice` or `failure` is about.
    var lastAction: WatchPageAction?
    var notice: WatchDeliveryLine?
    var failure: String?
    var secret: String?
    var actions = WatchDeliveryActions()

    @State private var confirmRemove = false
    @State private var confirmRotate = false

    /// The watch's own hook, once it takes the firings. One its owner has not
    /// confirmed receives nothing yet, so the route is still what counts.
    private var hook: WatchHook? {
        hookState?.hook.flatMap { $0.awaitingOwner ? nil : $0 }
    }

    var body: some View {
        Form {
            if let secret {
                WatchHookSecretSection(secret: secret, onDone: actions.forgetSecret)
            }
            Section {
                destination
                if let hook { WatchHookFacts(hook: hook, askConnections: hookState?.askConnections ?? []) }
                everyday
            } header: {
                GroupHeading(String(localized: "Where firings go"))
            } footer: {
                Text(footer).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            .groupedRows()
            waitingHook
            if hook?.format == "signed", canEditHook {
                Section {
                    GroupedActionRow(title: String(localized: "New secret"), symbol: "key", running: busy == .rotateHook) {
                        confirmRotate = true
                    }
                    .disabled(busy != nil)
                    .accessibilityIdentifier("watch-hook-rotate")
                    outcome(.rotateHook)
                } header: {
                    GroupHeading(String(localized: "Signing secret"))
                } footer: {
                    if hook?.previousSecretSigning == true {
                        Text(String(localized: "The previous secret also signs until a day after it was replaced."))
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .groupedRows()
            }
            if hookState?.hook != nil {
                Section {
                    GroupedActionRow(
                        title: String(localized: "Remove hook"),
                        destructive: true,
                        running: busy == .removeHook
                    ) { confirmRemove = true }
                        .disabled(busy != nil)
                        .accessibilityIdentifier("watch-hook-remove")
                    outcome(.removeHook)
                }
                .groupedRows()
            }
        }
        .groupedPage(startsWithHeading: true)
        .alert("Remove this watch's hook?", isPresented: $confirmRemove) {
            Button("Remove hook", role: .destructive, action: actions.removeHook)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(watchHookRemovalText(hookState?.hook))
        }
        .alert(String(localized: "Replace the signing secret?"), isPresented: $confirmRotate) {
            Button(String(localized: "Replace secret"), action: actions.rotateHook)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(String(localized: """
            You get a new secret to give to the receiver. The one it has now keeps working for a day.
            """))
        }
    }

    /// Where firings go now, in a few words and one sentence.
    private var destination: some View {
        let summary = watchRouteSummary(page.delivery?.route, app: app)
        return VStack(alignment: .leading, spacing: 4) {
            Text(summary.label)
                .font(.headline)
                .foregroundStyle(summary.tone == .neutral || summary.tone == .good ? Theme.textPrimary : summary.tone.tint)
            Text(watchRouteText(page.delivery?.route))
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
            if page.delivery?.route?.kind == "stream", page.delivery?.route?.open != true,
               let last = page.delivery?.lastConnectedAt {
                Text(String(localized: "Last connected \(subscriptionDate(last))"))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private var everyday: some View {
        if hook != nil, canEditHook {
            GroupedActionRow(
                title: String(localized: "Send test"),
                symbol: "paperplane",
                running: busy == .testHook,
                action: actions.testHook
            )
            .disabled(busy != nil)
            outcome(.testHook)
        } else if page.delivery?.route?.isTestable == true {
            GroupedActionRow(
                title: String(localized: "Send test"),
                symbol: "paperplane",
                running: busy == .testRoute,
                action: actions.testRoute
            )
            .disabled(busy != nil)
            outcome(.testRoute)
        }
        if let hookFailure {
            GroupedOutcome(text: hookFailure, failed: true)
        } else if let hookState, canEditHook, hookState.hook?.awaitingOwner != true {
            GroupedActionRow(
                title: hookState.hook?.suspended == true
                    ? String(localized: "Resume or change…")
                    : String(localized: "Change…"),
                symbol: "arrow.triangle.branch",
                running: busy == .saveHook,
                action: actions.editHook
            )
            .disabled(busy != nil)
            .accessibilityIdentifier("watch-hook-change")
        }
    }

    /// A destination the agent supplied, which receives nothing until its
    /// owner confirms it on the watch's own page.
    @ViewBuilder
    private var waitingHook: some View {
        if let hook = hookState?.hook, hook.awaitingOwner {
            Section {
                WatchHookFacts(hook: hook, askConnections: hookState?.askConnections ?? [])
            } header: {
                GroupHeading(String(localized: "Waiting for you"))
            }
            .groupedRows()
        }
    }

    private var footer: String {
        var lines = [String(localized:
            "It is told only that the watch fired. What it matched is shared only as your privacy policy allows."
        )]
        if hookState?.hook == nil, hookState != nil, !canEditHook {
            lines.append(String(localized: "Your gateway needs an update before this app can change where firings go."))
        }
        return lines.joined(separator: " ")
    }

    /// How an action went, under the row that ran it.
    @ViewBuilder
    private func outcome(_ action: WatchPageAction) -> some View {
        if lastAction == action {
            if let failure {
                GroupedOutcome(text: failure, failed: true)
            } else if let notice {
                GroupedOutcome(text: notice.label, failed: notice.tone == .bad)
            }
        }
    }
}

/// What removing the hook does, as its confirmation says it.
func watchHookRemovalText(_ hook: WatchHook?) -> String {
    hook?.format == "signed"
        ? String(
            localized: "Its firings take the watch's other routes again, and the receiver's signing secret stops working."
        )
        : String(localized: "Its firings take the watch's other routes again.")
}

/// The hook itself: where it points, what kind it is, and how it is doing.
@available(iOS 17.0, *)
private struct WatchHookFacts: View {
    let hook: WatchHook
    let askConnections: [WatchAskConnection]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(hook.format == "claude_task" ? String(localized: "Claude task") : String(localized: "Signed webhook"))
                .foregroundStyle(Theme.textPrimary)
            Text(verbatim: (hook.format == "claude_task" ? hook.triggerId : hook.url) ?? hook.host ?? "")
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.textSecondary)
                .textSelection(.enabled)
            ForEach(watchHookFacts(hook), id: \.self) { fact in
                Text(fact).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            if let error = hook.lastError {
                Text(String(localized: "Last error: \(error)")).font(.footnote).foregroundStyle(Theme.danger)
            }
            if hook.format == "claude_task", !hook.awaitingOwner {
                Text(String(localized: "Asks Omnesis through \(watchAskConnectionName(hook, choices: askConnections))."))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 2)
    }
}

/// A signing secret, answered once. It leaves the page only once copied, or
/// once the owner says they do not need it.
@available(iOS 17.0, *)
private struct WatchHookSecretSection: View {
    let secret: String
    let onDone: () -> Void

    @State private var copied = false
    @State private var confirmClose = false

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(String(localized: "Save your signing secret")).font(.headline).foregroundStyle(Theme.textPrimary)
                Text(String(localized: "Give it to the receiver now: it is not shown again. It proves a firing came from Omnesis."))
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                Text(verbatim: secret)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Theme.textPrimary)
                    .textSelection(.enabled)
                    .privacySensitive()
                    .padding(.vertical, Theme.Spacing.xs)
                Button(action: copy) {
                    HStack(spacing: Theme.Spacing.sm) {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        Text(copied ? String(localized: "Copied") : String(localized: "Copy secret"))
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("watch-secret-copy")
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, Theme.Spacing.xs)
            .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
            GroupedActionRow(title: String(localized: "Done")) {
                if copied { onDone() } else { confirmClose = true }
            }
            .accessibilityIdentifier("watch-secret-done")
        }
        .groupedRows()
        .alert(String(localized: "Close without copying the secret?"), isPresented: $confirmClose) {
            Button(String(localized: "Close"), role: .destructive, action: onDone)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(String(localized: "It cannot be shown again. Without it the receiver can't check your firings."))
        }
    }

    private func copy() {
        // The secret signs what the receiver trusts, so it stays on this
        // device and leaves the clipboard on its own.
        UIPasteboard.general.setItems(
            [["public.utf8-plain-text": secret]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)]
        )
        copied = true
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch delivery — signed webhook") {
    NavigationStack {
        WatchDeliveryContent(
            page: PreviewMocks.watchPage(route: WatchRoute(kind: "watch_hook", host: "hooks.example.com", format: "signed")),
            app: "Studio assistant",
            hookState: WatchHookState(hook: PreviewMocks.watchHookSigned),
            canEditHook: true
        )
    }
}

@available(iOS 17.0, *)
#Preview("Watch delivery — new secret") {
    NavigationStack {
        WatchDeliveryContent(
            page: PreviewMocks.watchPage(),
            app: "Studio assistant",
            hookState: WatchHookState(hook: PreviewMocks.watchHookSigned),
            canEditHook: true,
            secret: "whsec_ZXhhbXBsZS1zaWduaW5nLXNlY3JldA"
        )
    }
}
#endif
#endif
