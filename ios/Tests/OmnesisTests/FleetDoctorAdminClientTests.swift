// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class FleetDoctorAdminClientTests: XCTestCase {
    private func client(_ session: AdminStubSession) -> AdminClient {
        AdminClient(baseURL: AdminStubSession.base, token: "omn_t", session: session)
    }

    func testReportKeepsSectionOrderAndToleratesUnknownStatuses() throws {
        let report = try JSONDecoder().decode(DoctorReport.self, from: Data("""
        {"ok":false,"summary":{"errors":1,"warnings":1},"future":true,"checks":[
          {"id":"service.running","section":"Service","status":"pass","message":"Running."},
          {"id":"disk.space","section":"Storage","status":"fail","message":"Disk is full.","hint":"Free some space."},
          {"id":"service.log","section":"Service","status":"degraded","message":"Log rotated."},
          {"id":"tls.pin","section":"TLS","status":"not-applicable","message":"No pin."}]}
        """.utf8))
        XCTAssertEqual(report.sections.map(\.section), ["Service", "Storage", "TLS"])
        XCTAssertEqual(report.sections[0].checks.map(\.status), [.pass, .unknown])
        XCTAssertEqual(report.checks[1].hint, "Free some space.")
        XCTAssertEqual(report.checks[3].status, .notApplicable)
    }

    func testReadsEveryDevicesLatestCheck() async throws {
        let session = AdminStubSession()
        session.respond(#"""
        {"devices":[
          {"deviceId":"dev_a","name":"Studio","kind":"collector","online":true,"state":"complete",
           "completedAt":"2026-11-14T18:00:00.000Z","detail":null,
           "report":{"ok":true,"summary":{"errors":0,"warnings":0},"checks":[]}},
          {"deviceId":"dev_b","online":false,"state":"not-applicable","detail":"This collector is too old."},
          {"deviceId":"dev_c","state":"paused-by-owner"}]}
        """#)
        let entries = try await client(session).fleetDoctor()
        XCTAssertEqual(session.requests.first?.url?.path, "/admin/fleet/doctor")
        XCTAssertEqual(entries.map(\.state), [.complete, .notApplicable, .unknown])
        XCTAssertEqual(entries[0].report?.ok, true)
        XCTAssertEqual(entries[1].detail, "This collector is too old.")
    }

    func testAsksOneDeviceOrEveryDevice() async throws {
        let session = AdminStubSession()
        session.respond(#"{"devices":[{"deviceId":"dev_a","state":"pending"}]}"#)
        let entries = try await client(session).runFleetDoctor(deviceIds: ["dev_a"])
        XCTAssertEqual(entries.first?.state, .pending)
        XCTAssertEqual(session.requests.last?.httpMethod, "POST")
        XCTAssertEqual(session.lastBody as? [String: [String]], ["deviceIds": ["dev_a"]])
        _ = try await client(session).runFleetDoctor()
        XCTAssertEqual((session.lastBody as? [String: Any])?.isEmpty, true)
    }
}
