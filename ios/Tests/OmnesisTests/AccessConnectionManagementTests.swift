// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
#if canImport(SwiftUI)
import SwiftUI
#endif
import XCTest

/// What one connection's page, its agent host and an integration's code show and offer.
final class AccessConnectionManagementTests: XCTestCase {
    private func overview(
        connections: Int = 1,
        devices: [AccessLevelSummary.Device] = [],
        credentials: [AccessCredentialSummary] = [],
        expiresAt: Int64? = nil,
        levelId: String? = "level-1"
    )
        -> AccessOverview {
        .init(
            principals: [.init(
                id: "p1",
                name: "Desk",
                kind: "interactive",
                grants: [.init(
                    id: "g1",
                    name: "Desk",
                    revision: 1,
                    rules: [.notes],
                    credentials: credentials,
                    expiresAt: expiresAt,
                    revokedAt: nil,
                    levelId: levelId
                )],
                revokedAt: nil
            )],
            sources: [],
            policyFamilies: [],
            levels: [.init(
                id: "level-1",
                name: "Notes",
                revision: 1,
                rules: [.notes],
                connectionCount: connections,
                devices: devices,
                createdAt: 1,
                updatedAt: 1
            )]
        )
    }

    private func signIn(_ status: String, revoked: Bool = false) -> AccessCredentialSummary {
        .init(id: status, label: "Desk", status: status, revokedAt: revoked ? 1 : nil, lastUsedAt: nil)
    }

    private func detail(_ overview: AccessOverview) -> AccessConnectionDetail? {
        .init(id: "p1", overview: overview, nowMillis: 100)
    }

    func testAnIntegrationsCodeSaysWhatItsQuestionsMeet() {
        func level(_ id: String, _ name: String, _ rule: AccessGrantRule) -> AccessLevelSummary {
            .init(id: id, name: name, revision: 1, rules: [rule], connectionCount: 0, createdAt: 1, updatedAt: 1)
        }
        let voice = level(
            "level-voice",
            "Voice answers",
            .answer(sources: .init(mode: .all, sourceIds: []), release: .unreviewed)
        )
        let read = AccessOverview(
            principals: [],
            sources: [],
            policyFamilies: [],
            levels: [voice, level("level-notes", "Notes", .notes)]
        )
        func answers(chosen: AccessLevelSummary? = nil, kept: String? = nil, _ overview: AccessOverview?) -> IntegrationAnswers {
            .init(chosen: chosen, keptLevelId: kept, overview: overview)
        }
        XCTAssertEqual(answers(chosen: voice, nil), .chosen(level: "Voice answers"))
        XCTAssertEqual(answers(kept: "level-voice", read), .kept(level: "Voice answers"))
        // Levels that could not be read never turn into a refusal.
        XCTAssertEqual(answers(kept: "level-voice", nil), .keptUnread)
        XCTAssertEqual(answers(kept: "level-gone", read), .refused)
        // A level without Answer refuses questions.
        XCTAssertEqual(answers(kept: "level-notes", read), .refused)
        XCTAssertEqual(answers(nil), .refused)
        XCTAssertEqual(IntegrationAnswers.keptUnread.sentence, "It keeps the access level it already has.")
    }

    func testAConnectionsStateComesFromItsSignIns() {
        XCTAssertEqual(detail(overview())?.state, .pending)
        XCTAssertEqual(detail(overview(credentials: [signIn("active")]))?.state, .active)
        XCTAssertEqual(detail(overview(credentials: [signIn("pending")]))?.state, .pending)
        XCTAssertEqual(detail(overview(credentials: [signIn("active", revoked: true)]))?.state, .signedOut)
        XCTAssertEqual(detail(overview(credentials: [signIn("active")], expiresAt: 100))?.state, .expired)
    }

    func testRemovingOffersToDeleteOnlyALevelNothingElseUses() {
        XCTAssertEqual(detail(overview())?.levelLeftUnused(hostUses: [:])?.id, "level-1")
        XCTAssertNil(detail(overview(connections: 2))?.levelLeftUnused(hostUses: [:]))
        XCTAssertNil(detail(overview(devices: [.init(id: "d", name: "Speaker", kind: "integration")]))?.levelLeftUnused(hostUses: [:]))
        XCTAssertNil(detail(overview())?.levelLeftUnused(hostUses: ["level-1": 1]))
    }

    #if canImport(SwiftUI) && canImport(UIKit)
    /// The level stays unless the owner asks for it to go.
    func testRemovingKeepsTheLevelByDefault() throws {
        let sheet = try AccessRemoveConnectionSheet(connection: XCTUnwrap(detail(overview())), level: overview().levels[0]) { _ in }
        let deletesLevel = Mirror(reflecting: sheet).children.first { $0.label == "_deletesLevel" }?.value as? State<Bool>
        XCTAssertEqual(try XCTUnwrap(deletesLevel).wrappedValue, false)
    }
    #endif

