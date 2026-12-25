// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What was learned about the backends by asking them.
struct BackendChecks: Equatable {
    enum Probe: Equatable {
        case probing
        case ok(Int)
        /// Host answered, but its model list couldn't be fetched. Usable with a
        /// manually-assigned model id; carries the probe reason (e.g. "HTTP 500").
        case reachable(String)
        case fail(String)
    }

    enum Verify: Equatable {
        case verifying
        /// Behavioral verdict: `supported` true/false + the gateway's detail line.
        case verdict(supported: Bool, detail: String)
        /// The verify request itself failed (network, auth, 4xx/5xx).
        case error(String)
    }

    /// By backend.
    var probes: [String: Probe] = [:]
    /// By `VerifyTarget.id`.
    var verifies: [String: Verify] = [:]

    /// A backend added later under the same name starts with nothing known.
    mutating func forget(_ backend: String) {
        probes[backend] = nil
        verifies = verifies.filter { !$0.key.hasPrefix("\(backend)/") }
    }
}

/// One model server: how it is doing, whether it answers, what it serves and what its models can really do.
@available(iOS 17.0, *)
struct BackendPage: View {
    let name: String
    /// Nil once it no longer exists.
    let row: ModelManagement.BackendRow?
    @Binding var checks: BackendChecks
    var actions = BackendsActions()
    var onRemoved: () -> Void = {}

    @Environment(AppStore.self) private var store: AppStore?
    @State private var proof: GatewaySettingsResource<BackendAttestation>
    @State private var evidenceOpen: Bool
    @State private var confirming = false
    @State private var removing = false
    @State private var failure: String?

    init(
        name: String,
        row: ModelManagement.BackendRow?,
        checks: Binding<BackendChecks>,
        actions: BackendsActions = BackendsActions(),
        proof: GatewaySettingsResource<BackendAttestation>? = nil,
        evidenceOpen: Bool = false,
        failure: String? = nil,
        onRemoved: @escaping () -> Void = {}
    ) {
        self.name = name
        self.row = row
        _checks = checks
        self.actions = actions
        self.onRemoved = onRemoved
        _proof = State(initialValue: proof ?? .init())
        _evidenceOpen = State(initialValue: evidenceOpen)
        _failure = State(initialValue: failure)
    }

