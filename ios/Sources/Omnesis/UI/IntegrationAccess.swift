// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a pairing code is asked for: the kind of device and, for an integration, its name and access level.
struct DevicePairingRequest: Equatable {
    static let integrationKind = "integration"

    var kind: String
    var name = ""
    /// The level an integration's questions are answered under; nil refuses them until one is chosen.
    var level: AccessLevelSummary?

    private var isIntegration: Bool {
        kind == Self.integrationKind
    }

    /// An integration is named for what it is. Every other kind names itself when it redeems the code.
    var integrationName: String? {
        isIntegration ? accessConnectionTrimmedName(name) : nil
    }

    var integrationLevel: AccessLevelSummary? {
        isIntegration ? level : nil
    }

    var isReady: Bool {
        !isIntegration || integrationName != nil
    }
}

/// The two ways an integration's machine turns its code into a token.
func integrationRedeemCommands(gatewayURL: String, pairingCode: String) -> (cli: String, http: String) {
    let origin = gatewayURL.hasSuffix("/") ? String(gatewayURL.dropLast()) : gatewayURL
    return (
        cli: "omnesis devices redeem \(pairingCode) --gateway-url \(origin) --save ~/.config/omnesis/integration.token",
        http: """
        curl -X POST \(origin)/devices/pair \\
          -H 'Content-Type: application/json' \\
          -d '{"pairingCode":"\(pairingCode)","kind":"integration"}'
        """
    )
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Why a pairing code was not made, or nil when the owner closed the passkey page themselves.
@available(iOS 17.0, *)
func devicePairingFailure(_ error: Error, during action: String) -> String? {
    let failed = "\(action) failed: "
    guard error is GatewayStepUpError else { return failed + deviceGatewayMessage(error) }
    return accessActionFailure(error, fallback: failed + "bad gateway response")
}

/// The two things an integration's code is made with: its name, and the access level its questions are answered under.
@available(iOS 17.0, *)
struct IntegrationPairFields: View {
    @Environment(AppStore.self) private var store
    @Binding var request: DevicePairingRequest
    @State private var levels: [AccessLevelSummary]
    @State private var problem: String?

    init(request: Binding<DevicePairingRequest>, previewLevels: [AccessLevelSummary] = []) {
        _request = request
        _levels = State(initialValue: previewLevels)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "Name")).accessText(.label, color: AccessUI.secondary)
            TextField(String(localized: "Name"), text: $request.name, prompt: Text(verbatim: ""))
                .modifier(AccessFieldChrome())
                .onChange(of: request.name) { request.name = accessConnectionClampedName(request.name) }
            Text(String(localized: "Access level")).accessText(.label, color: AccessUI.secondary).padding(.top, 8)
            ForEach(levels) { level in
                AccessLevelChoiceCard(level: level, selected: request.level?.id == level.id) { request.level = level }
            }
            AccessOptionCard(
                title: String(localized: "Choose later — questions refused until then"),
                selected: request.level == nil
            )
            .onTapGesture { request.level = nil }
            Text(String(localized: """
            An integration reads your data only through its access level: the sources its answers may use and the privacy \
            policy that reviews them.
            """))
            .accessText(.rowSecondary, color: AccessUI.secondary)
            .fixedSize(horizontal: false, vertical: true)
            AccessProblemText(text: problem, top: 0)
        }
        .task { await load() }
    }

    private func load() async {
        guard let client = store.access else { return }
        do {
            levels = try await accessLevelsForIntegrations(client.overview())
        } catch {
            problem = accessActionFailure(error, fallback: String(localized: "The access levels could not be loaded."))
        }
    }
}

/// What to run where the integration runs, and the access level it answers under.
@available(iOS 17.0, *)
struct IntegrationRedeemSteps: View {
    let gatewayURL: String
    let pairingCode: String
    let levelName: String?
    let repaired: Bool

    private var outcome: String {
        guard let levelName else {
            return String(localized: "Its questions are refused until you choose its access level on its card.")
        }
        return repaired
            ? String(localized: "It comes back on the access level “\(levelName)”.")
            : String(localized: "Its answers use the access level “\(levelName)”.")
    }

    var body: some View {
        let commands = integrationRedeemCommands(gatewayURL: gatewayURL, pairingCode: pairingCode)
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "On the machine the integration runs on, redeem the code into a token file it reads:"))
                .accessText(.rowSecondary)
            AgentCopyBox(value: commands.cli)
            Text(String(localized: "No Omnesis CLI there? Redeem the code directly and keep the returned token:"))
                .accessText(.rowSecondary)
            AgentCopyBox(value: commands.http)
            Text(outcome).accessText(.rowSecondary, color: AccessUI.secondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// An integration's access level on its device card, and the way to change it.
@available(iOS 17.0, *)
struct IntegrationLevelRow: View {
    @Environment(AppStore.self) private var store
    let device: DeviceRecord
    let changed: () async -> Void
    @State private var overview: AccessOverview?
    @State private var choosing = false

    init(device: DeviceRecord, previewOverview: AccessOverview? = nil, changed: @escaping () async -> Void) {
        self.device = device
        self.changed = changed
        _overview = State(initialValue: previewOverview)
    }

    /// Nil until the levels are read.
    private var summary: String? {
        guard let id = device.accessLevelId else {
            return String(localized: "This integration's questions are refused until you choose an access level.")
        }
        guard let overview else { return nil }
        return accessLevelsForIntegrations(overview).first { $0.id == id }?.name
            ?? String(localized: "Its access level is gone or can no longer answer, so this integration's questions are refused.")
    }

    var body: some View {
        HStack(alignment: .center, spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(String(localized: "Access level")).scaledFont(size: 12, weight: .semibold).foregroundStyle(Theme.textSecondary)
                Text(summary ?? "–").scaledFont(size: 14).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button(String(localized: "Change")) { choosing = true }
                .scaledFont(size: 14, weight: .medium)
                .tint(Theme.accent)
                .frame(minHeight: 44)
        }
        .task(id: device.accessLevelId) { await load() }
        .sheet(isPresented: $choosing) {
            AccessIntegrationLevelSheet(
                deviceId: device.id,
                name: device.name,
                levelId: device.accessLevelId,
                onlyRemoves: device.isRevoked,
                saved: changed
            )
        }
    }

    private func load() async {
        guard let client = store.access, let fresh = try? await client.overview(), client.isCurrent(store.access) else { return }
        overview = fresh
    }
}
#endif
