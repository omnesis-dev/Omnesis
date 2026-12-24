// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a device's page can do, each of which reads the list again. The defaults do nothing, for previews.
struct DevicePageActions {
    var loadTokens: (String) async -> Void = { _ in }
    /// Revoke a token of a device; returns what to say, or throws.
    var revokeToken: (String, String) async throws -> String = { _, _ in "" }
    var revoke: (DeviceRecord, TrustedSignIn?) async throws -> DeviceCareAnswer = { _, _ in
        throw URLError(.cannotConnectToHost)
    }

    var forgetImpact: (DeviceRecord) async throws -> DeviceForgetImpact = { _ in throw URLError(.cannotConnectToHost) }
    var forget: (DeviceRecord, DeviceForgetData, String) async throws -> String = { _, _, _ in "" }
    /// The sheet that pairs the device again closed.
    var paired: () async -> Void = {}
    /// Set where this phone may choose an integration's access level; called once it changed.
    var accessLevelChanged: (() async -> Void)?
    /// Reads updates and health checks still under way until they settle.
    var follow: () async -> Void = {}
}

/// One paired device: how it is doing, what needs the owner, and what can be done with it.
@available(iOS 17.0, *)
struct DevicePage: View {
    let device: DeviceRecord
    /// Whether this is the device backing the current app session.
    var isThis = false
    /// `nil` until they were read, which happens once Advanced opens.
    var tokens: [TokenRecord]?
    var actions = DevicePageActions()
    var care = DevicesListCare(model: DeviceCareModel())
    var previewAccess: AccessOverview?
    /// The device is gone from the list; says what to show there.
    var forgotten: (String) -> Void = { _ in }

    @State private var answer: DeviceCareAnswer?
    @State private var busy = false
    @State private var advanced: Bool
    @State private var updating: [DeviceRecord]?
    @State private var withdrawing: DeviceRecord?
    @State private var repairing = false
    @State private var revoking = false
    @State private var forgetting: DeviceForgetImpact?
    @State private var revokingToken: String?

    init(
        device: DeviceRecord,
        isThis: Bool = false,
        tokens: [TokenRecord]? = nil,
        actions: DevicePageActions = DevicePageActions(),
        care: DevicesListCare? = nil,
        previewAccess: AccessOverview? = nil,
        advanced: Bool = false,
        answer: DeviceCareAnswer? = nil,
        forgotten: @escaping (String) -> Void = { _ in }
    ) {
        self.device = device
        self.isThis = isThis
        self.tokens = tokens
        self.actions = actions
        self.care = care ?? DevicesListCare(model: DeviceCareModel())
        self.previewAccess = previewAccess
        self.forgotten = forgotten
        _advanced = State(initialValue: advanced)
        _answer = State(initialValue: answer)
    }

