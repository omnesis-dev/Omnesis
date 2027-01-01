// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Pair-a-new-device sheet — mirrors the portal's "Pair a new device" section
/// (`packages/gateway/portal/js/views/devices.js`).
///
/// The gateway mints a one-time pairing code (`POST /admin/devices/pair`,
/// ~10-min TTL). The new device exchanges it for a real token via the public
/// `POST /devices/pair`. We render the code AND a scannable QR. The gateway
/// judges every address it could put in the code (`POST /admin/devices/pair-addresses`)
/// and encodes the chosen one (`POST /admin/devices/pair-qr`), so every client
/// shares the versioned trust policy and the same choice of addresses.
///
/// The form asks for the device kind, and for an integration its name and
/// access level: the gateway grants the kind's canonical scopes. A narrower or
/// custom grant is minted from the CLI.
@available(iOS 17.0, *)
struct PairDeviceView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var phase: Phase = .form
    let repairTarget: DeviceRecord?

    init(repairTarget: DeviceRecord? = nil) {
        self.repairTarget = repairTarget
    }

    enum Phase: Equatable {
        case form
        case paired(PendingPairing, kind: String, answers: IntegrationAnswers)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(repairTarget.map { String(localized: "Repair \($0.name)") } ?? String(localized: "Pair a device"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(String(localized: "Close")) { dismiss() }
                    }
                }
                .omnesisColorScheme()
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .form:
            if let repairTarget {
                RepairDeviceForm(device: repairTarget) {
                    try await pair(.init(kind: repairTarget.kind))
                }
            } else {
                PairDeviceForm(ownerActions: store.takesOwnerActions) { request in
                    try await pair(request)
                }
            }
        case .paired(let pending, let kind, let answers):
            PairingResultView(
                pending: pending,
                kind: kind,
                client: store.admin,
                repairDeviceName: repairTarget?.name,
                gatewayURL: store.admin?.baseURL.absoluteString,
                answers: answers
            )
        }
    }

    private func pair(_ request: DevicePairingRequest) async throws {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        let pending = try await client.createPairing(
            kind: request.kind,
            repairDeviceId: repairTarget?.id,
            name: request.integrationName,
            accessLevelId: request.integrationLevel?.id,
            stepUp: StepUpSystemBrowser.confirm
        )
        // A repaired integration comes back on the level it kept.
        let keptLevelId = repairTarget?.accessLevelId
        let overview = keptLevelId == nil ? nil : try? await store.access?.overview()
        let answers = IntegrationAnswers(chosen: request.integrationLevel, keptLevelId: keptLevelId, overview: overview)
        withAnimation { phase = .paired(pending, kind: request.kind, answers: answers) }
    }
}

@available(iOS 17.0, *)
struct RepairDeviceForm: View {
    let device: DeviceRecord
    var onRepair: () async throws -> Void = {}

    @State private var submitting = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                PageHeader(
                    title: "",
                    detail: device.kind == DevicePairingRequest.integrationKind
                        ? String(localized: "This code is only for \(device.name). It stays the same device and keeps its access level.")
                        : String(localized: """
                        This code is only for \(device.name). It stays the same device and keeps its sources and \
                        everything they brought in.
                        """)
                )
            }
            Section {
                PairingCodeButton(title: String(localized: "Get a repair code"), submitting: submitting) { Task { await submit() } }
                    .joinedBelow(error != nil)
                AccessProblemRow(text: error).joinedAbove()
            }
            .groupedRows()
        }
        .groupedPage()
    }

    private func submit() async {
        guard !submitting else { return }
        submitting = true
        error = nil
        defer { submitting = false }
        do {
            try await onRepair()
        } catch {
            self.error = devicePairingFailure(error, during: String(localized: "Repair"))
        }
    }
}

/// Asks the gateway for a code, on a row of its own.
@available(iOS 17.0, *)
struct PairingCodeButton: View {
    let title: String
    let submitting: Bool
    let submit: () -> Void

    var body: some View {
        Button(action: submit) {
            HStack(spacing: Theme.Spacing.md) {
                Text(submitting ? String(localized: "Getting a code…") : title)
                if submitting {
                    Spacer(minLength: 0)
                    ProgressView().controlSize(.small)
                }
            }
        }
        .disabled(submitting)
    }
}

// MARK: - Pair form (pure)

/// Pure pairing form: a kind picker and the generate action, with an integration's name and access level between
/// them. The gateway owns the grant for each kind, and every other device names itself.
@available(iOS 17.0, *)
struct PairDeviceForm: View {
    /// Whether this phone may put an integration on an access level.
    private let ownerActions: Bool
    private let previewLevels: [AccessLevelSummary]
    /// Returns on success; throws to surface the error banner.
    private let onPair: (DevicePairingRequest) async throws -> Void
    @State private var request: DevicePairingRequest
    @State private var submitting = false
    @State private var error: String?

