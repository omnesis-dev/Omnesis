// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the hook section shows, apart from the gateway it comes from.
struct AccessConnectionHookState {
    /// Whether the gateway answered about the hook; it does not while Watches is off and none is set.
    var available = false
    var hook: AccessConnectionHook?
    /// The signing secret the gateway just made, on this screen only and only until it is put away.
    var secret: String?
}

/// Where a connection's host receives the watch firings of its agents that registered no webhook of their own.
/// Offered while Watches is on; with it off, a hook set before is shown so it can be removed.
@available(iOS 17.0, *)
struct AccessConnectionHookSection: View {
    @Environment(AppStore.self) private var store
    let connectionId: String
    /// An expired connection's hook is only looked at.
    let locked: Bool
    @State private var state: AccessConnectionHookState
    @State private var editing = false
    @State private var address = ""
    @State private var confirmingRemoval = false
    @State private var busy = false
    @State private var notice: String?
    @State private var problem: String?

    init(connectionId: String, locked: Bool, preview: AccessConnectionHookState? = nil) {
        self.connectionId = connectionId
        self.locked = locked
        _state = State(initialValue: preview ?? .init())
    }

    private var typedAddress: String {
        address.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if state.available, store.watchesEnabled || state.hook != nil { section }
            if let problem { AccessProblemText(text: problem) }
        }
        .task { await load() }
        .confirmationDialog(String(localized: "Remove the watch hook?"), isPresented: $confirmingRemoval, titleVisibility: .visible) {
            Button(String(localized: "Remove hook"), role: .destructive) { Task { await remove() } }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: """
            Firings that no agent's own webhook takes will come to you instead, and the host's signing secret stops working.
            """))
        }
    }

    @ViewBuilder private var section: some View {
        AccessSectionHeading(String(localized: "Watch hook"))
        VStack(alignment: .leading, spacing: 12) {
            if let hook = state.hook {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: hook.url).scaledFont(size: 14, design: .monospaced).textSelection(.enabled)
                    Spacer(minLength: 0)
                    if hook.suspended == true { AccessPill(text: String(localized: "Suspended"), tone: .danger) }
                }
                if !store.watchesEnabled {
                    note(String(localized: "Watches is off in Omnesis Lab, so nothing is sent to this hook."))
                    removeButton
                } else if editing {
                    form(saving: String(localized: "Save"))
                } else {
                    note(hook.facts { formatUnixMillisAgo($0) }.joined(separator: "\n"))
                    actions(hook)
                }
            } else {
                note(String(localized: """
                Where the host receives the watch firings of agents that registered no webhook of their own. \
                Without a hook, those firings come to you.
                """))
                form(saving: String(localized: "Set hook"))
            }
            if let secret = state.secret { secretBox(secret) }
            if let notice { AccessHostNotice(text: notice) }
        }
        .disabled(busy)
    }

    @ViewBuilder private func form(saving title: String) -> some View {
        AccessHostField(
            label: String(localized: "Hook address"),
            placeholder: "https://agents.example.com/omnesis",
            text: $address,
            keyboard: .URL
        )
        Button(busy ? String(localized: "Saving…") : title) { Task { await save() } }
            .buttonStyle(AccessSecondaryButtonStyle())
            .disabled(locked || typedAddress.isEmpty)
        if state.hook != nil {
            Button(String(localized: "Cancel")) { editing = false }.buttonStyle(AccessSecondaryButtonStyle())
        }
    }

    @ViewBuilder private func actions(_ hook: AccessConnectionHook) -> some View {
        Group {
            Button(String(localized: "Send test")) { Task { await sendTest(hook) } }
            Button(hook.suspended == true ? String(localized: "Resume or change…") : String(localized: "Change address…")) {
                address = hook.url
                editing = true
            }
            Button(String(localized: "New secret")) { Task { await rotate() } }
        }
        .buttonStyle(AccessSecondaryButtonStyle())
        .disabled(locked)
        removeButton
    }

    private var removeButton: some View {
        Button(String(localized: "Remove"), role: .destructive) { confirmingRemoval = true }
            .buttonStyle(AccessDestructiveButtonStyle())
            .disabled(locked)
    }

    private func secretBox(_ secret: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            AgentCopyBox(value: secret, title: String(localized: "Signing secret"))
            note(String(localized: """
            Give it to the host now: it is not shown again. The host checks each firing’s Standard Webhooks signature with it.
            """))
            Button(String(localized: "Done")) { state.secret = nil }.buttonStyle(AccessSecondaryButtonStyle())
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).accessText(.rowSecondary, color: AccessUI.secondary).fixedSize(horizontal: false, vertical: true)
    }

    // MARK: Changes

    private func save() async {
        await change(fallback: String(localized: "The hook could not be saved.")) { client in
            let saved = try await client.setConnectionHook(
                connectionId: connectionId,
                url: typedAddress,
                stepUp: StepUpSystemBrowser.confirm
            )
            editing = false
            if let secret = saved.secret { state.secret = secret }
            return String(localized: "Firings now go to \(saved.hook.displayHost).")
        }
    }

    private func rotate() async {
        await change(fallback: String(localized: "The secret could not be replaced.")) { client in
            state.secret = try await client.rotateConnectionHook(connectionId: connectionId, stepUp: StepUpSystemBrowser.confirm).secret
            return String(localized: "The hook has a new signing secret. The previous one keeps signing for a day.")
        }
    }

    private func sendTest(_ hook: AccessConnectionHook) async {
        await change(fallback: String(localized: "The test firing could not be sent.")) { client in
            try await client.testConnectionHook(connectionId: connectionId).message(fallbackHost: hook.displayHost)
        }
    }

    private func remove() async {
        await change(fallback: String(localized: "The hook could not be removed.")) { client in
            try await client.removeConnectionHook(connectionId: connectionId)
            state.secret = nil
            return String(localized: "The hook is removed. Firings no agent webhook takes now reach you instead.")
        }
    }

    private func change(fallback: String, perform: (AccessClient) async throws -> String) async {
        guard let client = store.access, !busy else { return }
        busy = true
        defer { busy = false }
        notice = nil
        problem = nil
        do {
            let said = try await perform(client)
            await load()
            notice = said
        } catch {
            await load()
            problem = accessActionFailure(error, fallback: fallback)
        }
    }

    private func load() async {
        guard let client = store.access else { return }
        do {
            let hook = try await client.connectionHook(connectionId: connectionId)
            guard client.isCurrent(store.access) else { return }
            state.hook = hook
            state.available = true
        } catch {
            guard !(error is CancellationError), client.isCurrent(store.access) else { return }
            if error as? GatewayClient.Error == .notFound {
                state.hook = nil
                state.available = false
            } else {
                problem = accessActionFailure(error, fallback: String(localized: "The watch hook could not be loaded."))
            }
        }
    }
}
#endif