    var body: some View {
        Form {
            Section { header }
            problems
            level
            if let health { DeviceHealthSection(entry: health, asking: care.model.asking || busy) { runHealth() } }
            if device.isPhone {
                DeviceNotificationsSection(device: device) { withdrawing = device }.disabled(busy)
            }
            everyday
            advancedSection
            ending
        }
        .groupedPage()
        .navigationTitle("Device")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: outstanding) { await actions.follow() }
        .modifier(DeviceCareAlerts(
            target: care.model.target,
            update: $updating,
            withdraw: $withdrawing,
            onUpdate: { devices in run { try await care.onUpdate(devices) } },
            onWithdraw: { device in run { try await care.onWithdrawRelay(device) } }
        ))
        .sheet(isPresented: $repairing) {
            PairDeviceView(repairTarget: device).onDisappear { Task { await actions.paired() } }
        }
        .sheet(isPresented: $revoking) {
            RevokeDeviceSheet(device: device, signIn: care.ownerActions ? TrustedSignIn(device.enrollment) : nil) { signIn in
                run(failure: revokeFailure) { try await actions.revoke(device, signIn) }
            }
        }
        .sheet(item: $forgetting) { impact in
            ForgetDeviceConfirmation(
                device: device,
                impact: impact,
                onRefresh: { try await actions.forgetImpact(device) },
                onForget: { data, fingerprint in try await forgotten(actions.forget(device, data, fingerprint)) }
            )
            .omnesisColorScheme()
        }
        .alert(
            "Revoke token?",
            isPresented: Binding(get: { revokingToken != nil }, set: { if !$0 { revokingToken = nil } }),
            presenting: revokingToken
        ) { id in
            Button("Revoke", role: .destructive) {
                run(failure: revokeFailure) {
                    try await DeviceCareAnswer(ok: true, text: actions.revokeToken(id, device.id))
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(String(localized: "Anything still using it will stop working."))
        }
    }

    // MARK: What it is

    private var header: some View {
        let live = !device.isRevoked && (isThis || device.online == true)
        return PageHeader(title: device.name, detail: identity) {
            StatusLine(
                text: DeviceGrouping.statusLine(device, isCurrent: isThis),
                color: live ? Theme.success : device.isRevoked ? Theme.danger : Theme.textSecondary
            )
        }
    }

    private var identity: String {
        var parts = [DeviceKindMeta.label(device.kind)]
        if let integration = device.capabilities?.agentIntegration {
            parts.append(agentHarnessLabel(integration.harness))
        } else if let host = device.capabilities?.hostname, !host.isEmpty, host != device.name {
            parts.append(host)
        }
        if !device.isRevoked, let version = device.version, !version.isEmpty { parts.append(version) }
        let line = parts.joined(separator: " · ")
        return [line, device.enrollment.flatMap(DeviceJoinPresentation.joinLabel)].compactMap(\.self).joined(separator: "\n")
    }

    private var outstanding: Bool {
        care.model.checksOutstanding || device.updateOutstanding
    }

    private var health: DeviceDoctorEntry? {
        care.model.health?[device.id]
    }

    private var updatable: Bool {
        care.model.target != nil && device.acceptsUpdate
    }

    /// The version the device runs and the one an update brings it to, when an update can be asked for from here.
    private var versionStep: String? {
        guard updatable, let version = device.version, !version.isEmpty, let target = care.model.target else { return nil }
        return "\(version) → \(target)"
    }

    private var keptPaired: String? {
        care.managed.flatMap { $0.keepsDevicePaired(device.id) ? $0.reason : nil }
    }

    // MARK: What needs the owner

    @ViewBuilder
    private var problems: some View {
        let behind = !device.isRevoked && device.versionState == "behind"
        if answer != nil || !device.notices.isEmpty || behind || updatable {
            Section {
                if let answer { DeviceAnswerRow(answer: answer).accessibilityIdentifier("devices.answer") }
                ForEach(device.notices) { DeviceNoticeRow(notice: $0) }
                if behind {
                    HStack(spacing: Theme.Spacing.md) {
                        GroupedRow(title: DeviceCareCopy.updateAvailable, caption: versionStep ?? DeviceCareCopy.behind(device))
                        Spacer(minLength: 0)
                        if updatable {
                            Button("Update…") { updating = [device] }.buttonStyle(.borderless).disabled(busy)
                        }
                    }
                } else if updatable {
                    Button("Update device…") { updating = [device] }.disabled(busy)
                }
            }
            .groupedRows()
        }
    }

    /// A revoked integration keeps its row only to be taken off its level.
    @ViewBuilder
    private var level: some View {
        if let changed = actions.accessLevelChanged, device.kind == DevicePairingRequest.integrationKind,
           !device.isRevoked || device.accessLevelId != nil {
            Section {
                IntegrationLevelRow(device: device, previewOverview: previewAccess, changed: changed)
            }
            .groupedRows()
        }
    }

    // MARK: What can be done with it

    private var offered: [DeviceMenuItem] {
        DeviceActions.menu(for: device, isThis: isThis, keptPaired: keptPaired != nil)
    }

    @ViewBuilder
    private var everyday: some View {
        let items = offered.filter { !$0.action.destructive }
        if !items.isEmpty {
            Section {
                ForEach(items) { item in
                    Button("\(item.action.title)…") { perform(item.action) }.disabled(busy || !item.enabled)
                }
            } footer: {
                if items.contains(where: { !$0.enabled }) {
                    Text(isThis ? "You can't repair the phone you are using." : "A device can be repaired while it is offline.")
                }
            }
            .groupedRows()
        }
    }

    private var ending: some View {
        Section {
            ForEach(offered.filter(\.action.destructive)) { item in
                Button("\(item.action.title)…", role: .destructive) { perform(item.action) }
                    .disabled(busy || !item.enabled)
                    .accessibilityIdentifier("devices.\(item.action.rawValue)")
            }
        } footer: {
            if let keptPaired { Text(keptPaired) }
        }
        .groupedRows()
    }

    private func perform(_ action: DeviceAction) {
        switch action {
        case .update: updating = [device]
        case .repair: repairing = true
        case .revoke: revoking = true
        case .forget: prepareForget()
        }
    }

    // MARK: Advanced

    private var advancedSection: some View {
        Section {
            GroupedDisclosure(isExpanded: $advanced, identifier: "devices.advanced") {
                LabeledContent("Paired", value: formatUnixMillisAgo(device.pairedAt))
                LabeledContent("Last activity", value: activity)
                if let path { LabeledContent("Connection", value: path.label) }
                GatewaySettingsCopyRow(text: device.id, label: String(localized: "Device id"))
                credentials
            } label: {
                Text(String(localized: "Advanced"))
            }
        } footer: {
            if advanced, !device.isRevoked, tokens != nil {
                Text(withCode(String(localized: """
                To add a token, run this in a terminal: `omnesis tokens create --device <device> --scopes …`
                """)))
            }
        }
        .groupedRows()
        .task(id: advanced) { if advanced { await actions.loadTokens(device.id) } }
    }

    private var path: GatewayConnectionPath? {
        device.isRevoked ? nil : device.connectionPath.flatMap(GatewayConnectionPath.init)
    }

    private var activity: String {
        isThis ? String(localized: "now") : device.lastSeenAt.map(formatUnixMillisAgo) ?? String(localized: "not recorded")
    }

    @ViewBuilder
    private var credentials: some View {
        if let tokens {
            if tokens.isEmpty { Text(String(localized: "No tokens")).foregroundStyle(Theme.textSecondary) }
            ForEach(tokens) { token in
                TokenRow(token: token, onRevoke: busy || keptPaired != nil ? nil : { revokingToken = token.id })
            }
        } else {
            GatewaySettingsWaitingRow(text: String(localized: "Loading tokens…"))
        }
    }

    // MARK: Running an action

    private func revokeFailure(_ reason: String) -> String {
        String(localized: "Revoke failed: \(reason)")
    }

    private func impactFailure(_ reason: String) -> String {
        String(localized: "This device's sources could not be checked: \(reason)")
    }

    private func run(
        failure: @escaping (String) -> String = { $0 },
        _ action: @escaping () async throws -> DeviceCareAnswer?
    ) {
        busy = true
        answer = nil
        Task {
            defer { busy = false }
            do {
                answer = try await action()
            } catch {
                answer = DeviceCareAnswer(ok: false, text: failure(deviceGatewayMessage(error)))
            }
        }
    }

    private func runHealth() {
        run { try await care.onRunHealth(device.id) }
    }

    private func prepareForget() {
        run(failure: impactFailure) {
            forgetting = try await actions.forgetImpact(device)
            return nil
        }
    }
}

private func agentHarnessLabel(_ harness: String) -> String {
    switch harness.lowercased() {
    case "openclaw": "OpenClaw"
    case "hermes": "Hermes"
    default: harness
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Device — computer, advanced open") {
    NavigationStack {
        DevicePage(
            device: PreviewMocks.deviceCollector,
            tokens: PreviewMocks.deviceTokens[PreviewMocks.deviceCollector.id],
            advanced: true
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Device — agent, no tokens") {
    NavigationStack { DevicePage(device: PreviewMocks.deviceAgent, tokens: [], advanced: true) }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Device — loading tokens") {
    NavigationStack { DevicePage(device: PreviewMocks.devicePhone, isThis: true, advanced: true) }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Device — revoked") {
    NavigationStack { DevicePage(device: PreviewMocks.deviceRevoked) }.environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Device — joined with Omnesis account") {
    NavigationStack { DevicePage(device: PreviewMocks.deviceJoinedWithGoogle) }.environment(AppStore.preview())
}
#endif
#endif
