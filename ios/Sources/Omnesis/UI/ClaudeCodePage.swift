// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension ClaudeCodeBackendStatus {
    /// Whether it is ready, or what keeps it from being.
    var headline: String {
        switch state {
        case .ready: String(localized: "Claude Code is connected")
        case .checking: String(localized: "Checking Claude Code on the gateway host…")
        case .notInstalled: String(localized: "Claude Code is not installed on the gateway host")
        case .outdated: String(localized: "Claude Code \(runtime?.version ?? "") is too old for Omnesis")
        case .signedOut: String(localized: "Claude Code is not signed in")
        case .unavailable: String(localized: "Claude Code is signed in but unavailable")
        }
    }
}

/// Claude Code on the gateway's computer: whether it is ready, and what to do there when it is not.
@available(iOS 17.0, *)
struct ClaudeCodePage: View {
    let status: ClaudeCodeBackendStatus
    var onChanged: () async -> Void = {}
    @Environment(AppStore.self) private var store: AppStore?
    @State private var busy = false
    @State private var failure: Error?

    var body: some View {
        let health = BackendHealth.of(status)
        let reason = status.reason ?? status.runtime?.reason
        Form {
            Section {
                PageHeader(title: "Claude Code", detail: health == .connected || reason?.isEmpty == true ? nil : reason) {
                    StatusLine(text: health == .connected ? health.label : status.headline, color: health.color)
                }
            }
            if let step {
                Section {
                    GatewaySettingsNote(text: step, tint: Theme.textPrimary).joinedBelow(command != nil)
                    if let command { GatewaySettingsCopyRow(text: command).joinedAbove() }
                }
                .groupedRows()
            }
            Section {
                if health == .connected {
                    GroupedRow(title: String(localized: "Models"), value: (status.models?.count ?? 0).formatted())
                }
                GroupedActionRow(
                    title: health == .connected ? String(localized: "Refresh model list") : String(localized: "Check again"),
                    running: busy,
                    action: refresh
                )
                .joinedBelow(failure != nil)
                if let failure {
                    GroupedOutcome(text: GatewayErrorView.classify(failure).detail(for: "make that change"), failed: true)
                        .joinedAbove()
                }
            } footer: {
                Text(String(localized: """
                Omnesis runs your installed Claude Code under its own sign-in. It never sees, stores or relays \
                your Claude credentials.
                """))
            }
            .groupedRows()
        }
        .groupedPage()
        .navigationTitle(String(localized: "Coding agent"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func refresh() {
        guard let admin = store?.admin else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await admin.refreshClaudeCodeModels()
                await onChanged()
            } catch { failure = error }
        }
    }

    private var step: String? {
        switch status.state {
        case .notInstalled: String(localized: """
            Install Claude Code on the machine that runs the gateway, then sign in there with this command:
            """)
        case .outdated: String(localized: "On the gateway host, run this command, then check again:")
        case .signedOut: String(localized: "On the gateway host, run this command and complete the sign-in, then check again:")
        default: nil
        }
    }

    private var command: String? {
        switch status.state {
        case .notInstalled, .signedOut: "claude auth login"
        case .outdated: "claude update"
        default: nil
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Claude Code, signed out") {
    NavigationStack { ClaudeCodePage(status: PreviewMocks.claudeCodeSignedOut) }
        .environment(AppStore.preview())
}
#endif
#endif
