// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

@MainActor
final class HostUpdateModelTests: XCTestCase {
    private var date = Date(timeIntervalSince1970: 1_780_000_000)
    private let session = GatewaySettingsSession()

    private func model() -> HostUpdateModel {
        HostUpdateModel(now: { [unowned self] in date })
    }

    private func update(_ state: String? = nil, plan: Bool = true) -> GatewaySettingsSession.Reply {
        let offered = #"{"id":"p1","currentVersion":"1.0.0","targetVersion":"1.1.0","supported":true}"#
        let operation = state.map { #"{"id":"o1","targetVersion":"1.1.0","state":"\#($0)","detail":"disk full"}"# } ?? "null"
        return .json(#"{"plan":\#(plan ? offered : "null"),"operation":\#(operation)}"#)
    }

    private func running(_ version: String) -> GatewaySettingsSession.Reply {
        .json(#"{"ok":true,"version":"\#(version)"}"#)
    }

    private func started() async throws -> HostUpdateModel {
        session.replies["GET /admin/fleet/host-update"] = [update()]
        session.replies["GET /health"] = [running("1.0.0")]
        let client = try session.client
        let model = model()
        await model.load(client)
        await model.review(client)
        let plan = try XCTUnwrap(model.confirming)
        session.replies["POST /admin/fleet/host-update"] = [.json(#"{"operation":{"targetVersion":"1.1.0","state":"queued"}}"#)]
        await model.start(plan, client)
        return model
    }

    func testARestartInTheMiddleIsNoFailureAndDoneNeedsTheNewVersion() async throws {
        let model = try await started()
        let client = try session.client
        XCTAssertEqual(model.phase, .updating(target: "1.1.0", reconnecting: false))
        session.replies["GET /admin/fleet/host-update"] = [.dropped, update("succeeded", plan: false)]
        await model.poll(client)
        XCTAssertEqual(model.phase, .updating(target: "1.1.0", reconnecting: true))
        // The updater is done, but the old gateway still answers.
        await model.poll(client)
        XCTAssertEqual(model.phase, .updating(target: "1.1.0", reconnecting: false))
        session.replies["GET /health"] = [running("1.1.0")]
        await model.poll(client)
        XCTAssertEqual(model.phase, .updated(version: "1.1.0"))
        XCTAssertFalse(model.following)
    }

    func testAGatewayThatKeepsItsOldVersionIsNeverCalledUpdated() async throws {
        let model = try await started()
        let client = try session.client
        session.replies["GET /admin/fleet/host-update"] = [update("succeeded", plan: false)]
        await model.poll(client)
        date += 91
        await model.poll(client)
        XCTAssertEqual(model.phase, .notRunning(target: "1.1.0", running: "1.0.0"))
    }

    func testAGatewayThatDoesNotComeBackIsReportedAndRecognisedLater() async throws {
        let model = try await started()
        let client = try session.client
        session.replies["GET /admin/fleet/host-update"] = [.dropped]
        await model.poll(client)
        date += 901
        await model.poll(client)
        XCTAssertEqual(model.phase, .unreachable(target: "1.1.0"))
        session.replies["GET /admin/fleet/host-update"] = [update(plan: false)]
        session.replies["GET /health"] = [running("1.1.0")]
        await model.load(client)
        XCTAssertEqual(model.phase, .updated(version: "1.1.0"))
    }

    func testARefusedStartChangesNothingWhileADroppedOneIsFollowed() async throws {
        let client = try session.client
        let plan = HostUpdateSnapshot.Plan(id: "p1", currentVersion: "1.0.0", targetVersion: "1.1.0", supported: true)
        session.replies["POST /admin/fleet/host-update"] = [
            .json(#"{"error":"The plan changed"}"#, status: 409), .json("", status: 502), .dropped,
        ]
        let refused = model()
        await refused.start(plan, client)
        XCTAssertEqual(refused.phase, .idle)
        XCTAssertNotNil(refused.failure)
        for _ in 0 ..< 2 {
            let lost = model()
            await lost.start(plan, client)
            XCTAssertEqual(lost.phase, .updating(target: "1.1.0", reconnecting: true))
        }
    }

    func testAFailureNamesWhyAndAnUnderwayUpdateIsPickedUp() async throws {
        let client = try session.client
        session.replies["GET /health"] = [running("1.0.0")]
        session.replies["GET /admin/fleet/host-update"] = [update("running"), update("failed")]
        let model = model()
        await model.load(client)
        XCTAssertEqual(model.phase, .updating(target: "1.1.0", reconnecting: false))
        await model.poll(client)
        XCTAssertEqual(model.phase, .failed(target: "1.1.0", detail: "disk full"))
    }
}
