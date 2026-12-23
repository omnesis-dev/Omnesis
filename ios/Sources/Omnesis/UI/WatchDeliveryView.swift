// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Where a connected app's watch sends its firings, a test of that route, and
/// the watch's own hook: a webhook or a Claude task that takes the firings
/// before any other route.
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
    var notice: WatchDeliveryLine?
    var failure: String?
    var secret: String?
    var actions = WatchDeliveryActions()

    @State private var confirmRemove = false

    var body: some View {
        List {
            if let secret {
                Section { WatchHookSecretCard(secret: secret, onDone: actions.forgetSecret) }
                    .listRowBackground(Theme.bgSecondary)
            }
            Section {
                let summary = watchRouteSummary(page.delivery?.route, app: app)
                VStack(alignment: .leading, spacing: 6) {
                    Text(summary.label)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(summary.tone.tint)
                    Text(watchRouteText(page.delivery?.route))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                    if page.delivery?.route?.kind == "stream", page.delivery?.route?.open != true,
                       let last = page.delivery?.lastConnectedAt {
                        Text(String(localized: "Last connected \(subscriptionDate(last))"))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .padding(.vertical, 4)
                if page.delivery?.route?.isTestable == true {
                    actionButton(String(localized: "Send test"), systemImage: "paperplane", action: .testRoute, perform: actions.testRoute)
                }
                WatchActionOutcome(notice: notice, failure: failure)
            } header: {
                WatchSectionTitle("Goes to")
            }
            .listRowBackground(Theme.bgPrimary)
            hookSection
            Section {
                Text(String(localized:
                    "Only that the watch fired. What it matched reaches \(app) only as an answer your privacy policy allows."
                ))
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
            } header: {
                WatchSectionTitle("What it learns")
            }
            .listRowBackground(Theme.bgPrimary)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .alert("Remove this watch's hook?", isPresented: $confirmRemove) {
            Button("Remove hook", role: .destructive, action: actions.removeHook)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(watchHookRemovalText(hookState?.hook))
        }
    }

    @ViewBuilder
    private var hookSection: some View {
        if let hookFailure {
            Section { WatchActionOutcome(notice: nil, failure: hookFailure) }
                .listRowBackground(Theme.bgPrimary)
        } else if let hookState {
            Section {
                if let hook = hookState.hook {
                    WatchHookFacts(hook: hook, askConnections: hookState.askConnections)
                    if !hook.awaitingOwner, canEditHook {
                        actionButton(
                            String(localized: "Send test"),
                            systemImage: "paperplane",
                            action: .testHook,
                            perform: actions.testHook
                        )
                        if hook.format == "signed" {
                            actionButton(
                                String(localized: "New secret"),
                                systemImage: "key",
                                action: .rotateHook,
                                perform: actions.rotateHook
                            )
                        }
                    }
                }
                if canEditHook, hookState.hook?.awaitingOwner != true {
                    actionButton(
                        hookState.hook?.suspended == true ? String(localized: "Resume or change…") : String(localized: "Change…"),
                        systemImage: "arrow.triangle.branch",
                        action: .saveHook,
                        perform: actions.editHook
                    )
                    .accessibilityIdentifier("watch-hook-change")
                } else if hookState.hook == nil {
                    Text(String(localized: "Your gateway needs an update before this app can change where firings go."))
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
                if hookState.hook != nil {
                    Button(role: .destructive) { confirmRemove = true } label: {
                        Label("Remove hook", systemImage: "trash")
                            .foregroundStyle(Theme.danger)
                            .frame(minHeight: 44)
                    }
                    .disabled(busy != nil)
                }
            } header: {
                WatchSectionTitle("Where firings go")
            }
            .listRowBackground(Theme.bgPrimary)
        }
    }

    private func actionButton(
        _ title: String,
        systemImage: String,
        action: WatchPageAction,
        perform: @escaping () -> Void
    )
        -> some View {
        Button(action: perform) {
            HStack {
                Label(title, systemImage: systemImage)
                Spacer()
                if busy == action { ProgressView().controlSize(.small) }
            }
            .frame(minHeight: 44)
        }
        .disabled(busy != nil)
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

@available(iOS 17.0, *)
struct WatchSectionTitle: View {
    let title: LocalizedStringKey

    init(_ title: LocalizedStringKey) {
        self.title = title
    }

    var body: some View {
        Text(title)
            .textCase(.uppercase)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.textSecondary)
    }
}

/// The hook itself: where it points, what kind it is, and how it is doing.
@available(iOS 17.0, *)
private struct WatchHookFacts: View {
    let hook: WatchHook
    let askConnections: [WatchAskConnection]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: (hook.format == "claude_task" ? hook.triggerId : hook.url) ?? hook.host ?? "")
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
            HStack(spacing: 6) {
                WatchIndicator(
                    text: hook.format == "claude_task" ? String(localized: "Claude task") : String(localized: "Signed webhook")
                )
                if hook.suspended { WatchStateChip(label: String(localized: "Suspended"), tint: Theme.warning) }
                if hook.awaitingOwner { WatchStateChip(label: String(localized: "Waiting for you"), tint: Theme.warning) }
            }
            ForEach(watchHookFacts(hook), id: \.self) { fact in
                Text(fact)
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            if hook.format == "claude_task", !hook.awaitingOwner {
                Text(String(localized: "Asks Omnesis through \(watchAskConnectionName(hook, choices: askConnections))."))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(.vertical, 4)
    }
}

/// A signing secret, answered once: copy it before closing.
@available(iOS 17.0, *)
private struct WatchHookSecretCard: View {
    let secret: String
    let onDone: () -> Void

    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "Signing secret"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
            Text(String(localized:
                "Give it to the receiver now: it is not shown again. The receiver checks each firing's Standard Webhooks signature with it."
            ))
            .font(.caption)
            .foregroundStyle(Theme.textSecondary)
            Text(verbatim: secret)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .privacySensitive()
            HStack {
                Button {
                    // The secret signs what the receiver trusts, so it stays on
                    // this device and leaves the clipboard on its own.
                    UIPasteboard.general.setItems(
                        [["public.utf8-plain-text": secret]],
                        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)]
                    )
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(.bordered)
                Spacer()
                Button("Done", action: onDone)
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(.vertical, 6)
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
