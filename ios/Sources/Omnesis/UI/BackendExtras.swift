// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The frame of the cards on the Backends page: a group of rows, each a `cardRow`.
@available(iOS 17.0, *)
private struct BackendCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }
}

@available(iOS 17.0, *)
extension View {
    /// One row of a card, with a hairline above it unless it is the first.
    fileprivate func cardRow(first: Bool = false) -> some View {
        padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .overlay(alignment: .top) {
                if !first { Rectangle().fill(Theme.border).frame(height: 0.5) }
            }
            .padding(.horizontal, Theme.Spacing.lg)
    }
}

/// Something to do, as a row of a card.
@available(iOS 17.0, *)
private struct CardAction: View {
    let title: LocalizedStringKey
    var busy = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title).foregroundStyle(disabled ? Theme.textMuted : Theme.accent)
                Spacer(minLength: 0)
                if busy { ProgressView() }
            }
            .cardRow()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy || disabled)
    }
}

@available(iOS 17.0, *)
private struct CardNote: View {
    let text: String
    var tint = Theme.textSecondary

    var body: some View {
        Text(text).font(.footnote).foregroundStyle(tint).fixedSize(horizontal: false, vertical: true)
    }
}

@available(iOS 17.0, *)
private struct BackendProblem: View {
    let error: Error

    var body: some View {
        CardNote(text: GatewayErrorView.classify(error).detail(for: "make that change"), tint: Theme.danger)
    }
}

/// The Codex program on the gateway: its version, and updating it. Shows nothing on a gateway
/// that cannot update it.
@available(iOS 17.0, *)
struct CodexRuntimeCard: View {
    var onChanged: () async -> Void = {}
    @Environment(AppStore.self) private var store: AppStore?
    @State private var resource: GatewaySettingsResource<CodexRuntimeUpdate>

    init(resource: GatewaySettingsResource<CodexRuntimeUpdate>? = nil, onChanged: @escaping () async -> Void = {}) {
        _resource = State(initialValue: resource ?? .init())
        self.onChanged = onChanged
    }

    private var working: Bool {
        resource.value?.operation.map { !$0.finished } ?? false
    }

    var body: some View {
        Group {
            if let value = resource.value, value.plan != nil || value.operation != nil {
                BackendCard {
                    GroupedRow(
                        title: String(localized: "Codex runtime"),
                        caption: value.plan?.currentVersion.map { String(localized: "Installed \($0)") }
                    )
                    .cardRow(first: true)
                    if let operation = value.operation { progress(operation) }
                    if !working { action(value.plan) }
                    if let failure = resource.failure { BackendProblem(error: failure).cardRow() }
                }
            }
        }
        .task(id: working) {
            await load()
            while !Task.isCancelled, working {
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { await load() }
            }
        }
        .onChange(of: working) { was, now in
            // The models a new runtime offers appear once it is in use.
            if was, !now { Task { await onChanged() } }
        }
    }

    @ViewBuilder
    private func progress(_ operation: CodexRuntimeUpdate.Operation) -> some View {
        let failed = ["failed", "rolled-back"].contains(operation.state)
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: Theme.Spacing.sm) {
                CardNote(text: state(operation), tint: failed ? Theme.danger : Theme.textSecondary)
                Spacer(minLength: 0)
                if !operation.finished { ProgressView() }
            }
            if let reason = operation.reason, operation.finished { CardNote(text: reason) }
            if operation.state == "complete", let models = operation.newModels, !models.isEmpty {
                CardNote(text: String(localized: "New models available: \(models.joined(separator: ", "))"))
            }
        }
        .cardRow()
        if operation.cancellable {
            CardAction(title: "Cancel", disabled: resource.busy != nil) { change { try await $0.cancelCodexRuntimeUpdate() } }
        }
    }

    private func state(_ operation: CodexRuntimeUpdate.Operation) -> String {
        switch operation.state {
        case "complete": String(localized: "Codex updated to \(operation.toVersion ?? "").")
        case "rolled-back": String(localized: "Update failed; the previous runtime is still active.")
        case "canceled": String(localized: "Runtime update canceled.")
        case "failed": String(localized: "Runtime update failed.")
        case "waiting-for-turns":
            String(localized: "Waiting for Codex to finish what it is doing: \((operation.activeTurns ?? 0).formatted())")
        default: String(localized: "Updating Codex…")
        }
    }

    @ViewBuilder
    private func action(_ plan: CodexRuntimeUpdate.Plan?) -> some View {
        if plan?.action == "external" {
            CardNote(text: String(localized: "Runtime managed externally. Update it outside Omnesis, then restart the gateway."))
                .cardRow()
        } else if plan?.action == "update" || plan?.action == "repair" {
            CardAction(
                title: plan?.action == "repair" ? "Repair runtime" : "Update runtime",
                busy: resource.busy != nil,
                disabled: plan?.canUpdate == false
            ) { change { try await $0.startCodexRuntimeUpdate() } }
            if plan?.canUpdate == false, let reason = plan?.reason { CardNote(text: reason).cardRow() }
        }
    }

    private func load() async {
        guard let admin = store?.admin else { return }
        await resource.load { try await admin.codexRuntimeUpdate() }
    }

    private func change(_ action: @escaping (AdminClient) async throws -> CodexRuntimeUpdate) {
        guard let admin = store?.admin else { return }
        Task { await resource.perform("codex") { try await action(admin) } }
    }
}