    var body: some View {
        Form {
            if let row {
                Section { header(row) }
                if row.status.servesOpenAI { test }
                facts(row)
                if row.status.isConfidential {
                    EnclaveProofSection(resource: proof, evidenceOpen: evidenceOpen) { Task { await verifyProof() } }
                }
                capabilities(row)
                ending
            } else {
                Section { PageHeader(title: name, detail: String(localized: "This backend no longer exists.")) }
            }
        }
        .groupedPage()
        .navigationTitle(String(localized: "Backend"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard row?.status.isConfidential == true, let admin = store?.admin else { return }
            await proof.load { try await admin.backendAttestation(key: name, verifyAgain: false) }
        }
        .alert(String(localized: "Remove this backend?"), isPresented: $confirming) {
            Button(String(localized: "Remove"), role: .destructive, action: remove)
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "Anything that uses \(name) stops working until you choose another model."))
        }
    }

    private func header(_ row: ModelManagement.BackendRow) -> some View {
        let health = checks.probes[name] == .probing ? .checking : BackendHealth.of(row.status)
        return PageHeader(title: "", detail: health == .connected || health == .checking ? nil : row.status.reason) {
            Text(row.key)
                .foregroundStyle(Theme.textPrimary)
                .confidentialShield(row.status.isConfidential)
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            if let health { StatusLine(text: health.label, color: health.color) }
        }
    }

    // MARK: - Whether it answers

    private var test: some View {
        let outcome = checks.probes[name].flatMap(Self.said)
        return Section {
            GroupedActionRow(title: String(localized: "Test connection"), running: checks.probes[name] == .probing, action: probe)
                .disabled(removing)
                .joinedBelow(outcome != nil)
                .accessibilityIdentifier("backend.test")
            if let outcome {
                outcomeRow(outcome).joinedAbove()
            }
        }
        .groupedRows()
    }

    enum Said: Equatable {
        case good(String), caution(String), bad(String)
    }

    /// What a test found, in words.
    static func said(_ probe: BackendChecks.Probe) -> Said? {
        switch probe {
        case .probing: nil
        case .ok(let count): .good(String(localized: "Connected: \(ModelManagement.modelCount(count))"))
        case .reachable(let reason): .caution(String(localized: "No model list: \(reason)"))
        case .fail(let reason): .bad(reason)
        }
    }

    /// What a check of a model found, in words.
    static func said(_ verify: BackendChecks.Verify) -> Said? {
        switch verify {
        case .verifying: nil
        case .verdict(true, let detail): .good(detail.isEmpty ? String(localized: "It works.") : detail)
        case .verdict(false, let detail): .bad(detail.isEmpty ? String(localized: "It cannot do this.") : detail)
        case .error(let reason): .bad(String(localized: "The check failed: \(reason)"))
        }
    }

    @ViewBuilder
    private func outcomeRow(_ said: Said) -> some View {
        switch said {
        case .good(let text): GroupedOutcome(text: text)
        case .caution(let text): GatewaySettingsNote(text: text, tint: Theme.warning)
        case .bad(let text): GroupedOutcome(text: text, failed: true)
        }
    }

    private func probe() {
        checks.probes[name] = .probing
        Task {
            do {
                let result = try await actions.probe(name)
                checks.probes[name] = switch result.status {
                case "ok": .ok(result.models.count)
                case "reachable": .reachable(result.reason ?? "no model list")
                default: .fail(result.reason ?? "unreachable")
                }
            } catch {
                checks.probes[name] = .fail(deviceGatewayMessage(error))
            }
        }
    }

    // MARK: - What it is

    private func facts(_ row: ModelManagement.BackendRow) -> some View {
        Section {
            if let url = row.status.shownURL {
                GroupedRow(title: String(localized: "Address"), caption: url).textSelection(.enabled)
            }
            GroupedRow(title: String(localized: "Serves"), caption: ModelManagement.servesLabel(row.status))
            if row.status.servesOpenAI {
                GroupedRow(title: String(localized: "Models"), value: (row.status.models?.count ?? 0).formatted())
            }
            GroupedRow(
                title: String(localized: "API key"),
                value: row.status.hasApiKey == true ? String(localized: "Set") : String(localized: "Not set")
            )
        }
        .groupedRows()
    }

    private func verifyProof() async {
        guard let admin = store?.admin else { return }
        await proof.perform("verify") { try await admin.backendAttestation(key: name, verifyAgain: true) }
    }

    // MARK: - What its models can do

    /// A server only lists what its models claim; a check makes the smallest call that the capability needs.
    private func capabilities(_ row: ModelManagement.BackendRow) -> some View {
        let targets = ModelManagement.verifyTargets(row)
        return Section {
            if targets.isEmpty {
                GatewaySettingsNote(text: row.status.servesOpenAI
                    ? String(localized: "Nothing to check yet. A model appears here once the gateway finds one it can test.")
                    : String(localized: "This backend serves decision models. Verify them on the Decision model, in Models."))
            }
            ForEach(targets) { target in
                let state = checks.verifies[target.id]
                let outcome = state.flatMap(Self.said)
                GroupedActionRow(
                    title: ModelManagement.roleLabel(target.role),
                    caption: target.model,
                    running: state == .verifying
                ) { verify(target) }
                    .disabled(removing)
                    .joinedBelow(outcome != nil)
                    .accessibilityIdentifier("backend.check.\(target.id)")
                if let outcome { outcomeRow(outcome).joinedAbove().hairlineFromEdge() }
            }
        } header: {
            GroupHeading(String(localized: "Check what its models can do"))
        }
        .groupedRows()
    }

    private func verify(_ target: ModelManagement.VerifyTarget) {
        // The gateway remembers an answer; asking again is for a new one.
        let again = if case .verdict = checks.verifies[target.id] { true } else { false }
        checks.verifies[target.id] = .verifying
        Task {
            do {
                let verdict = try await actions.verify(target, again)
                checks.verifies[target.id] = .verdict(supported: verdict.supported, detail: verdict.detail)
            } catch {
                checks.verifies[target.id] = .error(deviceGatewayMessage(error))
            }
        }
    }

    // MARK: - Removing it

    private var ending: some View {
        Section {
            GroupedActionRow(title: String(localized: "Remove backend"), destructive: true, running: removing) { confirming = true }
                .joinedBelow(failure != nil)
                .accessibilityIdentifier("backend.remove")
            if let failure { GroupedOutcome(text: failure, failed: true).joinedAbove() }
        }
        .groupedRows()
    }

    private func remove() {
        removing = true
        failure = nil
        Task {
            defer { removing = false }
            do {
                try await actions.remove(name)
                checks.forget(name)
                onRemoved()
            } catch {
                failure = "Remove failed: \(deviceGatewayMessage(error))"
            }
        }
    }
}
#endif
