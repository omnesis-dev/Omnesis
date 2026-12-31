// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

extension PreviewSnapshotTests {
    /// Pages whose rows open other pages are drawn inside a navigation stack: outside one, those rows look disabled.
    private func agentAccess(_ name: String, height: CGFloat = 852, owner: Bool = true, @ViewBuilder _ view: () -> some View) {
        snapshot(
            NavigationStack { view() }.environment(AppStore.preview(
                statusSnapshot: owner ? PreviewMocks.ownerActionsSnapshot : nil,
                sourceIconByType: PreviewMocks.accessGalleryIcons
            )),
            name: "agent-access-" + name,
            size: CGSize(width: 393, height: height),
            ignoresSafeArea: true,
            standardRange: true
        )
    }

    /// The connect guide at each place an agent runs, with an agent that arrived, and with nothing to sign in at.
    func testAgentAccessConnectGuide() {
        let logos = ["codex": PreviewMocks.accessAgentLogos["Codex"], "chatgpt": PreviewMocks.accessAgentLogos["ChatGPT"]]
            .compactMapValues(\.self)
        agentAccess("guide-away", height: 1700) {
            AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .away), previewLogos: logos)
        }
        agentAccess("guide-home-not-allowed") {
            AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .home, homeAllowed: false))
        }
        agentAccess("guide-arrived", height: 1100) {
            AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .machine, arrival: true))
        }
        agentAccess("guide-allowed", height: 1100) {
            AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .machine, allowed: true))
        }
        agentAccess("guide-no-address") {
            AgentConnectView(previewModel: PreviewMocks.agentConnectModel(at: .away, oauth: false))
        }
    }

    /// One agent's steps: a certificate to carry over, one that cannot use the address, and a machine to pair.
    func testAgentAccessSetup() {
        agentAccess("setup-claude-code-home", height: 1500) {
            AgentSetupView(model: PreviewMocks.agentConnectModel(at: .home), agentId: "claude-code") { _ in }
        }
        agentAccess("setup-codex-blocked") {
            AgentSetupView(model: PreviewMocks.agentConnectModel(at: .home), agentId: "codex") { _ in }
        }
        agentAccess("setup-openclaw-code", height: 1100) {
            AgentSetupView(
                model: PreviewMocks.agentConnectModel(at: .away),
                agentId: "openclaw",
                previewPairing: PreviewMocks.agentPairing
            ) { _ in }
        }
    }

    /// What an approval says until the assistant is connected.
    func testAgentAccessApprovedProgress() {
        let states: [(String, AccessApprovedAgent.Progress)] = [
            ("waiting", .waiting), ("connected", .signedIn), ("reached", .reached(1_772_400_000_000)), ("unconfirmed", .unconfirmed),
        ]
        for (name, progress) in states {
            agentAccess("approved-" + name, height: 420) {
                AccessAuthorizationOutcomeContent(outcome: .approved, clientName: "ChatGPT", signIn: progress) {}
            }
        }
    }

    func testAgentAccessConnection() {
        let overview = PreviewMocks.accessConnectedAgentsOverview
        let logo = PreviewMocks.accessAgentLogos["ChatGPT"]
        agentAccess("connection") {
            AccessConnectionView(
                connectionId: "principal-aurora", overview: overview, previewHosts: PreviewMocks.accessHosts(), previewLogo: logo
            )
        }
        agentAccess("connection-expired-older-gateway", owner: false) {
            AccessConnectionView(connectionId: "principal-riverside", overview: overview)
        }
        agentAccess("connection-removing", height: 520) {
            AccessRemoveConnectionSheet(
                connection: PreviewMocks.accessConnection("principal-riverside"), level: overview.levels[1]
            ) { _ in }
        }
        agentAccess("connection-moving") {
            AccessMoveConnectionSheet(
                connection: PreviewMocks.accessConnection("principal-aurora"),
                overview: overview,
                previewLevelId: overview.levels[1].id
            ) {}
        }
    }

    func testAgentAccessHost() {
        let overview = PreviewMocks.accessConnectedAgentsOverview
        let connection = PreviewMocks.accessConnection("principal-aurora")
        let hosts = PreviewMocks.accessHosts()
        agentAccess("host", height: 1100) {
            AccessHostView(
                connection: connection,
                overview: overview,
                identity: hosts,
                previewHook: .init(available: true, hook: PreviewMocks.accessHook),
                previewNotice: "planner now gets “Research assistant” for jamie@example.com."
            )
        }
        agentAccess("host-expired", height: 1000) {
            AccessHostView(connection: connection, overview: overview, identity: PreviewMocks.accessHosts(expired: true))
        }
        agentAccess("host-agent") {
            let person = hosts.bindings[0].people.first { $0.person == "maya@example.com" }!
            AccessHostChangeSheet(
                change: .agent(person: person, person.agents[0]), binding: hosts.bindings[0], levels: overview.levels
            ) { _ in }
        }
        agentAccess("host-new-agent") {
            AccessHostChangeSheet(change: .agent(person: nil, nil), binding: hosts.bindings[0], levels: overview.levels) { _ in }
        }
        agentAccess("host-hook") {
            AccessConnectionHookView(
                model: .init(
                    connectionId: "principal-aurora",
                    preview: .init(available: true, hook: PreviewMocks.accessHook, secret: "whsec_ZXhhbXBsZS1vbmx5")
                ),
                locked: false
            )
        }
        agentAccess("host-binding", height: 1000) {
            AccessHostBindingSheet(
                connection: connection,
                binding: nil,
                audiences: hosts.audiences,
                previewIssuer: "https://agents.example.com",
                previewCheck: .init(ok: true, keys: 2)
            ) {}
        }
    }

    func testAgentAccessIntegration() {
        let overview = PreviewMocks.accessCanonicalOverview
        agentAccess("integration-level") {
            AccessIntegrationLevelSheet(
                deviceId: "device-speaker", name: "Kitchen speaker", levelId: overview.levels[0].id, overview: overview
            )
        }
        agentAccess("integration-pairing") {
            PairDeviceForm(
                ownerActions: true,
                previewLevels: accessLevelsForIntegrations(overview),
                request: .init(kind: "integration", name: "Kitchen speaker", level: overview.levels[0])
            )
        }
        agentAccess("integration-code") {
            PairingResultView(
                pending: PreviewMocks.pendingPairing,
                kind: "integration",
                gatewayURL: "https://omnesis.example.com",
                levelName: overview.levels[0].name
            )
        }
        agentAccess("integration-card") {
            DevicePage(
                device: PreviewMocks.integrationDevice,
                actions: DevicePageActions(accessLevelChanged: {}),
                previewAccess: overview
            )
        }
    }
}
