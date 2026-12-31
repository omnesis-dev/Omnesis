// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The requests of managing a source's devices and the page-capture policy.
@MainActor
final class SourceAdminClientTests: XCTestCase {
    private let session = AdminStubSession()
    private var client: AdminClient {
        AdminClient(baseURL: AdminStubSession.base, token: "omn_example", session: session)
    }

    private var asked: String {
        let request = session.requests.last
        let query = request?.url?.query.map { "?\($0)" } ?? ""
        return "\(request?.httpMethod ?? "") \(request?.url?.path ?? "")\(query)"
    }

    private func sources(_ extra: String) -> String {
        """
        {"items":[{"id":"notes:local","type":"notes","accountId":"local","deviceId":"studio","config":{},"enabled":true,
        "createdAt":0,"updatedAt":0,"members":["studio","travel"]\(extra)}],"pageInfo":{"hasMore":false,"limit":1}}
        """
    }

    func testOneDeviceIsResyncedOnlyWhereTheGatewayStillOffersIt() async throws {
        for extra in ["", #","multiDeviceMode":"handoff","resyncModes":["in-place"]"#, #","multiDeviceMode":"partitioned""#] {
            session.respond(sources(extra))
            do {
                _ = try await client.resyncSourceMember(sourceId: "notes:local", deviceId: "travel", mode: .inPlace)
                XCTFail("A gateway that ignores the mode would delete: \(extra)")
            } catch {
                XCTAssertEqual(error as? SourceResyncError, .notOffered)
            }
            XCTAssertEqual(asked, "GET /admin/sources")
        }
        session.respond(sources(#","multiDeviceMode":"partitioned","resyncModes":["in-place","from-scratch"]"#))
        // The stub answers the resync with the source list, which names no outcome.
        let outcome = try await client.resyncSourceMember(sourceId: "notes:local", deviceId: "travel", mode: .fromScratch)
        XCTAssertNil(outcome.deviceIds)
        XCTAssertEqual(asked, "POST /admin/sources/notes:local/resync")
        XCTAssertEqual(session.lastBody as? [String: String], ["mode": "from-scratch", "deviceId": "travel"])
    }

    func testSyncReadsWhatEachDeviceDid() async throws {
        session.respond(#"{"results":[{"deviceId":"studio","ok":true,"triggered":1}]}"#)
        let outcome = try await client.syncSource(sourceId: "notes:local")
        XCTAssertEqual(outcome.results, [.init(deviceId: "studio", ok: true, triggered: 1)])
        session.respond("not json")
        let unread = try await client.syncSource(sourceId: "notes:local")
        XCTAssertEqual(unread, SourceSyncOutcome())
    }

    func testPolicyRoutes() async throws {
        session.respond(#"{"pause":{"until":null},"excludedDomains":["bank.example.com"]}"#)
        let policy = try await client.pauseWebCapture(until: nil)
        XCTAssertEqual(asked, "PUT /web-capture-policy/pause")
        XCTAssertTrue((session.lastBody as? [String: Any])?["until"] is NSNull)
        XCTAssertEqual(policy.pause, .init(until: nil))
        XCTAssertNil(policy.screenshots)

        // The gateway names `available` only when it has nowhere to keep screenshots.
        session.respond(#"{"pause":null,"excludedDomains":[],"screenshots":{"enabled":true}}"#)
        let usual = try await client.webCapturePolicy()
        XCTAssertEqual(usual.screenshots, .init(enabled: true, available: true))
        session.respond(#"{"excludedDomains":[],"screenshots":{"enabled":false,"available":false}}"#)
        let unavailable = try await client.webCapturePolicy()
        XCTAssertEqual(unavailable.screenshots?.available, false)

        _ = try await client.pauseWebCapture(until: Date(timeIntervalSince1970: 2))
        XCTAssertEqual((session.lastBody as? [String: Any])?["until"] as? Int, 2000)
        _ = try await client.includeWebDomain("bank.example.com")
        XCTAssertEqual(asked, "DELETE /web-capture-policy/excluded-domains/bank.example.com")

        session.respond(#"{"policy":{"excludedDomains":["a.example"]},"purged":4}"#)
        let excluded = try await client.excludeWebDomain("a.example", purge: true)
        XCTAssertEqual(excluded.purged, 4)
        XCTAssertEqual(asked, "POST /web-capture-policy/excluded-domains")
    }

    func testEditorKeepsTheGatewaysPolicyWhenAChangeIsRefused() async {
        let editor = WebCaptureEditor(policy: WebCapturePolicy(screenshots: .init(enabled: false, available: true)))
        session.respond(status: 409, #"{"error":"Pair a browser before changing its capture settings","code":"X"}"#)
        await editor.setScreenshots(true, client: client)
        XCTAssertEqual(editor.error, "Pair a browser before changing its capture settings")
        XCTAssertEqual(editor.policy?.screenshots?.enabled, false)
        session.respond(#"{"policy":{"excludedDomains":["a.example"]},"purged":4}"#)
        await editor.exclude("a.example", purge: true, client: client)
        XCTAssertNil(editor.error)
        XCTAssertEqual(editor.note, "a.example is excluded in every paired browser. Captured pages deleted: 4.")
        XCTAssertEqual(editor.policy?.excludedDomains, ["a.example"])
    }

    func testAnAnswerAboutAQuietDeviceGoesToThatDevice() async throws {
        session.respond(#"{"ok":true}"#)
        try await client.decideWaiting(sourceId: "notes:local", deviceId: "travel", decision: .stopWaiting)
        XCTAssertEqual(asked, "POST /admin/sources/notes:local/devices/travel/waiting")
        XCTAssertEqual(session.lastBody as? [String: String], ["decision": "stop-waiting"])
        try await client.decideWaiting(sourceId: "notes:local", deviceId: "travel", decision: .keepWaiting)
        XCTAssertEqual(session.lastBody as? [String: String], ["decision": "keep-waiting"])
    }

    func testWatermarkBeforeAnySyncIsNone() async throws {
        session.respond(#"{"items":[]}"#)
        let mark = try await client.sourceWatermark(sourceId: "notes:local")
        XCTAssertNil(mark)
        XCTAssertEqual(asked, "GET /admin/watermarks?sourceId=notes%3Alocal")
    }
}