    init(
        ownerActions: Bool = false,
        previewLevels: [AccessLevelSummary] = [],
        request: DevicePairingRequest = .init(kind: "ios"),
        onPair: @escaping (DevicePairingRequest) async throws -> Void = { _ in }
    ) {
        self.ownerActions = ownerActions
        self.previewLevels = previewLevels
        self.onPair = onPair
        _request = State(initialValue: request)
    }

    /// Device kinds offered when pairing — generic gateway concept (matches the
    /// portal's `DEVICE_KINDS` / `KIND_LABELS`).
    private var kinds: [String] {
        DeviceKindMeta.pairKinds(ownerActions: ownerActions)
    }

    var body: some View {
        Form {
            Section {
                PageHeader(
                    title: "",
                    detail: String(localized: "Get a code, then enter or scan it on the new device. It works for 10 minutes.")
                )
            }
            Section {
                Picker(String(localized: "Kind of device"), selection: $request.kind) {
                    ForEach(kinds, id: \.self) { Text(DeviceKindMeta.label($0)).tag($0) }
                }
                .tint(Theme.textSecondary)
            }
            .groupedRows()
            .disabled(submitting)
            if request.kind == DevicePairingRequest.integrationKind {
                IntegrationPairFields(request: $request, previewLevels: previewLevels).disabled(submitting)
            }
            Section {
                PairingCodeButton(title: String(localized: "Get a pairing code"), submitting: submitting) { Task { await submit() } }
                    .disabled(!request.isReady)
                    .joinedBelow(error != nil)
                AccessProblemRow(text: error).joinedAbove()
            }
            .groupedRows()
        }
        .groupedPage()
    }

    private func submit() async {
        guard !submitting else { return }
        submitting = true
        error = nil
        defer { submitting = false }
        do {
            try await onPair(request)
        } catch {
            self.error = devicePairingFailure(error, during: String(localized: "Pairing"))
        }
    }
}

// MARK: - Pairing result

/// The result surface: the one-time code, an expiry countdown, and for a phone
/// the QR for the address the gateway recommends, with its other addresses.
@available(iOS 17.0, *)
struct PairingResultView: View {
    let pending: PendingPairing
    /// The kind the code was minted for — gates whether we show a scannable QR
    /// (mobile apps) or code-exchange instructions (everything else).
    let kind: String
    let client: (any PairingAddressProviding)?
    let repairDeviceName: String?
    /// The address this phone reaches the gateway at, for an integration's commands when the gateway offers none.
    let gatewayURL: String?
    /// What an integration's questions meet once it redeems the code.
    let answers: IntegrationAnswers

    @State private var model: PairingAddressModel
    @State private var alternativesOpen: Bool
    @State private var manualOpen: Bool

    /// `plan`, `initialPayload` and `expanded` seed a preview or snapshot: the plan and
    /// the QR render without a gateway, with both disclosures open.
    init(
        pending: PendingPairing,
        kind: String,
        client: (any PairingAddressProviding)? = nil,
        repairDeviceName: String? = nil,
        gatewayURL: String? = nil,
        answers: IntegrationAnswers = .refused,
        plan: PairingAddressPlan? = nil,
        initialPayload: String? = nil,
        expanded: Bool = false
    ) {
        self.pending = pending
        self.kind = kind
        self.client = client
        self.repairDeviceName = repairDeviceName
        self.gatewayURL = gatewayURL
        self.answers = answers
        _model = State(initialValue: PairingAddressModel(
            pairingCode: pending.pairingCode,
            encodesQr: DeviceKindMeta.usesQr(kind),
            plan: plan,
            payload: initialPayload
        ))
        _alternativesOpen = State(initialValue: expanded)
        _manualOpen = State(initialValue: expanded)
    }

    private var noun: String {
        PairingAddressPresentation.noun(kind: kind)
    }

    var body: some View {
        Form {
            Section {
                PageHeader(title: "") {
                    Text(verbatim: pending.pairingCode)
                        .font(.system(.title, design: .monospaced))
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                        .accessibilityLabel(String(localized: "Pairing code \(pending.pairingCode)"))
                    ExpiryCountdown(expiresAt: pending.expiresAt)
                }
            }
            addressed
        }
        .groupedPage()
        .task {
            if let client { await model.load(client: client) }
        }
    }

