// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the hook page shows, apart from the gateway it comes from.
struct AccessConnectionHookState {
    /// Whether the gateway answered about the hook; it does not while Watches is off and none is set.
    var available = false
    var hook: AccessConnectionHook?
    /// The signing secret the gateway just made, on this screen only and only until it is put away.
    var secret: String?
}

/// A connection's watch hook, read for the agent host's page and changed on its own.
@available(iOS 17.0, *)
@MainActor
@Observable
final class AccessConnectionHookModel {
    let connectionId: String
    var state: AccessConnectionHookState
    private(set) var busy = false
    var notice: String?
    var problem: String?

    init(connectionId: String, preview: AccessConnectionHookState? = nil) {
        self.connectionId = connectionId
        state = preview ?? .init()
    }

    /// Offered while Watches is on; with it off, a hook set before is shown so it can be removed.
    func offered(_ watchesEnabled: Bool) -> Bool {
        state.available && (watchesEnabled || state.hook != nil)
    }

    var summary: String {
        guard let hook = state.hook else { return String(localized: "Not set") }
        if hook.suspended == true { return String(localized: "Suspended") }
        guard let last = hook.lastDeliveryAt else { return String(localized: "Nothing delivered yet") }
        return String(localized: "Last delivery \(formatUnixMillisAgo(last))")
    }

    func load(_ client: AccessClient?) async {
        guard let client else { return }
        do {
            state.hook = try await client.connectionHook(connectionId: connectionId)
            state.available = true
        } catch is CancellationError {} catch {
            if error as? GatewayClient.Error == .notFound {
                state.hook = nil
                state.available = false
            } else {
                problem = accessActionFailure(error, fallback: String(localized: "The watch hook could not be loaded."))
            }
        }
    }

    func change(_ client: AccessClient?, fallback: String, perform: (AccessClient) async throws -> String) async {
        guard let client, !busy else { return }
        busy = true
        defer { busy = false }
        notice = nil
        problem = nil
        do {
            let said = try await perform(client)
            await load(client)
            notice = said
        } catch {
            await load(client)
            problem = accessActionFailure(error, fallback: fallback)
        }
    }
}

/// Where a connection's host receives the watch firings of its agents that registered no webhook of their own.
@available(iOS 17.0, *)
struct AccessConnectionHookView: View {
    @Environment(AppStore.self) private var store
    let model: AccessConnectionHookModel
    /// An expired connection's hook is only looked at.
    let locked: Bool
    @State private var editing = false
    @State private var address = ""
    @State private var confirmingRemoval = false
    @State private var confirmingSecret = false

