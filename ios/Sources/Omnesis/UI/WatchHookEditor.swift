// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Chooses where a watch's firings go: the app that asked, a Claude scheduled
/// task, or a signed webhook.
@available(iOS 17.0, *)
struct WatchHookEditor: View {
    let app: String
    let hook: WatchHook?
    let askConnections: [WatchAskConnection]
    let busy: Bool
    let failure: String?
    let onSave: (WatchHookDestination) -> Void
    /// The app that asked again, which removes the hook.
    let onUseApp: () -> Void
    let onCancel: () -> Void

    @State private var choice: WatchDestinationChoice
    @State private var url: String
    @State private var token = ""
    @State private var askGrantId: String?
    @State private var confirmRemove = false

    init(
        app: String,
        hook: WatchHook?,
        askConnections: [WatchAskConnection],
        busy: Bool,
        failure: String?,
        initialChoice: WatchDestinationChoice? = nil,
        onSave: @escaping (WatchHookDestination) -> Void,
        onUseApp: @escaping () -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.app = app
        self.hook = hook
        self.askConnections = askConnections
        self.busy = busy
        self.failure = failure
        self.onSave = onSave
        self.onUseApp = onUseApp
        self.onCancel = onCancel
        _choice = State(initialValue: initialChoice ?? WatchDestinationChoice(hook))
        _url = State(initialValue: hook?.url ?? "")
        _askGrantId = State(initialValue: askConnections.first { $0.grantId == hook?.askGrantId }?.grantId)
    }

    private var trimmedURL: String {
        url.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var trimmedToken: String {
        token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var ready: Bool {
        switch choice {
        case .app: hook != nil
        case .signed: !trimmedURL.isEmpty
        case .claudeTask: !trimmedURL.isEmpty && !trimmedToken.isEmpty
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Send firings to") {
                    ForEach(WatchDestinationChoice.allCases) { option in
                        Button { choice = option } label: {
                            HStack {
                                Text(option.title(app: app)).foregroundStyle(Theme.textPrimary)
                                Spacer()
                                if choice == option { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                            }
                        }
                        .accessibilityAddTraits(choice == option ? .isSelected : [])
                    }
                }
                switch choice {
                case .app:
                    Section {} footer: {
                        Text(String(localized: "Each firing wakes \(app). While it is not connected, a firing waits until it reconnects."))
                    }
                case .signed: signedFields
                case .claudeTask: claudeFields
                }
                if let failure {
                    Section {
                        Label(failure, systemImage: "exclamationmark.triangle")
                            .font(.subheadline)
                            .foregroundStyle(Theme.danger)
                    }
                }
            }
            .disabled(busy)
            .navigationTitle("Where firings go")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button("Save", action: save).disabled(!ready)
                    }
                }
            }
            .alert("Remove this watch's hook?", isPresented: $confirmRemove) {
                Button("Remove hook", role: .destructive, action: onUseApp)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(watchHookRemovalText(hook))
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private var signedFields: some View {
        Section {
            addressField(prompt: "https://hooks.example.com/omnesis", label: "Address")
        } header: {
            Text(String(localized: "Address"))
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text(addressWarning)
                Text(String(localized:
                    """
                    Each firing is a Standard Webhooks POST signed with a secret shown once after saving. A private or Tailscale \
                    address may use plain http.
                    """
                ))
            }
        }
    }

    @ViewBuilder
    private var claudeFields: some View {
        Section {
            addressField(
                prompt: "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire",
                label: "API trigger address"
            )
        } header: {
            Text(String(localized: "API trigger address"))
        } footer: {
            Text(addressWarning)
        }
        Section {
            SecureField("API token", text: $token)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Picker("Connection that may ask Omnesis about each firing", selection: $askGrantId) {
                Text(String(localized: "This watch's connection")).tag(String?.none)
                ForEach(askConnections, id: \.grantId) { connection in
                    Text(connection.name).tag(String?.some(connection.grantId))
                }
            }
            .pickerStyle(.navigationLink)
        } footer: {
            Text(String(localized:
                """
                The task is told the watch and firing ids only. To learn what the watch saw, it calls ask_omnesis with the firing \
                id through the connection chosen here.
                """
            ))
        }
    }

    private var addressWarning: String {
        String(
            localized: """
            Firings will go only to this address: \(app) will no longer be woken by this watch. It can still ask Omnesis about its \
            firings.
            """
        )
    }

    private func addressField(prompt: String, label: LocalizedStringKey) -> some View {
        TextField(label, text: $url, prompt: Text(verbatim: prompt), axis: .vertical)
            .keyboardType(.URL)
            .textContentType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier("watch-hook-address")
    }

    private func save() {
        switch choice {
        case .app: confirmRemove = true
        case .signed: onSave(.signed(url: trimmedURL))
        case .claudeTask: onSave(.claudeTask(url: trimmedURL, token: trimmedToken, askGrantId: askGrantId))
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch hook — Claude task") {
    WatchHookEditor(
        app: "Studio assistant",
        hook: nil,
        askConnections: [WatchAskConnection(grantId: "grant-2", name: "Workspace assistant")],
        busy: false,
        failure: nil,
        initialChoice: .claudeTask,
        onSave: { _ in },
        onUseApp: {},
        onCancel: {}
    )
}
#endif
#endif