    @ViewBuilder
    private var addressed: some View {
        if let fallback = model.fallbackAddress(kind: kind, reachedAt: gatewayURL) {
            codeInstructions(gatewayURL: fallback)
        } else if let error = model.planError {
            problem(DeviceKindMeta.usesQr(kind)
                ? String(localized: "Couldn't prepare the QR code: \(deviceGatewayMessage(error))")
                : String(localized: "Couldn't prepare the address: \(deviceGatewayMessage(error))"))
        } else if let plan = model.plan {
            if let selected = model.selected {
                if DeviceKindMeta.usesQr(kind) {
                    qrCode(selected)
                    address(plan, selected: selected)
                    awayFromHome(plan)
                    cantScan(selected)
                } else {
                    codeInstructions(gatewayURL: selected.gatewayUrl, pin: selected.certificatePin)
                    address(plan, selected: selected)
                }
            } else {
                problem(DeviceKindMeta.usesQr(kind)
                    ? String(localized: "None of this gateway's addresses can be used by this device, so there is no QR code to scan.")
                    : String(localized: """
                    None of this gateway's addresses would work for this device, so there is no command to run.
                    """))
                if !plan.refused.isEmpty {
                    Section(String(localized: "Not offered for this device")) { PairingRefusedAddresses(plan: plan) }.groupedRows()
                }
                if DeviceKindMeta.usesQr(kind) {
                    awayFromHome(plan)
                } else if let docs = PairingAddressPresentation.awayFromHomeDocs {
                    Section { Link(String(localized: "Set up access away from home"), destination: docs) }.groupedRows()
                }
            }
        } else {
            Section { GatewaySettingsWaitingRow(text: String(localized: "Finding the addresses this device can use…")) }.groupedRows()
        }
    }

    private func problem(_ text: String) -> some View {
        Section { AccessProblemRow(text: text) }.groupedRows()
    }

    /// For non-app kinds there is no QR to scan. Agent integrations have their
    /// own one-shot installer commands, and the other kinds the steps for the
    /// chosen address.
    @ViewBuilder
    private func codeInstructions(gatewayURL: String, pin: PairingCertificatePin? = nil) -> some View {
        if kind == "agent" {
            let commands = agentConnectCommands(gatewayURL: gatewayURL, pairingCode: pending.pairingCode, pin: pin)
            PairingStepGroup(
                words: String(localized: "Run the command for your agent on the computer it runs on. The code works once."),
                note: pairingPinNote(pin)
            ) {
                ForEach(commands, id: \.self) { AgentCopyBox(value: $0) }
            }
        } else if kind == DevicePairingRequest.integrationKind {
            IntegrationRedeemSteps(
                gatewayURL: gatewayURL,
                pairingCode: pending.pairingCode,
                answers: answers,
                pin: pin
            )
        } else {
            PairingStepsView(pending: pending, kind: kind, gatewayURL: gatewayURL, pin: pin)
        }
    }

    private func qrCode(_ selected: PairingAddressOption) -> some View {
        Section {
            Group {
                if let payload = model.payload {
                    QRCodeView(payload: payload)
                        .accessibilityLabel(String(localized: "Pairing QR code for \(selected.host)"))
                } else if let error = model.qrError {
                    AccessProblemRow(text: String(localized: "Couldn't make the QR code: \(deviceGatewayMessage(error))"))
                } else {
                    ProgressView()
                        .frame(width: 220, height: 220)
                        .accessibilityLabel(String(localized: "Making the QR code…"))
                }
            }
            .frame(maxWidth: .infinity)
        } footer: {
            Text(repairDeviceName.map { name in String(localized: "Scan it with the Omnesis app on \(name).") }
                ?? String(localized: "Scan it with the Omnesis app on the new phone."))
        }
        .groupedRows()
    }

    /// Where a device paired with the chosen address works, in the gateway's words, and the other addresses.
    private func address(_ plan: PairingAddressPlan, selected: PairingAddressOption) -> some View {
        Section(String(localized: "Gateway address")) {
            VStack(alignment: .leading, spacing: 2) {
                Text(selected.label).foregroundStyle(Theme.textPrimary)
                if let summary = selected.summary { Text(summary).font(.footnote).foregroundStyle(Theme.textSecondary) }
                Text(verbatim: selected.host)
                    .font(Theme.monospace(size: 13))
                    .foregroundStyle(Theme.textSecondary)
                    .textSelection(.enabled)
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("pair.reach")
            if let title = PairingAddressPresentation.alternativesTitle(plan) {
                GroupedDisclosure(isExpanded: $alternativesOpen, identifier: "pair.alternatives") {
                    if plan.usable.count > 1 {
                        ForEach(plan.usable) { option in
                            GroupedChoice(selected: option.gatewayUrl == selected.gatewayUrl) {
                                Task { await model.select(option, client: client) }
                            } label: {
                                GroupedRow(title: plan.title(option), caption: option.summary)
                            }
                        }
                    }
                    if !plan.refused.isEmpty {
                        Text(String(localized: "Not offered for this device"))
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.textSecondary)
                            .accessibilityAddTraits(.isHeader)
                        PairingRefusedAddresses(plan: plan)
                    }
                } label: {
                    Text(title)
                }
            }
        }
        .groupedRows()
    }