/// Asks a provider for its models again.
@available(iOS 17.0, *)
private struct CatalogRefreshButton: View {
    let title: LocalizedStringKey
    let refresh: (AdminClient) async throws -> Void
    let onChanged: () async -> Void
    @Environment(AppStore.self) private var store: AppStore?
    @State private var busy = false
    @State private var error: Error?

    var body: some View {
        CardAction(title: busy ? "Refreshing…" : title, busy: busy) { run() }
        if let error { BackendProblem(error: error).cardRow() }
    }

    private func run() {
        guard let admin = store?.admin else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await refresh(admin)
                await onChanged()
            } catch { self.error = error }
        }
    }
}

/// Under the Anthropic credentials, once they are set: asks for the model list again.
@available(iOS 17.0, *)
struct AnthropicCatalogRow: View {
    let entry: ModelCredentialEntry
    let onChanged: () async -> Void

    var body: some View {
        if entry.configured, entry.providerType == "anthropic" {
            BackendCard {
                CatalogRefreshButton(title: "Refresh model list", refresh: { try await $0.refreshAnthropicModels() }, onChanged: onChanged)
            }
        }
    }
}

/// Nothing when the gateway does not offer Claude Code.
@available(iOS 17.0, *)
struct ClaudeCodeSection: View {
    let status: ClaudeCodeBackendStatus?
    let onChanged: () async -> Void

    var body: some View {
        if let status {
            FlatSection("Claude Code") { ClaudeCodeCard(status: status, onChanged: onChanged) }
        }
    }
}