    private var typedAddress: String {
        address.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        Form {
            Section {
                PageHeader(title: "", detail: String(localized: """
                Where the host receives the watch firings of agents that registered no webhook of their own. \
                Without a hook, those firings come to you.
                """))
            }
            if model.notice != nil || model.problem != nil {
                Section {
                    AccessProblemRow(text: model.problem)
                    if let notice = model.notice {
                        GatewaySettingsNote(text: notice, symbol: "checkmark.circle.fill", tint: Theme.success)
                    }
                }
                .groupedRows()
            }
            if let secret = model.state.secret { secretSection(secret) }
            if let hook = model.state.hook { current(hook) } else { form(saving: String(localized: "Set hook")) }
        }
        .groupedPage()
        .disabled(model.busy)
        .navigationTitle("Watch hook")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func current(_ hook: AccessConnectionHook) -> some View {
        Section {
            GatewaySettingsCopyRow(text: hook.url, label: String(localized: "Hook address"))
            if !store.watchesEnabled {
                GatewaySettingsNote(text: String(localized: "Watches is off in Omnesis Lab, so nothing is sent to this hook."))
            } else {
                ForEach(hook.facts { formatUnixMillisAgo($0) }, id: \.self) { Text($0).foregroundStyle(Theme.textSecondary) }
            }
        }
        .groupedRows()
        if store.watchesEnabled {
            if editing { form(saving: String(localized: "Save")) } else { actions(hook) }
        }
        Section {
            Button(String(localized: "Remove hook…"), role: .destructive) { confirmingRemoval = true }
                .disabled(locked)
                .confirmationDialog(
                    String(localized: "Remove the watch hook?"), isPresented: $confirmingRemoval, titleVisibility: .visible
                ) {
                    Button(String(localized: "Remove hook"), role: .destructive) { Task { await remove() } }
                    Button(String(localized: "Cancel"), role: .cancel) {}
                } message: {
                    Text(String(localized: """
                    Firings that no agent's own webhook takes will come to you instead, and the host's signing secret stops working.
                    """))
                }
        }
        .groupedRows()
    }

    private func actions(_ hook: AccessConnectionHook) -> some View {
        Section {
            Button(String(localized: "Send test")) { Task { await sendTest(hook) } }
            Button(hook.suspended == true ? String(localized: "Resume or change…") : String(localized: "Change address…")) {
                address = hook.url
                editing = true
            }
            Button(String(localized: "New secret…")) { confirmingSecret = true }
                .confirmationDialog(
                    String(localized: "Replace the signing secret?"), isPresented: $confirmingSecret, titleVisibility: .visible
                ) {
                    Button(String(localized: "New secret")) { Task { await rotate() } }
                    Button(String(localized: "Cancel"), role: .cancel) {}
                } message: {
                    Text(String(localized: "The host needs the new one within a day. Until then the previous secret signs too."))
                }
        }
        .disabled(locked)
        .groupedRows()
    }

    private func form(saving title: String) -> some View {
        Section(model.state.hook == nil ? String(localized: "Hook address") : String(localized: "New address")) {
            TextField(
                String(localized: "Hook address"), text: $address, prompt: Text(verbatim: "https://agents.example.com/omnesis")
            )
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            Button(model.busy ? String(localized: "Saving…") : title) { Task { await save() } }.disabled(locked || typedAddress.isEmpty)
            if model.state.hook != nil { Button(String(localized: "Cancel")) { editing = false } }
        }
        .groupedRows()
    }

    private func secretSection(_ secret: String) -> some View {
        Section {
            GatewaySettingsCopyRow(text: secret, label: String(localized: "Signing secret"))
            Button(String(localized: "Done")) { model.state.secret = nil }
        } footer: {
            Text(String(localized: """
            Give it to the host now: it is not shown again. The host checks each firing’s Standard Webhooks signature with it.
            """))
        }
        .groupedRows()
    }

    // MARK: Changes

    private func save() async {
        await model.change(store.access, fallback: String(localized: "The hook could not be saved.")) { client in
            let saved = try await client.setConnectionHook(
                connectionId: model.connectionId,
                url: typedAddress,
                stepUp: StepUpSystemBrowser.confirm
            )
            editing = false
            if let secret = saved.secret { model.state.secret = secret }
            return String(localized: "Firings now go to \(saved.hook.displayHost).")
        }
    }

    private func rotate() async {
        await model.change(store.access, fallback: String(localized: "The secret could not be replaced.")) { client in
            model.state.secret = try await client
                .rotateConnectionHook(connectionId: model.connectionId, stepUp: StepUpSystemBrowser.confirm).secret
            return String(localized: "The hook has a new signing secret. The previous one keeps signing for a day.")
        }
    }

    private func sendTest(_ hook: AccessConnectionHook) async {
        await model.change(store.access, fallback: String(localized: "The test firing could not be sent.")) { client in
            try await client.testConnectionHook(connectionId: model.connectionId).message(fallbackHost: hook.displayHost)
        }
    }

    private func remove() async {
        await model.change(store.access, fallback: String(localized: "The hook could not be removed.")) { client in
            try await client.removeConnectionHook(connectionId: model.connectionId)
            model.state.secret = nil
            return String(localized: "The hook is removed. Firings no agent webhook takes now reach you instead.")
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch hook") {
    NavigationStack {
        AccessConnectionHookView(
            model: .init(connectionId: "principal-aurora", preview: .init(available: true, hook: PreviewMocks.accessHook)),
            locked: false
        )
    }
    .environment(AppStore.preview(statusSnapshot: PreviewMocks.ownerActionsSnapshot))
}
#endif
#endif