    func testAConnectionOnNoListedLevelIsStillListed() {
        XCTAssertTrue(accessUnlistedConnections(overview(), nowMillis: 100).isEmpty)
        XCTAssertEqual(accessUnlistedConnections(overview(levelId: nil), nowMillis: 100).map(\.id), ["p1"])
        XCTAssertEqual(accessUnlistedConnections(overview(levelId: "gone"), nowMillis: 100).map(\.id), ["p1"])
    }

    func testANewLevelTakesTheFirstFreeName() {
        let levels = overview().levels
        XCTAssertEqual(accessFreeLevelName("Desk", levels: levels), "Desk")
        XCTAssertEqual(accessFreeLevelName("Notes", levels: levels), "Notes 2")
    }

    func testALevelOnlyAgentHostsUseCannotBeDeletedYet() {
        let overview = overview(connections: 0, levelId: nil)
        XCTAssertNil(AccessLevelUsage(level: overview.levels[0], overview: overview).deletionBlock)
        XCTAssertNotNil(AccessLevelUsage(level: overview.levels[0], overview: overview, hostUses: 1).deletionBlock)
    }

    // MARK: Agent hosts

    func testABindingGroupsItsAgentsByPerson() {
        let binding = AccessHostBinding(
            connectionId: "p1",
            issuer: "https://agents.example.com",
            audience: "https://omnesis.example.com/mcp",
            agents: [
                .init(id: "1", person: "maya@example.com", agent: "instance:planner", levelId: "level-1"),
                .init(id: "2", person: "Studio", agent: "instance:planner", levelId: nil),
            ],
            defaults: [.init(person: "jamie@example.com", levelId: "level-1")]
        )
        XCTAssertEqual(binding.people.map(\.person), ["jamie@example.com", "maya@example.com", "Studio"])
        XCTAssertEqual(binding.people.map(\.offersDefault), [true, true, false])
        XCTAssertEqual(AccessHostIdentity(bindings: [binding], audiences: []).levelUses, ["level-1": 2])
    }

    func testAnExpiredBindingOffersOnlyTheLevelItHas() {
        let binding = AccessHostBinding(connectionId: "p1", issuer: "", audience: "", state: "expired")
        let levels = overview().levels
        XCTAssertEqual(binding.offeredLevels(levels, current: "level-1").map(\.id), ["level-1"])
        XCTAssertTrue(binding.offeredLevels(levels, current: nil).isEmpty)
    }

    func testAnAgentIsNamedTheWayTheGatewaySavesIt() {
        XCTAssertEqual(accessHostAgentName(" Researcher-1 "), "instance:researcher-1")
        XCTAssertEqual(accessHostAgentName("instance:planner"), "instance:planner")
        XCTAssertNil(accessHostAgentName("1st"))
        XCTAssertNil(accessHostAgentName(""))
    }

    func testAnotherSpellingOfTheSameHostIsNoChange() {
        XCTAssertEqual(accessIssuerOrigin("https://Agents.example.com:443/"), "https://agents.example.com")
        XCTAssertEqual(accessIssuerOrigin("http://localhost:9000"), "http://localhost:9000")
    }

    // MARK: Integrations

    func testAnIntegrationsCodeNeedsAName() {
        XCTAssertTrue(DevicePairingRequest(kind: "ios").isReady)
        XCTAssertNil(DevicePairingRequest(kind: "ios", name: "Speaker", level: overview().levels[0]).integrationLevel)
        XCTAssertFalse(DevicePairingRequest(kind: "integration", name: "  ").isReady)
        XCTAssertEqual(DevicePairingRequest(kind: "integration", name: " Speaker ").integrationName, "Speaker")
    }

    func testAnIntegrationIsOfferedOnlyWhereItsLevelCanBeChosen() {
        XCTAssertFalse(DeviceKindMeta.pairKinds(ownerActions: false).contains("integration"))
        XCTAssertTrue(DeviceKindMeta.pairKinds(ownerActions: true).contains("integration"))
    }

    func testAnIntegrationsCommandsNameThisGateway() {
        let commands = integrationRedeemCommands(gatewayURL: "https://gateway.example/", pairingCode: "FICTION-2486")
        XCTAssertEqual(
            commands.cli,
            "omnesis devices redeem FICTION-2486 --gateway-url https://gateway.example --save ~/.config/omnesis/integration.token"
        )
        XCTAssertEqual(commands.http?.contains(#""kind":"integration""#), true)
    }

    // MARK: Refusals

    func testARefusalIsWordedAndAnUnknownOneIsNot() {
        func failure(_ status: Int, _ body: String) -> String? {
            accessActionFailure(
                GatewayClient.Error.serverError(status: status, body: body), known: ["stale-revision": "Changed"], fallback: "Failed"
            )
        }
        XCTAssertEqual(failure(409, #"{"error":"stale-revision"}"#), "Changed")
        XCTAssertEqual(failure(400, #"{"error":"some-later-name"}"#), "Failed")
        XCTAssertEqual(failure(400, #"{"error":"Name the integration first."}"#), "Name the integration first.")
        XCTAssertNotEqual(accessActionFailure(GatewayClient.Error.forbidden, fallback: "Failed"), "Failed")
    }
}