    @ViewBuilder
    private func awayFromHome(_ plan: PairingAddressPlan) -> some View {
        if let hint = plan.awayFromHome {
            PairingAwayFromHome(hint: hint, platform: plan.platform, noun: noun)
        }
    }

    /// The same pairing by hand. Typing the address and the code is offered only where
    /// the phone's own trust accepts the gateway; anywhere else the JSON carries the pin.
    @ViewBuilder
    private func cantScan(_ selected: PairingAddressOption) -> some View {
        if let payload = model.payload {
            Section {
                GroupedDisclosure(isExpanded: $manualOpen, identifier: "pair.cantScan") {
                    Text(String(localized: "In the Omnesis app, choose Paste JSON and paste:"))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                    GatewaySettingsCopyRow(text: payload)
                    if model.offersManualEntry {
                        Text(String(localized: "Or choose Manual entry and type the gateway address and the pairing code."))
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                            .accessibilityIdentifier("pair.manualEntry")
                        GatewaySettingsCopyRow(text: selected.gatewayUrl)
                    }
                } label: {
                    Text(String(localized: "Can't scan the code?"))
                }
            }
            .groupedRows()
        }
    }
}

/// The addresses the gateway will not give this device, each with the gateway's reason.
@available(iOS 17.0, *)
struct PairingRefusedAddresses: View {
    let plan: PairingAddressPlan

    var body: some View {
        ForEach(plan.refused) { option in
            GroupedRow(title: plan.title(option), caption: option.reason, titleColor: Theme.textSecondary)
                .accessibilityIdentifier("pair.refused")
        }
    }
}

/// Shown when no offered address reaches beyond the gateway's own network.
@available(iOS 17.0, *)
struct PairingAwayFromHome: View {
    let hint: PairingAwayFromHomeHint
    let platform: String?
    let noun: String

    var body: some View {
        let steps = PairingAddressPresentation.awayFromHomeSteps(hint, platform: platform, noun: noun)
        Section(String(localized: "To use it away from home")) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                Text(verbatim: "\(index + 1). \(step)")
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityIdentifier("pair.awayFromHome")
            if let docs = PairingAddressPresentation.awayFromHomeDocs {
                Link(String(localized: "Set up access away from home"), destination: docs)
            }
        }
        .groupedRows()
    }
}

/// The time a pairing code has left, counting down.
@available(iOS 17.0, *)
struct ExpiryCountdown: View {
    let expiresAt: Int64

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = pairingTimeLeft(until: expiresAt, nowMillis: Int64(context.date.timeIntervalSince1970 * 1000))
            Text(left.map { time in String(localized: "Expires in \(time)") } ?? String(localized: "Expired. Get a new code."))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(left == nil ? Theme.danger : Theme.textSecondary)
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Pair — form") {
    PairDeviceForm()
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Repair — form") {
    RepairDeviceForm(device: PreviewMocks.deviceRevoked)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
func pairingResultPreview(_ plan: PairingAddressPlan, kind: String = "ios", expanded: Bool = false) -> some View {
    PairingResultView(
        pending: kind == "browser" ? DeviceCarePreviewData.browserPairing : PreviewMocks.pendingPairing,
        kind: kind,
        plan: plan,
        initialPayload: DeviceKindMeta.usesQr(kind) ? PreviewMocks.pairingQrPayload : nil,
        expanded: expanded
    )
}

@available(iOS 17.0, *)
#Preview("Pair — result") {
    pairingResultPreview(PreviewMocks.pairingAddressPlan)
}

@available(iOS 17.0, *)
#Preview("Pair — result, addresses open") {
    pairingResultPreview(PreviewMocks.pairingAddressPlan, expanded: true)
}

@available(iOS 17.0, *)
#Preview("Pair — result, home only") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanHomeOnly, expanded: true)
}

@available(iOS 17.0, *)
#Preview("Pair — result, no usable address") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanNoneUsable)
}

@available(iOS 17.0, *)
#Preview("Pair — finding addresses") {
    PairingResultView(pending: PreviewMocks.pendingPairing, kind: "ios")
}

@available(iOS 17.0, *)
#Preview("Pair — agent result") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanAgent, kind: "agent", expanded: true)
}

@available(iOS 17.0, *)
#Preview("Pair — collector result") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanAgent, kind: "collector")
}

@available(iOS 17.0, *)
#Preview("Pair — browser result") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanAgent, kind: "browser")
}

@available(iOS 17.0, *)
#Preview("Pair — command with a fingerprint") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanPinned, kind: "cli", expanded: true)
}

@available(iOS 17.0, *)
#Preview("Pair — no address for a command") {
    pairingResultPreview(PreviewMocks.pairingAddressPlanNoCommand, kind: "cli")
}
#endif
#endif
