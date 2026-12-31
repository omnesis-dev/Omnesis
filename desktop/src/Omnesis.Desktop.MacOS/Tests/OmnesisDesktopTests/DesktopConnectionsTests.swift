// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopConnectionsTests: XCTestCase {
    func testOpenSetupClosesConnectionDetailsEvenWhenAlreadyInSetup() {
        let store = DesktopStore(startRuntime: false)
        for origin in [DesktopStore.Destination.setup, .settings] {
            store.destination = origin
            var dismissed = false
            DesktopLibraryConnectionView.openSetup(store: store) { dismissed = true }
            XCTAssertTrue(dismissed)
            XCTAssertEqual(store.destination, .setup)
        }
    }

    func testReadyAuthorizedRelayIsTheOnlyCopiedAddress() async throws {
        let script = ScriptedDesktopHTTP { request in
            switch request.url?.path {
            case "/admin/cloud-relay": return #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://library.example.com/mcp"}}"#
            case "/admin/access": return Self.overviewJSON
            default: throw URLError(.unsupportedURL)
            }
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopConnections()
        await model.load(context: DesktopAPIContext(api: fixture.api, id: 1))
        XCTAssertEqual(model.mcpURL?.absoluteString, "https://library.example.com/mcp")
        XCTAssertEqual(model.gatewayOrigin?.absoluteString, "https://library.example.com")
        XCTAssertNil(model.failure)
    }

    func testAReadThePageCancelledDoesNotHoldUpTheNextOne() async throws {
        let script = ScriptedDesktopHTTP { request in
            request.url?.path == "/admin/access" ? Self.overviewJSON
                : #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://library.example.com/mcp"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopConnections(), context = DesktopAPIContext(api: fixture.api, id: 1)
        let shownBefore = Task { await model.load(context: context) }
        await Task.yield()
        shownBefore.cancel()
        await model.load(context: context)
        XCTAssertNotNil(model.overview)
        XCTAssertNil(model.failure)
        await shownBefore.value
    }

    func testAssistantWaitsForAddressThenContinuesWithoutReopeningOrIssuingACode() async throws {
        let lock = NSLock()
        var reads = 0
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access" { return Self.overviewJSON }
            guard request.url?.path == "/admin/cloud-relay" else { throw URLError(.unsupportedURL) }
            return lock.withLock {
                reads += 1
                return reads == 1 ? #"{"enabled":true,"publicMcp":{"ready":false}}"#
                    : #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://library.example.com/mcp"}}"#
            }
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopConnections()
        await model.loadReadyAddress(context: DesktopAPIContext(api: fixture.api, id: 1), interval: .milliseconds(1))
        XCTAssertEqual(model.mcpURL?.absoluteString, "https://library.example.com/mcp")
        XCTAssertFalse(model.waitingForAddress)
        XCTAssertNil(model.failure)
        XCTAssertEqual(script.requests.count, 4)
        XCTAssertTrue(script.requests.allSatisfy { $0.httpMethod == "GET" })
    }

    private nonisolated static let failedBootstrap = #"""
    {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},
     "certificate":{"state":"bootstrap","lastError":"certificate-renewal-failed"},
     "publicMcp":{"ready":false,"url":"https://library.example.com/mcp"}}
    """#

    func testFailedBootstrapEndsPairingWaitWithoutIssuingACodeEvenWithAnAdvertisedAddress() async throws {
        for ready in [false, true] {
            let response = Self.failedBootstrap.replacingOccurrences(of: #""ready":false"#, with: #""ready":\#(ready)"#)
            let lock = NSLock()
            var reads = 0
            let script = ScriptedDesktopHTTP { request in
                if request.url?.path == "/admin/access" { return Self.overviewJSON }
                guard request.url?.path == "/admin/cloud-relay" else { throw URLError(.unsupportedURL) }
                // Bound a regression that would otherwise keep polling forever.
                return try lock.withLock {
                    reads += 1
                    guard reads == 1 else { throw URLError(.timedOut) }
                    return response
                }
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopConnections(), pairing = DesktopPhonePairing()
            pairing.addressRetryInterval = .milliseconds(1)
            await pairing.requestCode(context: DesktopAPIContext(api: fixture.api, id: 1), connections: model)?.value
            XCTAssertNil(pairing.payload)
            XCTAssertEqual(script.requests.count, 2)
            XCTAssertEqual(model.readiness, .certificateFailed)
            XCTAssertTrue(model.readiness?.needsRepair == true)
            XCTAssertEqual(model.failure, DesktopRelayReadiness.certificateFailed.message)
            XCTAssertFalse(model.waitingForAddress)
            XCTAssertNil(model.gatewayOrigin)
            XCTAssertNil(model.mcpURL)
            XCTAssertTrue(script.requests.allSatisfy { $0.httpMethod == "GET" })
        }
    }

    func testReviewShowsReconnectForFailedBootstrapEvenWithAnOnlineTunnel() async throws {
        let script = ScriptedDesktopHTTP { _ in Self.failedBootstrap }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = DesktopState(phase: .ready, mode: "home", connection: fixture.api.connection, encrypted: true)
        store.api = fixture.api
        try await DesktopSnapshotRenderer.render(
            DesktopLibraryConnectionView().environment(store),
            name: "library-connection-failed-bootstrap",
            size: CGSize(width: 720, height: 540)
        ) { host in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Couldn’t secure this Mac’s address", in: host))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Its secure address couldn’t be set up", in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your devices can reach your library", in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Preparing your secure address", in: host))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("library-connection-reconnect", in: host).isAccessibilityEnabled())
        }
    }

    func testReviewRequiresFreshCoordinatorEvidenceAndSeparatesFirstProbeFromFailure() async throws {
        let cases: [(String, DesktopLibraryConnectionFlow.Summary)] = [
            (#"{"ready":true}"#, .ready),
            (#"{"ready":false}"#, .checking),
            (#"{"ready":false,"lastError":"public-endpoint-unreachable"}"#, .repair),
        ]
        for (probe, expected) in cases {
            let script = ScriptedDesktopHTTP { _ in
                #"""
                {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},
                 "certificate":{"state":"valid"},"publicMcp":\#(probe)}
                """#
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let flow = DesktopLibraryConnectionFlow()
            flow.bind(DesktopAPIContext(api: fixture.api, id: 1))
            await flow.load()
            XCTAssertEqual(flow.summary(route: .ready), expected)
            XCTAssertNotEqual(flow.summary(route: .unavailable), .ready)
            XCTAssertNotEqual(flow.summary(route: .checking), .ready)
        }
    }

    func testRelayAddressOutsideAuthorizedResourcesIsNotOffered() async throws {
        let script = ScriptedDesktopHTTP { request in
            request.url?.path == "/admin/cloud-relay"
                ? #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://other.example.com/mcp"}}"#
                : Self.overviewJSON
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopConnections()
        await model.loadReadyAddress(context: DesktopAPIContext(api: fixture.api, id: 1))
        XCTAssertEqual(script.requests.count, 2, "An unauthorized address must not trigger automatic retries")
        XCTAssertNil(model.mcpURL)
        XCTAssertNil(model.gatewayOrigin)
        XCTAssertNotNil(model.failure)
    }

    func testAndroidQRUsesOnlyTheUsableAuthorizedRelayEvenWhenManualEntryIsUnavailable() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        for usable in [true, false] {
            let script = ScriptedDesktopHTTP { request in
                let body = try Self.body(request)
                switch (request.httpMethod, request.url?.path) {
                case ("GET", "/admin/cloud-relay"):
                    return #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://library.example.com/mcp"}}"#
                case ("GET", "/admin/access"): return Self.overviewJSON
                case ("GET", "/admin/devices"): return #"{"items":[]}"#
                case ("POST", "/admin/devices/pair"):
                    XCTAssertEqual(body["kind"] as? String, "android")
                    return #"{"pairingCode":"invented-code","expiresAt":\#(expiry)}"#
                case ("POST", "/admin/devices/pair-addresses"):
                    return #"""
                    {"platform":"android","addresses":[
                      {"gatewayUrl":"https://other.example.com","host":"other.example.com","label":"Other","usable":true,"systemTrust":true,"kind":"relay"},
                      {"gatewayUrl":"https://library.example.com","host":"library.example.com","label":"Local","usable":true,"systemTrust":true},
                      {"gatewayUrl":"https://library.example.com","host":"library.example.com","label":"Relay","usable":\#(usable),"systemTrust":false,"kind":"relay"}
                    ]}
                    """#
                case ("POST", "/admin/devices/pair-qr"):
                    XCTAssertTrue(usable)
                    XCTAssertEqual(body["trustMode"] as? String, "auto")
                    XCTAssertEqual(body["gatewayUrl"] as? String, "https://library.example.com")
                    XCTAssertEqual(body["pairingCode"] as? String, "invented-code")
                    return #"{"qrPayload":"invented-pinned-qr"}"#
                case ("DELETE", "/admin/devices/pair"): return #"{"revoked":true}"#
                default: throw URLError(.unsupportedURL)
                }
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopPhonePairing()
            model.kind = "android"
            let context = DesktopAPIContext(api: fixture.api, id: 1)
            let creation = try XCTUnwrap(model.requestCode(context: context, connections: DesktopConnections()))
            await creation.value
            XCTAssertEqual(model.payload, usable ? "invented-pinned-qr" : nil)
            XCTAssertEqual(model.failure == nil, usable)
            XCTAssertEqual(script.requests.contains { $0.httpMethod == "DELETE" }, !usable)
            await model.cancel()
        }
    }

    func testUnrelatedPhoneDoesNotConsumeCodeAndExplicitCloseWithdrawsCanonicalGrant() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let roster = PhoneRosterSequence()
        let script = ScriptedDesktopHTTP { request in
            let body = try Self.body(request)
            switch (request.httpMethod, request.url?.path) {
            case ("GET", "/admin/devices"):
                return roster.next()
            case ("POST", "/admin/devices/pair"):
                XCTAssertEqual(body["kind"] as? String, "ios")
                XCTAssertNil(body["scopes"])
                return #"{"pairingCode":"invented-code","expiresAt":\#(expiry)}"#
            case ("POST", "/admin/devices/pair-addresses"):
                return #"{"platform":"ios","addresses":[{"gatewayUrl":"https://localhost:17601","host":"localhost","label":"Local","usable":true,"systemTrust":false},{"gatewayUrl":"https://library.example.com","host":"library.example.com","label":"Omnesis","usable":true,"systemTrust":false,"kind":"relay"}],"recommendedUrl":"https://localhost:17601"}"#
            case ("POST", "/admin/devices/pair-qr"):
                XCTAssertEqual(body["gatewayUrl"] as? String, "https://library.example.com")
                XCTAssertEqual(body["pairingCode"] as? String, "invented-code")
                return #"{"qrPayload":"invented-server-encoded-qr"}"#
            case ("DELETE", "/admin/devices/pair"):
                XCTAssertEqual(body["pairingCode"] as? String, "invented-code")
                return #"{"revoked":true}"#
            default: throw URLError(.unsupportedURL)
            }
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopPhonePairing()
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
        XCTAssertEqual(model.payload, "invented-server-encoded-qr")
        XCTAssertTrue(model.observedPhones.isEmpty)
        await model.refreshPhones(context: context)
        XCTAssertEqual(model.observedPhones.map(\.id), ["unrelated-phone"])
        XCTAssertEqual(model.payload, "invented-server-encoded-qr")
        XCTAssertEqual(model.pending?.pairingCode, "invented-code")
        XCTAssertFalse(script.requests.contains { $0.httpMethod == "DELETE" })
        await model.cancel()
        XCTAssertNil(model.payload)
        XCTAssertNil(model.pending)
        XCTAssertTrue(script.requests.contains { $0.httpMethod == "DELETE" && $0.url?.path == "/admin/devices/pair" })
    }

    func testAssistantApprovalCarriesOnlyExplicitSourceChoices() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" {
                return #"{"request":{"id":"request-1","approvalId":"approval-1","status":"pending","clientId":"client-1","clientName":"Invented assistant","redirectOrigin":"https://assistant.example.com","resource":"https://library.example.com/mcp","scope":"mcp:access","expiresAt":\#(expiry),"requiresAnswer":false}}"#
            }
            if request.url?.path == "/admin/access/authorizations/approval-1/decision" {
                let body = try Self.body(request)
                XCTAssertEqual(body["decision"] as? String, "approve")
                let selection = try XCTUnwrap(body["selection"] as? [String: Any])
                let rules = try XCTUnwrap(selection["rules"] as? [[String: Any]])
                XCTAssertEqual(rules.count, 1)
                XCTAssertEqual(rules.first?["capability"] as? String, "direct")
                let boundary = try XCTUnwrap(rules.first?["sources"] as? [String: Any])
                XCTAssertEqual(boundary["mode"] as? String, "allowlist")
                XCTAssertEqual(boundary["sourceIds"] as? [String], ["fixture-source"])
                let filter = try XCTUnwrap((rules.first?["scopePolicies"] as? [[String: Any]])?.first)
                XCTAssertEqual(filter["audience"] as? [String: String], ["accessLevel": "new", "capability": "direct"])
                XCTAssertEqual(filter["sourceId"] as? String, "fixture-source")
                return #"{"request":{"status":"approved"}}"#
            }
            throw URLError(.unsupportedURL)
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        var overview = AccessOverview(
            principals: [],
            sources: [AccessSourceInstance(id: "fixture-source", name: "Invented source")],
            policyFamilies: []
        )
        overview.sourceFilters = try JSONDecoder().decode(AccessOverview.SourceFilters.self, from: Data(#"{"enabled":true}"#.utf8))
        let model = DesktopAgentAuthorization()
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code"
        await model.requestLookup(
            context: context,
            overview: overview
        )?.value
        XCTAssertNotNil(model.request)
        XCTAssertNil(model.decision)
        model.allowAnswers = false
        model.allowDirect = true
        model[direct: true].allowed = ["fixture-source"]
        var policy = ScopePolicy.empty(sourceId: "fixture-source", levelId: "new", capability: "direct")
        policy.rules[0].match = [.membership(field: "folder", id: "plans")]
        model.setFilter(policy, sourceId: "fixture-source", direct: true, requestID: try XCTUnwrap(model.requestID))
        try await model.decide(approve: true, requestID: XCTUnwrap(model.requestID), context: context, overview: overview)
        XCTAssertEqual(model.decision, .approved)
        XCTAssertNil(model.failure)
    }

    func testWatchPermissionRequiresTheFeatureAndEverySourceBeforeSubmittingTheApprovalChoice() async throws {
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" { return Self.authorizationJSON() }
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/approval-1/decision")
            let selection = try XCTUnwrap(Self.body(request)["selection"] as? [String: Any])
            let rules = try XCTUnwrap(selection["rules"] as? [[String: Any]])
            XCTAssertEqual(rules.count, 1)
            XCTAssertEqual(rules.first?["capability"] as? String, "answer")
            XCTAssertEqual(rules.first?["watches"] as? String, "ask")
            XCTAssertEqual(rules.first?["agentAppApprovals"] as? NSDictionary, ["cards": true, "terminal": false, "show": "link"])
            return #"{"request":{"status":"approved"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        let overview = Self.authorizationOverview
        model.code = "invented-code"
        await model.requestLookup(context: context, overview: overview)?.value
        let id = try XCTUnwrap(model.requestID)
        model[direct: false].allowed = overview.availableSourceIds
        model.watches = .ask
        model.agentAppApprovals = .init(show: .link)
        await model.decide(approve: true, requestID: id, context: context, overview: overview, watchesAvailable: true)
        XCTAssertEqual(script.requests.count, 1, "New sources have not been shared")
        model[direct: false].includeFuture = true
        await model.decide(approve: true, requestID: id, context: context, overview: overview)
        XCTAssertEqual(script.requests.count, 1, "A stale watch choice cannot be sent when Watches is off")
        await model.decide(approve: true, requestID: id, context: context, overview: overview, watchesAvailable: true)
        XCTAssertEqual(model.decision, .approved)
        XCTAssertNil(model.agentAppApprovals)
        XCTAssertEqual(model.watches, .off)
    }

    func testApprovalSeparatesSourcesFutureAccessAndFiltersForAnswerAndDirect() async throws {
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" { return Self.authorizationJSON() }
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/approval-1/decision")
            let selection = try XCTUnwrap(Self.body(request)["selection"] as? [String: Any])
            let rules = try XCTUnwrap(selection["rules"] as? [[String: Any]])
            XCTAssertEqual(rules.count, 2)
            for (capability, mode, sourceId) in [("answer", "allowlist", "archive"), ("direct", "denylist", "library")] {
                let rule = try XCTUnwrap(rules.first { $0["capability"] as? String == capability })
                let boundary = try XCTUnwrap(rule["sources"] as? [String: Any])
                XCTAssertEqual(boundary["mode"] as? String, mode)
                // Answer allows just the archive. Direct excludes the archive and includes future accounts.
                XCTAssertEqual(boundary["sourceIds"] as? [String], ["archive"])
                let policies = try XCTUnwrap(rule["scopePolicies"] as? [[String: Any]])
                XCTAssertEqual(policies.count, 1)
                XCTAssertEqual(policies.first?["sourceId"] as? String, sourceId)
                XCTAssertEqual(policies.first?["audience"] as? [String: String], ["accessLevel": "new", "capability": capability])
            }
            return #"{"request":{"status":"approved"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        var overview = AccessOverview(
            principals: [], sources: [.init(id: "archive", name: "Archive"), .init(id: "library", name: "Library")], policyFamilies: []
        )
        overview.sourceFilters = try JSONDecoder().decode(AccessOverview.SourceFilters.self, from: Data(#"{"enabled":true}"#.utf8))
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code"
        await model.requestLookup(context: context, overview: overview)?.value
        let id = try XCTUnwrap(model.requestID)
        model.allowDirect = true
        model[direct: false].setAllowed("archive", true)
        var answer = ScopePolicy.empty(sourceId: "archive", levelId: "new", capability: "answer")
        answer.rules[0].match = [.membership(field: "labels", id: "reading")]
        model.setFilter(answer, sourceId: "archive", direct: false, requestID: id)
        model.separateSources = true
        XCTAssertEqual(model[direct: true].filters.policies, [answer])
        model[direct: true].blockAll()
        XCTAssertFalse(model.hasSelectedSources)
        await model.decide(approve: true, requestID: id, context: context, overview: overview)
        XCTAssertEqual(script.requests.count, 1)
        XCTAssertNil(model.decision)
        model[direct: true].setAllowed("library", true)
        model[direct: true].includeFuture = true
        var direct = ScopePolicy.empty(sourceId: "library", levelId: "new", capability: "direct")
        direct.rules[0].match = [.membership(field: "labels", id: "projects")]
        model.setFilter(direct, sourceId: "library", direct: true, requestID: id)
        model.separateSources = false
        XCTAssertEqual(model[direct: true].allowed, ["archive"])
        XCTAssertFalse(model[direct: true].includeFuture)
        model.separateSources = true
        XCTAssertEqual(model[direct: true].allowed, ["library"])
        XCTAssertTrue(model.hasSelectedSources)
        await model.decide(approve: true, requestID: id, context: context, overview: overview)
        XCTAssertEqual(model.decision, .approved)
        XCTAssertNil(model.failure)
    }

    func testDeniedAssistantRequestSendsDenyAndNeverShowsInstallInstructions() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" {
                return #"{"request":{"id":"request-1","approvalId":"approval-1","status":"pending","clientId":"client-1","clientName":"Invented assistant","redirectOrigin":"https://assistant.example.com","resource":"https://library.example.com/mcp","scope":"mcp:access","expiresAt":\#(expiry),"requiresAnswer":false}}"#
            }
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/approval-1/decision")
            XCTAssertEqual(try Self.body(request)["decision"] as? String, "deny")
            return #"{"request":{"status":"denied"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization()
        let overview = AccessOverview(principals: [], sources: [], policyFamilies: [])
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code"
        await model.requestLookup(
            context: context,
            overview: overview
        )?.value
        try await model.decide(approve: false, requestID: XCTUnwrap(model.requestID), context: context, overview: overview)
        XCTAssertEqual(model.decision, .denied)
        XCTAssertNil(model.request)
        XCTAssertNil(model.approved)
    }

    func testFailedReplacementLookupClearsPriorRequestAndEveryConsentChoice() async throws {
        let script = ScriptedDesktopHTTP { request in
            guard request.url?.path == "/admin/access/authorizations/lookup" else {
                XCTFail("A retired approval must never reach decision dispatch")
                throw URLError(.unsupportedURL)
            }
            if try Self.body(request)["code"] as? String == "invented-code-a" { return Self.authorizationJSON() }
            throw URLError(.cannotConnectToHost)
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code-a"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let oldID = try XCTUnwrap(model.requestID)
        consent(model)
        model[direct: false].includeFuture = true
        model.separateSources = true
        var policy = ScopePolicy.empty(sourceId: "fixture-source", levelId: "new", capability: "direct")
        policy.rules[0].match = [.membership(field: "folder", id: "reports")]
        model.setFilter(policy, sourceId: "fixture-source", direct: true, requestID: oldID)
        model.reviewedAnswers = false
        model.watches = .policy
        model.agentAppApprovals = .init(cards: false)
        model.policyFamilyId = "invented-policy"
        model.code = "invented-code-b"
        assertNoConsent(model)
        model.separateSources = true
        XCTAssertTrue(model[direct: true].allowed.isEmpty)
        XCTAssertFalse(model[direct: true].includeFuture)
        XCTAssertTrue(model[direct: true].filters.policies.isEmpty)
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        XCTAssertNotNil(model.failure)
        await model.decide(approve: true, requestID: oldID, context: context, overview: Self.authorizationOverview)
        XCTAssertNil(model.request)
        XCTAssertNil(model.decision)
        XCTAssertEqual(script.requests.count, 2)
    }

    func testSameCodeLookupClearsApprovalBeforeItsFailedResponse() async throws {
        let gate = AuthorizationResponseGate()
        let entered = expectation(description: "replacement lookup entered")
        let count = AuthorizationLookupCount()
        let script = ScriptedDesktopHTTP { request in
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/lookup")
            if count.next() > 1 {
                entered.fulfill()
                try gate.wait()
                throw URLError(.cannotConnectToHost)
            }
            return Self.authorizationJSON()
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code-a"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let oldID = try XCTUnwrap(model.requestID)
        consent(model)
        let loading = Task { await model.requestLookup(
            context: context,
            overview: Self.authorizationOverview
        )?.value }
        await fulfillment(of: [entered], timeout: 2)
        assertNoConsent(model)
        XCTAssertTrue(model.busy)
        await model.decide(approve: true, requestID: oldID, context: context, overview: Self.authorizationOverview)
        gate.release()
        await loading.value
        XCTAssertNotNil(model.failure)
        XCTAssertNil(model.requestID)
        XCTAssertEqual(script.requests.count, 2)
    }

    func testEditingCodeWhileLookupIsHeldRejectsLateSuccessOrFailureIncludingCodeABA() async throws {
        for (returnToA, fails) in [(false, false), (true, false), (false, true), (true, true)] {
            let gate = AuthorizationResponseGate()
            let entered = expectation(description: "lookup entered")
            let script = ScriptedDesktopHTTP { request in
                XCTAssertEqual(request.url?.path, "/admin/access/authorizations/lookup")
                XCTAssertEqual(try Self.body(request)["code"] as? String, "invented-code-a")
                entered.fulfill()
                try gate.wait()
                if fails { throw URLError(.cannotConnectToHost) }
                return Self.authorizationJSON()
            }
            let fixture = try makeAPI(script: script)
            let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
            model.code = "invented-code-a"
            let loading = Task {
                await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
            }
            await fulfillment(of: [entered], timeout: 2)
            model.code = "invented-code-b"
            if returnToA { model.code = "invented-code-a" }
            assertNoConsent(model)
            XCTAssertTrue(model.busy, "An edit must retain ownership until the real lookup returns")
            gate.release()
            await loading.value
            XCTAssertFalse(model.busy)
            XCTAssertNil(model.request)
            XCTAssertNil(model.failure, "A retired lookup cannot publish a success or error under edited text")
            XCTAssertEqual(script.requests.count, 1)
            fixture.cleanup()
        }
    }

    func testCachedAllowAndDenyCannotDecideReplacementEvenWhenServerIdentityRepeats() async throws {
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" { return Self.authorizationJSON() }
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/approval-1/decision")
            return #"{"request":{"status":"approved"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code-a"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let oldID = try XCTUnwrap(model.requestID)
        model.code = "invented-code-b"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let currentID = try XCTUnwrap(model.requestID)
        XCTAssertNotEqual(oldID, currentID)
        consent(model)
        for approve in [true, false] {
            await model.decide(approve: approve, requestID: oldID, context: context, overview: Self.authorizationOverview)
        }
        XCTAssertEqual(script.requests.count, 2)
        XCTAssertEqual(model.requestID, currentID)
        await model.decide(approve: true, requestID: currentID, context: context, overview: Self.authorizationOverview)
        XCTAssertEqual(script.requests.count, 3)
        XCTAssertEqual(model.decision, .approved)
    }

    func testQueuedAllowCannotFollowCodeEditBeforeDispatch() async throws {
        let script = ScriptedDesktopHTTP { request in
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/lookup")
            return Self.authorizationJSON()
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code-a"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let identity = try XCTUnwrap(model.requestID)
        consent(model)
        let deciding = Task {
            await model.decide(approve: true, requestID: identity, context: context, overview: Self.authorizationOverview)
        }
        model.code = "invented-code-b"
        await deciding.value
        XCTAssertEqual(script.requests.count, 1)
        XCTAssertNil(model.decision)
    }

    func testCodeEditAfterActualDecisionDispatchDoesNotRevokeOrPublishItsCompletion() async throws {
        let gate = AuthorizationResponseGate()
        let dispatched = expectation(description: "decision actually dispatched")
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" { return Self.authorizationJSON() }
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/approval-1/decision")
            XCTAssertEqual(try Self.body(request)["decision"] as? String, "approve")
            dispatched.fulfill()
            try gate.wait()
            return #"{"request":{"status":"approved"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code-a"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let identity = try XCTUnwrap(model.requestID)
        consent(model)
        let deciding = Task {
            await model.decide(approve: true, requestID: identity, context: context, overview: Self.authorizationOverview)
        }
        await fulfillment(of: [dispatched], timeout: 2)
        model.code = "invented-code-b"
        assertNoConsent(model)
        XCTAssertTrue(model.busy)
        gate.release()
        await deciding.value
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.decision, "A's committed decision cannot claim that displayed B was approved")
        XCTAssertNil(model.failure)
        XCTAssertEqual(script.requests.map(\.httpMethod), ["POST", "POST"], "Editing must not send revocation or another decision")
    }

    func testApprovalCannotBorrowAnotherContextForTheSameApi() async throws {
        let script = ScriptedDesktopHTTP { request in
            XCTAssertEqual(request.url?.path, "/admin/access/authorizations/lookup")
            return Self.authorizationJSON()
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let first = DesktopAPIContext(api: fixture.api, id: 1)
        let second = DesktopAPIContext(api: fixture.api, id: 2)
        let model = DesktopAgentAuthorization()
        model.code = "invented-code-a"
        await model.requestLookup(context: first, overview: Self.authorizationOverview)?.value
        let identity = try XCTUnwrap(model.requestID)
        consent(model)
        await model.decide(approve: true, requestID: identity, context: second, overview: Self.authorizationOverview)
        first.invalidate()
        await model.decide(approve: true, requestID: identity, context: first, overview: Self.authorizationOverview)
        await first.drain()
        XCTAssertEqual(script.requests.count, 1)
        XCTAssertNil(model.decision)
    }

    func testQueuedFindCannotLookupEditedCodeIncludingCodeABAAndCurrentFindStillWorks() async throws {
        for returnToA in [false, true] {
            let script = ScriptedDesktopHTTP { request in
                XCTAssertEqual(request.url?.path, "/admin/access/authorizations/lookup")
                XCTAssertEqual(try Self.body(request)["code"] as? String, returnToA ? "invented-code-a" : "invented-code-b")
                return Self.authorizationJSON()
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
            model.code = "invented-code-a"
            let queued = model.requestLookup(context: context, overview: Self.authorizationOverview)
            model.code = "invented-code-b"
            if returnToA { model.code = "invented-code-a" }
            await queued?.value
            XCTAssertTrue(script.requests.isEmpty, "A queued Find must not look up whichever code was entered later")
            XCTAssertNil(model.requestID)
            XCTAssertFalse(model.busy)
            await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
            XCTAssertEqual(script.requests.count, 1, "An explicit Find for the current code must still dispatch")
            XCTAssertNotNil(model.requestID)
        }
    }

    // MARK: Pairing: which phone joined, and every issued code withdrawn

    private func phonePairingScript(roster: PhoneRoster, expiry: Int64) -> ScriptedDesktopHTTP {
        ScriptedDesktopHTTP { request in
            switch (request.httpMethod, request.url?.path) {
            case ("GET", "/admin/devices"): return try roster.read()
            case ("POST", "/admin/devices/pair"): return #"{"pairingCode":"invented-code","expiresAt":\#(expiry)}"#
            case ("POST", "/admin/devices/pair-addresses"):
                return #"{"platform":"ios","addresses":[{"gatewayUrl":"https://library.example.com","host":"library.example.com","label":"Omnesis","usable":true,"systemTrust":false,"kind":"relay"}],"recommendedUrl":"https://library.example.com"}"#
            case ("POST", "/admin/devices/pair-qr"): return #"{"qrPayload":"invented-server-encoded-qr"}"#
            case ("DELETE", "/admin/devices/pair"): return #"{"revoked":true}"#
            default: throw URLError(.unsupportedURL)
            }
        }
    }

    func testOnlyAPhoneAbsentWhenTheCodeWasIssuedCountsAsJoined() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let roster = PhoneRoster(#"[{"id":"existing-phone","name":"Existing phone","kind":"ios","online":false,"pairedAt":1}]"#)
        let fixture = try makeAPI(script: phonePairingScript(roster: roster, expiry: expiry))
        defer { fixture.cleanup() }
        let model = DesktopPhonePairing()
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
        XCTAssertNotNil(model.pending)
        roster.set(#"[{"id":"existing-phone","name":"Existing phone","kind":"ios","online":true,"pairedAt":1},"# +
            #"{"id":"other-kind","name":"Other tablet","kind":"android","online":true,"pairedAt":5}]"#)
        await model.refreshPhones(context: context)
        XCTAssertNil(model.joined, "A phone coming online, or a phone of another kind, did not use this code")
        roster.set(#"[{"id":"existing-phone","name":"Existing phone","kind":"ios","online":true,"pairedAt":1},"# +
            #"{"id":"new-phone","name":"Maya’s iPhone","kind":"ios","online":true,"pairedAt":9}]"#)
        await model.refreshPhones(context: context)
        XCTAssertEqual(model.joined?.id, "new-phone")
        await model.cancel()
    }

    func testAFailedFirstRosterReadNeverMakesEveryPhoneNew() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let roster = PhoneRoster(nil)
        let fixture = try makeAPI(script: phonePairingScript(roster: roster, expiry: expiry))
        defer { fixture.cleanup() }
        let model = DesktopPhonePairing()
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
        XCTAssertNotNil(model.pending)
        roster.set(#"[{"id":"existing-phone","name":"Existing phone","kind":"ios","online":true,"pairedAt":1}]"#)
        await model.refreshPhones(context: context)
        await model.refreshPhones(context: context)
        XCTAssertNil(model.joined)
        roster.set(nil)
        await model.refreshPhones(context: context)
        XCTAssertEqual(model.observedPhones.map(\.id), ["existing-phone"], "A failed read keeps the last roster")
        roster.set(#"[{"id":"existing-phone","name":"Existing phone","kind":"ios","online":true,"pairedAt":1},"# +
            #"{"id":"new-phone","name":"Maya’s iPhone","kind":"ios","online":false,"pairedAt":9}]"#)
        await model.refreshPhones(context: context)
        XCTAssertEqual(model.joined?.id, "new-phone")
        await model.cancel()
    }

    func testARepairedPhoneJoinsOnlyOnceItIsPairedAgain() async throws {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let roster = PhoneRoster(#"[{"id":"repair-phone","name":"Old iPhone","kind":"ios","online":true,"pairedAt":1,"revokedAt":3}]"#)
        let fixture = try makeAPI(script: phonePairingScript(roster: roster, expiry: expiry))
        defer { fixture.cleanup() }
        let model = DesktopPhonePairing()
        model.repairDeviceId = "repair-phone"
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
        roster.set(#"[{"id":"repair-phone","name":"Old iPhone","kind":"ios","online":true,"pairedAt":1,"revokedAt":3},"# +
            #"{"id":"new-phone","name":"Maya’s iPhone","kind":"ios","online":true,"pairedAt":9}]"#)
        await model.refreshPhones(context: context)
        XCTAssertNil(model.joined, "Only the repaired phone completes a repair")
        roster.set(#"[{"id":"repair-phone","name":"Old iPhone","kind":"ios","online":true,"pairedAt":12}]"#)
        await model.refreshPhones(context: context)
        XCTAssertEqual(model.joined?.id, "repair-phone")
        await model.cancel()
    }

    private func codePairingScript(gate: AuthorizationResponseGate? = nil, entered: XCTestExpectation? = nil) -> ScriptedDesktopHTTP {
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        return ScriptedDesktopHTTP { request in
            switch (request.httpMethod, request.url?.path) {
            case ("POST", "/admin/devices/pair"):
                entered?.fulfill()
                try gate?.wait()
                return #"{"pairingCode":"invented-computer-code","expiresAt":\#(expiry)}"#
            case ("DELETE", "/admin/devices/pair"):
                XCTAssertEqual(try Self.body(request)["pairingCode"] as? String, "invented-computer-code")
                return #"{"revoked":true}"#
            default: throw URLError(.unsupportedURL)
            }
        }
    }

    func testLeavingTheCodePageWithdrawsItsCode() async throws {
        let script = codePairingScript()
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopCodePairing()
        await model.create(kind: "collector", repairDeviceId: nil, context: DesktopAPIContext(api: fixture.api, id: 1))
        XCTAssertEqual(model.code?.pairingCode, "invented-computer-code")
        await model.close()
        XCTAssertNil(model.code)
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "DELETE" }.count, 1)
    }

    func testACodeIssuedAfterThePageClosedIsWithdrawnAndASecondCreateWaits() async throws {
        let gate = AuthorizationResponseGate()
        let entered = expectation(description: "code request entered")
        let script = codePairingScript(gate: gate, entered: entered)
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopCodePairing()
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        let creating = Task { await model.create(kind: "collector", repairDeviceId: nil, context: context) }
        await fulfillment(of: [entered], timeout: 2)
        XCTAssertTrue(model.working)
        await model.create(kind: "collector", repairDeviceId: nil, context: context)
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "POST" }.count, 1, "A create already running is not repeated")
        await model.close()
        gate.release()
        await creating.value
        XCTAssertNil(model.code)
        XCTAssertFalse(model.working)
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "DELETE" }.count, 1, "The late code is withdrawn")
        await model.create(kind: "collector", repairDeviceId: nil, context: context)
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "POST" }.count, 1, "A closed page issues no new code")
    }

    func testAnotherConnectionDropsTheShownCodeAndWithdrawsIt() async throws {
        let script = codePairingScript()
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopCodePairing()
        let first = DesktopAPIContext(api: fixture.api, id: 1)
        await model.create(kind: "collector", repairDeviceId: nil, context: first)
        await model.follow(first)
        XCTAssertNotNil(model.code, "The same connection keeps its code")
        await model.follow(DesktopAPIContext(api: fixture.api, id: 2))
        XCTAssertNil(model.code)
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "DELETE" }.count, 1)
    }

    private static let authorizationOverview = AccessOverview(
        principals: [], sources: [AccessSourceInstance(id: "fixture-source", name: "Invented source")], policyFamilies: []
    )

    private nonisolated static func authorizationJSON(
        resource: String = "https://library.example.com/mcp", status: String = "pending", expiresIn: TimeInterval = 600
    ) -> String {
        let expiry = Int64(Date().addingTimeInterval(expiresIn).timeIntervalSince1970 * 1000)
        return #"{"request":{"id":"request-1","approvalId":"approval-1","status":"\#(status)","clientId":"client-1","clientName":"Invented assistant","redirectOrigin":"https://assistant.example.com","resource":"\#(resource)","scope":"mcp:access","expiresAt":\#(expiry),"requiresAnswer":false}}"#
    }

    private func consent(_ model: DesktopAgentAuthorization) {
        model.allowAnswers = false
        model.allowDirect = true
        model[direct: true].allowed = ["fixture-source"]
    }

    private func assertNoConsent(_ model: DesktopAgentAuthorization, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNil(model.request, file: file, line: line)
        XCTAssertNil(model.requestID, file: file, line: line)
        XCTAssertFalse(model.separateSources, file: file, line: line)
        XCTAssertTrue(model[direct: false].allowed.isEmpty, file: file, line: line)
        XCTAssertFalse(model[direct: false].includeFuture, file: file, line: line)
        XCTAssertTrue(model[direct: false].filters.policies.isEmpty, file: file, line: line)
        XCTAssertFalse(model.allowDirect, file: file, line: line)
        XCTAssertTrue(model.allowAnswers, file: file, line: line)
        XCTAssertTrue(model.reviewedAnswers, file: file, line: line)
        XCTAssertNil(model.agentAppApprovals, file: file, line: line)
        XCTAssertEqual(model.watches, .off, file: file, line: line)
        XCTAssertEqual(model.policyFamilyId, "", file: file, line: line)
        XCTAssertNil(model.decision, file: file, line: line)
    }

    private nonisolated static let overviewJSON = #"{"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://localhost:17601/mcp","resources":[{"resource":"https://library.example.com/mcp","publiclyTrusted":true}]}}"#

    nonisolated static func body(_ request: URLRequest) throws -> [String: Any] {
        let data: Data
        if let body = request.httpBody { data = body }
        else if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var bytes = Data()
            var chunk = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&chunk, maxLength: chunk.count)
                if count <= 0 { break }
                bytes.append(contentsOf: chunk.prefix(count))
            }
            data = bytes
        } else { return [:] }
        return try (JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    private func makeAPI(script: ScriptedDesktopHTTP) throws -> APIFixture {
        let host = "fixture-\(UUID().uuidString.lowercased()).example.com"
        DesktopFixtureURLProtocol.registry.add(host: host, script: script)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DesktopFixtureURLProtocol.self]
        let session = URLSession(configuration: config)
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"https://\#(host)","token":"invented-token"}"#.utf8)
        )
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        return APIFixture(api: api, cleanup: { session.invalidateAndCancel()
            DesktopFixtureURLProtocol.registry.remove(host: host)
        })
    }

    private struct APIFixture { let api: DesktopAPI
        let cleanup: () -> Void
    }
}

// MARK: ChatGPT account and answer-model selection over the shared Apple transport

extension DesktopConnectionsTests {
    nonisolated static let chatGPTStatus = """
    {"type":"codex","status":"ok","loggedIn":true,"configured":true,
     "runtime":{"source":"bundled","command":"codex","supported":true},
     "models":["fictional-reader","fictional-chat"],"modelRoles":{"fictional-reader":["ocr"],"fictional-chat":["agent"]},
     "modelDetails":[{"id":"retired","recommended":true},{"id":"fictional-chat","name":"Fictional Chat"}]}
    """

    nonisolated static func answerOverview(_ kind: String) -> String {
        let provider = kind == "codex" ? "Codex" : "Local"
        let model = kind == "codex" ? "fictional-chat" : "fictional-local"
        return """
        {"capabilities":[],"installed":[],"catalog":[],
         "assignmentDisplays":{"agent":{"providerId":"\(kind)","providerLabel":"\(provider)","modelName":"\(model)","available":true,"configured":true}},
         "inference":{"backends":{},"codex":\(chatGPTStatus),"allowRemoteInference":\(kind == "codex"),
                      "assignments":{"agent":{"kind":"\(kind)","model":"\(model)","available":true}}}}
        """
    }

    func testChatGPTSignInLeavesAnotherAnswerModelAloneUntilAnExplicitSwitch() async throws {
        let reads = AuthorizationLookupCount()
        let script = ScriptedDesktopHTTP { request in
            switch (request.httpMethod, request.url?.path) {
            case ("POST", "/admin/inference/codex/refresh"): return Self.chatGPTStatus
            case ("GET", "/admin/models"): return Self.answerOverview(reads.next() == 1 ? "local" : "codex")
            case ("GET", "/admin/model-credentials"): return #"{"items":[]}"#
            case ("PATCH", "/admin/config"):
                let inference = try XCTUnwrap(Self.body(request)["inference"] as? [String: Any])
                XCTAssertEqual(inference["allowRemoteInference"] as? Bool, true)
                XCTAssertEqual(inference["assignments"] as? [String: String], ["agent": "codex/fictional-chat"])
                return #"{"ok":true}"#
            default: throw URLError(.unsupportedURL)
            }
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let current = try JSONDecoder().decode(ModelsOverview.self, from: Data(Self.answerOverview("local").utf8))
        let model = DesktopAISettingsModel(context: DesktopAPIContext(api: fixture.api, id: 1), overview: current)
        try await model.finishChatGPTSignIn()
        XCTAssertNil(model.chatGPTAnswerModel)
        XCTAssertEqual(model.overview?.inference.assignments["agent"]?.model, "fictional-local")
        XCTAssertEqual(model.chatGPTRecommendation, "fictional-chat")
        do {
            try await model.useChatGPT(confirmedReplacement: "retired")
            XCTFail("A recommendation that changed while confirmation was open must be reviewed again")
        } catch DesktopAISettingsModel.ConnectFailure.noModels {}
        XCTAssertFalse(script.requests.contains { $0.httpMethod == "PATCH" })
        try await model.useChatGPT(confirmedReplacement: "fictional-chat")
        XCTAssertEqual(model.chatGPTAnswerModel, "fictional-chat")
        XCTAssertEqual(script.requests.filter { $0.httpMethod == "PATCH" }.count, 1)
        XCTAssertFalse(script.requests.contains { $0.url?.path == "/admin/inference/codex/agent" })
    }

    func testRetiredLibraryRejectsALateChatGPTConfirmationWithoutSendingIt() async throws {
        let script = ScriptedDesktopHTTP { _ in throw URLError(.unsupportedURL) }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        let current = try JSONDecoder().decode(ModelsOverview.self, from: Data(Self.answerOverview("local").utf8))
        let model = DesktopAISettingsModel(context: context, overview: current)
        let target = try XCTUnwrap(model.chatGPTRecommendation)
        context.invalidate()
        do {
            try await model.useChatGPT(confirmedReplacement: target)
            XCTFail("A dismissed library cannot change an answer model")
        } catch is CancellationError {}
        XCTAssertTrue(script.requests.isEmpty)
    }

    func testFirstChatGPTSignInUsesConditionalAssignmentAndNeverReplacesAConcurrentChoice() async throws {
        for winner in ["codex", "local"] {
            let script = ScriptedDesktopHTTP { request in
                switch (request.httpMethod, request.url?.path) {
                case ("POST", "/admin/inference/codex/refresh"): return Self.chatGPTStatus
                case ("POST", "/admin/inference/codex/agent"):
                    XCTAssertEqual(try Self.body(request)["model"] as? String, "fictional-chat")
                    if winner == "local" { throw ScriptedDesktopHTTP.Conflict() }
                    return #"{"ok":true}"#
                case ("GET", "/admin/models"): return Self.answerOverview(winner)
                case ("GET", "/admin/model-credentials"): return #"{"items":[]}"#
                default: throw URLError(.unsupportedURL)
                }
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopAISettingsModel(context: DesktopAPIContext(api: fixture.api, id: 1))
            try await model.finishChatGPTSignIn()
            XCTAssertEqual(model.overview?.inference.assignments["agent"]?.kind, winner)
            XCTAssertEqual(model.chatGPTAnswerModel, winner == "codex" ? "fictional-chat" : nil)
            XCTAssertEqual(script.requests.filter { $0.url?.path == "/admin/inference/codex/agent" }.count, 1)
            XCTAssertFalse(script.requests.contains { $0.httpMethod == "PATCH" })
        }
    }
}

// MARK: An assistant that signs in at another address of the same library

extension DesktopConnectionsTests {
    private nonisolated static let localAddress = "http://127.0.0.1:7601/mcp"

    func testNotesAreAllowedWhileConnectingWithoutAnySource() async throws {
        let script = ScriptedDesktopHTTP { request in
            if request.url?.path == "/admin/access/authorizations/lookup" { return Self.authorizationJSON() }
            let selection = try XCTUnwrap(Self.body(request)["selection"] as? [String: Any])
            let rules = try XCTUnwrap(selection["rules"] as? [[String: Any]])
            XCTAssertEqual(rules.map { $0["capability"] as? String }, ["notes"])
            return #"{"request":{"status":"approved"}}"#
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
        model.code = "invented-code"
        await model.requestLookup(context: context, overview: Self.authorizationOverview)?.value
        let id = try XCTUnwrap(model.requestID)
        model.allowAnswers = false
        XCTAssertFalse(model.canAllow(in: Self.authorizationOverview))
        model.allowNotes = true
        XCTAssertTrue(model.canAllow(in: Self.authorizationOverview))
        await model.decide(approve: true, requestID: id, context: context, overview: Self.authorizationOverview)
        XCTAssertEqual(model.decision, .approved)
        XCTAssertFalse(model.allowNotes)
    }

    func testARequestMadeAtAnotherAddressOfTheLibraryCanBeAllowedAndDenied() async throws {
        for (approve, byCode) in [(true, true), (true, false), (false, true), (false, false)] {
            let script = ScriptedDesktopHTTP { request in
                switch request.url?.path {
                case "/admin/access/authorizations/lookup", "/admin/access/authorizations/request-1":
                    return Self.authorizationJSON(resource: Self.localAddress)
                case "/admin/access/authorizations/approval-1/decision":
                    XCTAssertEqual(try Self.body(request)["decision"] as? String, approve ? "approve" : "deny")
                    return #"{"request":{"status":"\#(approve ? "approved" : "denied")"}}"#
                default: throw URLError(.unsupportedURL)
                }
            }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopAgentAuthorization(), context = DesktopAPIContext(api: fixture.api, id: 1)
            let overview = Self.authorizationOverview
            if byCode {
                model.code = "invented-code"
                await model.requestLookup(context: context, overview: overview)?.value
            } else {
                await model.requestLookup(id: "request-1", context: context, overview: overview)?.value
            }
            XCTAssertNil(model.failure)
            let id = try XCTUnwrap(model.requestID)
            if approve { consent(model) }
            await model.decide(approve: approve, requestID: id, context: context, overview: overview)
            XCTAssertNil(model.failure)
            XCTAssertEqual(model.decision, approve ? .approved : .denied)
        }
    }

    func testARequestThatRanOutOrWasAnsweredIsNotOpened() async throws {
        for (status, expiresIn) in [("pending", -1.0), ("approved", 600)] {
            let script = ScriptedDesktopHTTP { _ in Self.authorizationJSON(status: status, expiresIn: expiresIn) }
            let fixture = try makeAPI(script: script)
            defer { fixture.cleanup() }
            let model = DesktopAgentAuthorization()
            model.code = "invented-code"
            await model.requestLookup(context: DesktopAPIContext(api: fixture.api, id: 1), overview: Self.authorizationOverview)?.value
            XCTAssertNil(model.request)
            XCTAssertEqual(model.failure, "This request has expired. Start connecting again in your assistant.")
        }
    }

    func testAWaitingRequestOpensInALibraryWithoutAnAddressOfItsOwn() async throws {
        let script = ScriptedDesktopHTTP { request in
            switch request.url?.path {
            case "/admin/access": return #"{"principals":[],"sources":[],"policyFamilies":[]}"#
            case "/admin/access/authorizations/request-1": return Self.authorizationJSON(resource: Self.localAddress)
            default: throw URLError(.unsupportedURL)
            }
        }
        let fixture = try makeAPI(script: script)
        defer { fixture.cleanup() }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let waiting = AccessPendingRequest(id: "request-1", clientName: "Invented assistant", createdAt: now, expiresAt: now + 600_000)
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            DesktopConnectAssistantView(kind: .other, context: DesktopAPIContext(api: fixture.api, id: 1), waiting: waiting)
                .environment(DesktopStore.preview()),
            name: "assistant-request-without-library-address",
            size: CGSize(width: 720, height: 620)
        ) { host in
            let deadline = Date().addingTimeInterval(10)
            while try !DesktopAccessibilityDriver.contains("wants to use your library", in: host), Date() < deadline {
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Invented assistant wants to use your library", in: host))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Try Again", in: host))
        }
        XCTAssertFalse(script.requests.contains { $0.url?.path == "/admin/cloud-relay" })
    }
}

private final class ScriptedDesktopHTTP: @unchecked Sendable {
    struct Conflict: Error {}
    private let lock = NSLock()
    private var seen: [URLRequest] = []
    let reply: (URLRequest) throws -> String
    init(reply: @escaping (URLRequest) throws -> String) {
        self.reply = reply
    }

    var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return seen
    }

    func respond(_ request: URLRequest) throws -> String {
        lock.lock()
        seen.append(request)
        lock.unlock()
        return try reply(request)
    }
}

private final class DesktopFixtureRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var scripts: [String: ScriptedDesktopHTTP] = [:]
    func add(host: String, script: ScriptedDesktopHTTP) {
        lock.lock()
        defer { lock.unlock() }
        scripts[host] = script
    }

    func remove(host: String) {
        lock.lock()
        defer { lock.unlock() }
        scripts.removeValue(forKey: host)
    }

    func script(host: String) -> ScriptedDesktopHTTP? {
        lock.lock()
        defer { lock.unlock() }
        return scripts[host]
    }
}

private final class DesktopFixtureURLProtocol: URLProtocol {
    static let registry = DesktopFixtureRegistry()
    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        do {
            let host = try XCTUnwrap(request.url?.host)
            let script = try XCTUnwrap(Self.registry.script(host: host))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer invented-token")
            let body: String
            let status: Int
            do {
                body = try script.respond(request)
                status = 200
            } catch is ScriptedDesktopHTTP.Conflict {
                body = #"{"error":"Already assigned"}"#
                status = 409
            }
            let response = try XCTUnwrap(HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            ))
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }

    override func stopLoading() {}
}

private final class PhoneRosterSequence: @unchecked Sendable {
    private let lock = NSLock()
    private var reads = 0
    func next() -> String {
        lock.lock()
        defer { lock.unlock() }
        reads += 1
        return reads == 1 ? #"{"items":[]}"#
            : #"{"items":[{"id":"unrelated-phone","name":"Another phone","kind":"ios","online":true}]}"#
    }
}

/// A device list the test changes between reads; nil makes the read fail.
private final class PhoneRoster: @unchecked Sendable {
    private let lock = NSLock()
    private var items: String?
    init(_ items: String?) {
        self.items = items
    }

    func set(_ items: String?) {
        lock.withLock { self.items = items }
    }

    func read() throws -> String {
        guard let items = lock.withLock({ self.items }) else { throw URLError(.cannotConnectToHost) }
        return #"{"items":\#(items)}"#
    }
}

/// The fixture owns a bounded response hold and releases it before its caller joins.
private final class AuthorizationResponseGate: @unchecked Sendable {
    private let condition = NSCondition()
    private var released = false
    func wait() throws {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(5)
        while !released {
            guard condition.wait(until: deadline) else { throw URLError(.timedOut) }
        }
    }

    func release() {
        condition.lock()
        released = true
        condition.broadcast()
        condition.unlock()
    }
}

private final class AuthorizationLookupCount: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.withLock {
            value += 1
            return value
        }
    }
}
