// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The gateway owns this preference. Merely opening a Mac window must not start reporting.
struct DesktopInstallationReporting: View {
    struct Status: Decodable {
        let enabled: Bool
        let acknowledged: Bool
        let forcedDisabled: Bool
        let runtimeAllowed: Bool

        var needsNotice: Bool { enabled && !acknowledged }
    }

    let context: DesktopAPIContext?
    let noticeOnly: Bool
    @State private var status: Status?
    @State private var saving = false
    @State private var revision = UUID()
    @State private var problem: String?

    init(context: DesktopAPIContext?, noticeOnly: Bool = false, initial: Status? = nil) {
        self.context = context
        self.noticeOnly = noticeOnly
        _status = State(initialValue: initial)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if let status, !noticeOnly || status.needsNotice {
                DesktopSection(title: "Installation reports") {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                        Text(
                            "Omnesis counts active installations using the software version, computer type, installation method " +
                                "and an ID that changes monthly. " +
                                "Daily reports never include your library contents or questions."
                        )
                            .fixedSize(horizontal: false, vertical: true)
                            .font(DesktopDesignTokens.Typography.secondary)
                            .foregroundStyle(DesktopTheme.secondary)
                        if !status.runtimeAllowed || status.forcedDisabled {
                            Text("Reporting is disabled on your library computer.")
                        } else if status.needsNotice {
                            HStack {
                                Button("Keep reports on") { save(nil) }
                                    .accessibilityIdentifier("reports-allow")
                                Button("Turn off reports") { save(false) }
                                    .accessibilityIdentifier("reports-disable")
                            }
                            .buttonStyle(DesktopButtonStyle())
                        } else {
                            Toggle("Share installation reports", isOn: Binding(
                                get: { status.enabled }, set: { save($0) }
                            ))
                            .toggleStyle(.switch)
                            .accessibilityIdentifier("reports-toggle")
                        }
                    }
                    .disabled(saving)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .omnesisCard()
                }
            }
            if let problem {
                DesktopInlineNotice(tone: .error, text: problem)
            }
        }
        .desktopSettingsKeepsCurrent(every: { .seconds(60) }, id: context?.id) { await refresh() }
    }

    private func refresh() async {
        guard let context, context.isCurrent, !saving else { return }
        let mark = UUID()
        revision = mark
        do {
            let value: Status = try await context.request("GET", "admin/telemetry")
            guard revision == mark else { return }
            status = value
        } catch is CancellationError {} catch {
            // Older libraries can lack this route. Never offer a switch based on a guessed default.
            if revision == mark { status = nil }
        }
    }

    private func save(_ enabled: Bool?) {
        guard let context, context.isCurrent, !saving else { return }
        saving = true
        revision = UUID()
        problem = nil
        context.run { scope in
            defer { saving = false }
            // Acknowledgement alone must never undo a concurrent opt-out from another client.
            var patch = ["acknowledged": true]
            if let enabled { patch["enabled"] = enabled }
            do {
                try await scope.mutate("PATCH", "admin/config", body: ["telemetry": patch])
                status = try await scope.request("GET", "admin/telemetry")
            } catch is CancellationError {} catch {
                problem = "Couldn’t confirm your reporting choice. Please try again."
            }
        }
    }
}
