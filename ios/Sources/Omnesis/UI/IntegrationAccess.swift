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
/// `http` is nil where curl could not check it reached this gateway.
func integrationRedeemCommands(
    gatewayURL: String,
    pairingCode: String,
    pin: PairingCertificatePin? = nil
)
    -> (cli: String, http: String?) {
    let origin = gatewayURL.hasSuffix("/") ? String(gatewayURL.dropLast()) : gatewayURL
    return (
        cli: "omnesis devices redeem \(pairingCode) --gateway-url \(origin) --save ~/.config/omnesis/integration.token"
            + pairingTrustFlag(pin),
        http: pairingCurlCommand(origin: origin, body: #"{"pairingCode":"\#(pairingCode)","kind":"integration"}"#, pin: pin)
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
        Section(String(localized: "Name")) {
            TextField(String(localized: "Name"), text: $request.name, prompt: Text(verbatim: ""))
                .onChange(of: request.name) { request.name = accessConnectionClampedName(request.name) }
        }
        .groupedRows()
        Section {
            ForEach(levels) { level in
                GroupedChoice(selected: request.level?.id == level.id) { request.level = level } label: {
                    AccessLevelSummaryLabel(level: level)
                }
            }
            GroupedChoice(selected: request.level == nil) { request.level = nil } label: {
                GroupedRow(title: String(localized: "Choose later"), caption: String(localized: "Its questions are refused until then."))
            }
            AccessProblemRow(text: problem)
        } header: {
            Text(String(localized: "Access level"))
        } footer: {
            Text(String(localized: """
            An integration reads your data only through its access level: the sources its answers may use and the privacy \
            policy that reviews them.
            """))
        }
        .groupedRows()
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

/// What an integration's questions meet once it redeems its code.
enum IntegrationAnswers: Equatable {
    case chosen(level: String)
    case kept(level: String)
    /// It keeps its level, whose name could not be read.
    case keptUnread
    case refused

    /// `chosen` is the level a new integration's code was made with; `keptLevelId` the one a repaired integration
    /// holds. Questions are refused on no level, and on one that is gone or cannot answer. `overview` is nil when
    /// the levels could not be read.
    init(chosen: AccessLevelSummary?, keptLevelId: String?, overview: AccessOverview?) {
        if let chosen {
            self = .chosen(level: chosen.name)
        } else if let keptLevelId {
            guard let overview else {
                self = .keptUnread
                return
            }
            let level = accessLevelsForIntegrations(overview).first { $0.id == keptLevelId }
            self = level.map { .kept(level: $0.name) } ?? .refused
        } else {
            self = .refused
        }
    }

    var sentence: String {
        switch self {
        case .chosen(let level):
            String(localized: "Its answers use the access level “\(level)”.")
        case .kept(let level):
            String(localized: "It comes back on the access level “\(level)”.")
        case .keptUnread:
            String(localized: "It keeps the access level it already has.")
        case .refused:
            String(localized: "Its questions are refused until you choose its access level on its page in Devices.")
        }
    }
}

/// What to run where the integration runs, and the access level it answers under.
@available(iOS 17.0, *)
struct IntegrationRedeemSteps: View {
    let gatewayURL: String
    let pairingCode: String
    let answers: IntegrationAnswers
    var pin: PairingCertificatePin?

    var body: some View {
        let outcome = answers.sentence
        let commands = integrationRedeemCommands(gatewayURL: gatewayURL, pairingCode: pairingCode, pin: pin)
        let note = pairingPinNote(pin)
        PairingStepGroup(
            words: String(localized: "On the computer the integration runs on, save its credentials to a file it reads:"),
            note: commands.http == nil ? [note, outcome].compactMap(\.self).joined(separator: "\n\n") : note
        ) {
            AgentCopyBox(value: commands.cli)
        }
        if let http = commands.http {
            PairingStepGroup(
                words: String(localized: "No Omnesis command there? Use this one, and keep the token it returns:"),
                note: outcome
            ) {
                AgentCopyBox(value: http)
            }
        }
    }
}

/// An integration's access level on its device's page, and the way to change it.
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
        HStack(spacing: Theme.Spacing.md) {
            GroupedRow(title: String(localized: "Access level"), caption: summary ?? "–")
            Spacer(minLength: 0)
            Button(String(localized: "Change")) { choosing = true }
                .buttonStyle(.borderless)
                .frame(minHeight: Theme.tapTarget)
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