/// Claude Code on the gateway's computer: whether it is ready, and what to do there when it is not.
@available(iOS 17.0, *)
struct ClaudeCodeCard: View {
    let status: ClaudeCodeBackendStatus
    var onChanged: () async -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            BackendCard {
                HStack(spacing: Theme.Spacing.md) {
                    BackendBrandIcon(key: "claude-code", size: 20).frame(width: 24)
                    GroupedRow(title: title, caption: caption)
                }
                .cardRow(first: true)
                if let step {
                    VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                        Text(step).font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                        if let command { GatewaySettingsCopyRow(text: command) }
                    }
                    .cardRow()
                }
                CatalogRefreshButton(
                    title: status.state == .ready ? "Refresh model list" : "Check again",
                    refresh: { try await $0.refreshClaudeCodeModels() },
                    onChanged: onChanged
                )
            }
            CardNote(text: String(localized:
                "Omnesis runs your installed Claude Code under its own sign-in. It never sees, stores or relays your Claude credentials."))
                .padding(.horizontal, Theme.Spacing.lg)
        }
    }

    private var caption: String? {
        status.state == .ready
            ? String(localized: "Models: \((status.models?.count ?? 0).formatted())")
            : status.reason ?? status.runtime?.reason
    }

    private var title: String {
        switch status.state {
        case .ready: String(localized: "Claude Code is connected")
        case .checking: String(localized: "Checking Claude Code on the gateway host…")
        case .notInstalled: String(localized: "Claude Code is not installed on the gateway host")
        case .outdated: String(localized: "Claude Code \(status.runtime?.version ?? "") is too old for Omnesis")
        case .signedOut: String(localized: "Claude Code is not signed in")
        case .unavailable: String(localized: "Claude Code is signed in but unavailable")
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

/// What the gateway checked about a confidential backend's enclave before sending it anything.
@available(iOS 17.0, *)
struct EnclaveProofCard: View {
    let backendKey: String
    @Environment(AppStore.self) private var store: AppStore?
    @State private var resource: GatewaySettingsResource<BackendAttestation>

    @State private var evidenceOpen: Bool

    init(backendKey: String, resource: GatewaySettingsResource<BackendAttestation>? = nil, evidenceOpen: Bool = false) {
        self.backendKey = backendKey
        _evidenceOpen = State(initialValue: evidenceOpen)
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        Group {
            if let value = resource.value {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    BackendCard { proof(value) }
                    CardNote(text: String(localized:
                        """
                        Requests to this backend are encrypted to an enclave the gateway verified first: its hardware \
                        attestation is checked and the code it runs is matched to a signed, public release. The provider \
                        cannot read prompts, documents, images or audio.
                        """))
                        .padding(.horizontal, Theme.Spacing.lg)
                }
            } else if let error = resource.loadError, !missing(error) {
                BackendCard { BackendProblem(error: error).cardRow(first: true) }
            }
        }
        .task {
            guard let admin = store?.admin else { return }
            await resource.load { try await admin.backendAttestation(key: backendKey, verifyAgain: false) }
        }
    }

    /// A gateway that keeps no proof to show.
    private func missing(_ error: Error) -> Bool {
        if case .notFound? = error as? GatewayClient.Error { true } else { false }
    }

    @ViewBuilder
    private func proof(_ value: BackendAttestation) -> some View {
        let tint = value.state == "verified" ? Theme.success : value.state == "failed" ? Theme.danger : Theme.warning
        GroupedRow(
            title: title(value),
            symbol: value.state == "verified" ? "checkmark.shield.fill" : "exclamationmark.shield",
            titleColor: tint,
            symbolColor: tint
        )
        .cardRow(first: true)
        if value.state != "verified", let error = value.error { CardNote(text: error, tint: Theme.danger).cardRow() }
        if let failure = resource.failure { BackendProblem(error: failure).cardRow() }
        DisclosureGroup(isExpanded: $evidenceOpen) { evidence(value) } label: {
            Text(String(localized: "Evidence and checks")).foregroundStyle(Theme.textPrimary)
        }
        .tint(Theme.textMuted)
        .cardRow()
        CardAction(title: resource.busy == nil ? "Verify again" : "Verifying…", busy: resource.busy != nil) { verify() }
        if value.state != "pending", let evidence = value.evidence {
            ShareLink(item: evidence) {
                Text(String(localized: "Share evidence")).foregroundStyle(Theme.accent).cardRow().contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    /// Each check, and what it was made against.
    private func evidence(_ value: BackendAttestation) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            ForEach((value.steps ?? [:]).sorted { $0.key < $1.key }, id: \.key) { name, step in
                Label {
                    Text([stepTitle(name), step.error].compactMap(\.self).joined(separator: " — ")).foregroundStyle(Theme.textPrimary)
                } icon: {
                    Image(systemName: symbol(step)).foregroundStyle(step.status == "failed" ? Theme.danger : Theme.success)
                }
                .font(.footnote)
            }
            fact("Enclave", value.enclaveHost)
            fact("Code release", [value.configRepo, value.releaseTag].compactMap(\.self).joined(separator: " "))
            fact("Release digest", value.releaseDigest)
            fact("Measured code", value.enclaveFingerprint)
            fact("Verified", gatewayTime(value.verifiedAt))
            fact("Verifier", [value.verifier?.name, value.verifier?.version].compactMap(\.self).joined(separator: " "))
        }
        .padding(.top, Theme.Spacing.sm)
    }

    @ViewBuilder
    private func fact(_ name: LocalizedStringKey, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.footnote).foregroundStyle(Theme.textSecondary)
                Text(value).font(Theme.monospace(size: 12)).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
            }
        }
    }

    private func title(_ value: BackendAttestation) -> String {
        switch value.state {
        case "verified": String(localized: "Verified enclave")
        case "failed": String(localized: "Enclave not verified — nothing is sent")
        default: String(localized: "Enclave not verified yet")
        }
    }

    private func stepTitle(_ name: String) -> String {
        switch name {
        case "envelope": String(localized: "The attestation document answers this gateway's fresh challenge")
        case "provenance": String(localized: "Checked the release's signature and provenance")
        case "quote": String(localized: "Checked the hardware's attestation report")
        case "policy": String(localized: "The running code matches the release, and the enclave's keys are the attested ones")
        default: name
        }
    }

    private func symbol(_ step: BackendAttestation.Step) -> String {
        switch step.status {
        case "success": "checkmark"
        case "failed": "xmark"
        default: "circle.dotted"
        }
    }

    private func verify() {
        guard let admin = store?.admin else { return }
        Task {
            await resource.perform("verify") { try await admin.backendAttestation(key: backendKey, verifyAgain: true) }
        }
    }
}

extension BackendAttestation {
    /// The provider's own document, as text the owner can keep.
    var evidence: String? {
        guard let report else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return (try? encoder.encode(report)).flatMap { String(data: $0, encoding: .utf8) }
    }
}
#endif
