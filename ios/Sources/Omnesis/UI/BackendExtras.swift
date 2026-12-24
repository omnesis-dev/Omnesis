// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The frame of the cards on the Backends page.
@available(iOS 17.0, *)
private struct BackendCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) { content }
            .padding(Theme.Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.large).stroke(Theme.border, lineWidth: 1))
    }
}

@available(iOS 17.0, *)
private struct BackendProblem: View {
    let error: Error

    var body: some View {
        Text(GatewayErrorView.classify(error).detail(for: "make that change")).font(.footnote).foregroundStyle(Theme.danger)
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
                    Text(String(localized: "Codex runtime")).font(.subheadline.weight(.semibold))
                    if let version = value.plan?.currentVersion {
                        Text(String(localized: "Installed \(version)")).font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                    if let operation = value.operation { progress(operation) }
                    if !working { action(value.plan) }
                    if let failure = resource.failure { BackendProblem(error: failure) }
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
        HStack(spacing: 10) {
            if !operation.finished { ProgressView() }
            Text(state(operation))
                .font(.footnote)
                .foregroundStyle(["failed", "rolled-back"].contains(operation.state) ? Theme.danger : Theme.textSecondary)
        }
        if let reason = operation.reason, operation.finished {
            Text(reason).font(.footnote).foregroundStyle(Theme.textSecondary)
        }
        if operation.state == "complete", let models = operation.newModels, !models.isEmpty {
            Text(String(localized: "New models available: \(models.joined(separator: ", "))"))
                .font(.footnote).foregroundStyle(Theme.textSecondary)
        }
        if operation.cancellable {
            Button("Cancel") { change { try await $0.cancelCodexRuntimeUpdate() } }
                .font(.footnote.weight(.semibold))
                .disabled(resource.busy != nil)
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
            Text(String(localized: "Runtime managed externally. Update it outside Omnesis, then restart the gateway."))
                .font(.footnote).foregroundStyle(Theme.textSecondary)
        } else if plan?.action == "update" || plan?.action == "repair" {
            Button(plan?.action == "repair" ? "Repair runtime" : "Update runtime") {
                change { try await $0.startCodexRuntimeUpdate() }
            }
            .buttonStyle(.bordered)
            .tint(Theme.accent)
            .disabled(resource.busy != nil || plan?.canUpdate == false)
            if plan?.canUpdate == false, let reason = plan?.reason {
                Text(reason).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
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
        VStack(alignment: .leading, spacing: 6) {
            Button(busy ? "Refreshing…" : title) { run() }.buttonStyle(.bordered).tint(Theme.accent).disabled(busy)
            if let error { BackendProblem(error: error) }
        }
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
            CatalogRefreshButton(title: "Refresh model list", refresh: { try await $0.refreshAnthropicModels() }, onChanged: onChanged)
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
        BackendCard {
            HStack(alignment: .top, spacing: Theme.Spacing.sm) {
                BackendBrandIcon(key: "claude-code", size: 18).frame(width: 22)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                    if status.state == .ready {
                        Text(String(localized: "Models: \((status.models?.count ?? 0).formatted())"))
                            .font(.footnote).foregroundStyle(Theme.textSecondary)
                    } else if let reason = status.reason ?? status.runtime?.reason {
                        Text(reason).font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
            if let step { Text(step).font(.footnote).foregroundStyle(Theme.textPrimary) }
            if let command { GatewaySettingsCopyRow(text: command) }
            Text(String(localized:
                "Omnesis runs your installed Claude Code under its own sign-in. It never sees, stores or relays your Claude credentials."))
                .font(.footnote).foregroundStyle(Theme.textSecondary)
            CatalogRefreshButton(
                title: status.state == .ready ? "Refresh model list" : "Check again",
                refresh: { try await $0.refreshClaudeCodeModels() },
                onChanged: onChanged
            )
        }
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

    init(backendKey: String, resource: GatewaySettingsResource<BackendAttestation>? = nil) {
        self.backendKey = backendKey
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        Group {
            if let value = resource.value {
                BackendCard { proof(value) }
            } else if let error = resource.loadError, !missing(error) {
                BackendCard { BackendProblem(error: error) }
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
        Label(title(value), systemImage: value.state == "verified" ? "checkmark.shield.fill" : "exclamationmark.shield")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(value.state == "verified" ? Theme.success : value.state == "failed" ? Theme.danger : Theme.warning)
        Text(String(localized:
            """
            Requests to this backend are encrypted to an enclave the gateway verified first: its hardware \
            attestation is checked and the code it runs is matched to a signed, public release. The provider \
            cannot read prompts, documents, images or audio.
            """))
            .font(.footnote).foregroundStyle(Theme.textSecondary)
        fact("Enclave", value.enclaveHost)
        fact("Code release", [value.configRepo, value.releaseTag].compactMap(\.self).joined(separator: " "))
        fact("Release digest", value.releaseDigest)
        fact("Measured code", value.enclaveFingerprint)
        fact("Verified", gatewayTime(value.verifiedAt))
        fact("Verifier", [value.verifier?.name, value.verifier?.version].compactMap(\.self).joined(separator: " "))
        ForEach((value.steps ?? [:]).sorted { $0.key < $1.key }, id: \.key) { name, step in
            Label {
                Text([stepTitle(name), step.error].compactMap(\.self).joined(separator: " — ")).foregroundStyle(Theme.textPrimary)
            } icon: {
                Image(systemName: symbol(step)).foregroundStyle(step.status == "failed" ? Theme.danger : Theme.success)
            }
            .font(.footnote)
        }
        if value.state != "verified", let error = value.error { Text(error).font(.footnote).foregroundStyle(Theme.danger) }
        if let failure = resource.failure { BackendProblem(error: failure) }
        HStack {
            Button(resource.busy == nil ? "Verify again" : "Verifying…") { verify() }.disabled(resource.busy != nil)
            if value.state != "pending", let evidence = value.evidence {
                ShareLink("Share evidence", item: evidence)
            }
        }
        .buttonStyle(.bordered)
        .tint(Theme.accent)
        .font(.footnote.weight(.semibold))
    }

    @ViewBuilder
    private func fact(_ name: LocalizedStringKey, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            LabeledContent(name) {
                Text(value).font(Theme.monospace(size: 12)).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
            }
            .font(.footnote)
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
