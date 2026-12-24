// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What a device's card says about its build, its trust and its health, and
/// what updating or revoking it asks of the gateway.
@MainActor
final class DeviceCareAdminTests: XCTestCase {
    private let session = AdminStubSession()
    private var client: AdminClient {
        AdminClient(baseURL: AdminStubSession.base, token: "omn_example", session: session)
    }

    private func device(_ extra: String = "", kind: String = "collector") throws -> DeviceRecord {
        try JSONDecoder().decode(
            DeviceRecord.self,
            from: Data(#"{"id":"studio","name":"studio-mac","kind":"\#(kind)","pairedAt":0\#(extra)}"#.utf8)
        )
    }

    func testDeviceOfAnOlderGatewayHasNothingToSay() throws {
        let plain = try device()
        XCTAssertEqual(plain.notices, [])
        XCTAssertFalse(plain.acceptsUpdate)
        XCTAssertTrue(RevocationReview(plain).complete)
        XCTAssertNil(TrustedSignIn(plain.enrollment))
    }

    func testUpdateSaysWhereItStands() throws {
        func said(_ state: String, _ extra: String = "") throws -> [DeviceNotice] {
            try device(#","updateState":"\#(state)","desiredVersion":"0.10.0"\#(extra)"#).notices
        }
        XCTAssertEqual(try said("pending").map(\.title), ["Update to 0.10.0 is waiting for the device."])
        XCTAssertEqual(try said("dispatched").map(\.title), ["Updating to 0.10.0…"])
        XCTAssertEqual(try said("failed", #","updateDetail":"No space left""#).map(\.detail), [["No space left"]])
        XCTAssertEqual(try said("installed"), [])
        XCTAssertEqual(try said("teleporting"), [])
        let refusal = #","updateDisposition":{"kind":"refused","code":"command-unsupported","reason":"Run it there."}"#
        XCTAssertEqual(try said("unsupported", refusal).map(\.detail), [["Run it there."]])
        let exact = try device(#","updateState":"pending","desiredVersion":"commit:0123456789abcdef""#)
        XCTAssertEqual(exact.notices.first?.title, "Update to 0123456 is waiting for the device.")
    }

    func testCertificateItCannotFollow() throws {
        let pinned = try device("""
        ,"tlsTrust":{"status":"pinned-renews","renewsAt":"2026-06-11T23:30:00.000Z","remedy":"Update it.","updateFollows":true}
        """)
        let notice = try XCTUnwrap(pinned.notices.first)
        XCTAssertTrue(notice.updateResolves)
        XCTAssertTrue(notice.detail[0].contains("Jun") && notice.detail[0].contains("2026"), notice.detail[0])
        XCTAssertEqual(notice.detail.last, "Update it.")
        XCTAssertEqual(try device(#","tlsTrust":{"status":"follows"}"#).notices, [])
    }

    func testRevokedDeviceSaysOnlyThatItWaitsForRepair() throws {
        let waiting = try device(#","revokedAt":1,"needsPairing":true,"versionState":"unsupported""#)
        XCTAssertEqual(waiting.notices.map(\.title), ["Needs re-pairing"])
        XCTAssertEqual(try device(#","revokedAt":1"#).notices, [])
        let current = try device(#","revokedAt":1,"updateDisposition":{"kind":"update"}"#)
        XCTAssertFalse(current.acceptsUpdate)
    }

    func testHealthWithoutAReportNeverReadsAsHealthy() {
        func line(_ state: DeviceDoctorState, online: Bool? = nil, detail: String? = nil) -> String? {
            DeviceDoctorEntry(deviceId: "studio", online: online, state: state, detail: detail).line
        }
        XCTAssertEqual(line(.pending), "Pending — it will run when the collector reconnects.")
        XCTAssertEqual(line(.pending, online: true), "Pending — waiting for the collector to begin.")
        XCTAssertEqual(line(.complete), "The completed report is unavailable.")
        XCTAssertEqual(line(.notApplicable, detail: "Too old to run it."), "Too old to run it.")
        XCTAssertNil(line(.unknown))
        XCTAssertFalse(DeviceDoctorEntry(deviceId: "studio", state: .unknown).canRun)
    }

    func testDeviceKeptPairedByAnotherProgram() throws {
        let menu = try DeviceActions.menu(for: device(), isThis: false, canUpdate: true, keptPaired: true)
        XCTAssertEqual(menu.map(\.action), [.update, .repair, .revoke])
        XCTAssertEqual(menu.last?.enabled, false)
        let revoked = try DeviceActions.menu(for: device(#","revokedAt":1"#), isThis: false, keptPaired: true)
        XCTAssertEqual(revoked.last, DeviceMenuItem(action: .forget))
        let manager = ManagedInstallation(by: "Northstar", owns: [.init(kind: "device", id: "studio")])
        XCTAssertTrue(manager.keepsDevicePaired("studio"))
        XCTAssertEqual(manager.reason, "Managed by Northstar — change it there.")
    }

    func testRevokeIsBoundToTheConnectionsTheGatewayNamed() async throws {
        let print = String(repeating: "a", count: 64)
        let agent = try device("""
        ,"revocationImpact":{"fingerprint":"\(print)","corpusCredentials":[
          {"principalName":"Northstar Agent","credentialLabel":"Laptop"},{"principalName":"Harbor","credentialLabel":"Harbor"}]}
        """, kind: "agent")
        let review = RevocationReview(agent)
        XCTAssertEqual(review.connections, ["Northstar Agent — Laptop", "Harbor"])
        XCTAssertEqual(review.fingerprint, print)
        XCTAssertFalse(try RevocationReview(device(kind: "agent")).complete)

        let model = DeviceCareModel()
        session.respond(status: 409, #"{"error":"changed","code":"DEVICE_REVOCATION_IMPACT_CHANGED"}"#)
        let moved = try await model.revoke(agent, stopTrusting: nil, client: client)
        XCTAssertEqual(moved, DeviceCareAnswer(ok: false, text: DeviceCareCopy.revokeChanged))
        XCTAssertEqual(session.requests.last?.url?.query, "impactFingerprint=\(print)")
    }

    func testRevokeAlsoStopsTrustingTheSignInWhenAsked() async throws {
        let joined = try device(#","enrollment":{"method":"automatic","signIn":"passkey","signInId":"s1"}"#)
        let signIn = try XCTUnwrap(TrustedSignIn(joined.enrollment))
        let answer = try await DeviceCareModel().revoke(joined, stopTrusting: signIn, client: client)
        XCTAssertTrue(answer.ok)
        XCTAssertEqual(session.requests.map { $0.url?.path }, ["/admin/devices/studio", "/admin/cloud-relay/trusted-sign-ins/s1"])
        XCTAssertNil(try TrustedSignIn(device(#","enrollment":{"signIn":"telepathy","signInId":"s1"}"#).enrollment))
    }

    func testUpdateIsAskedForNeverAnnouncedAsDone() async throws {
        session.respond("""
        {"targetVersion":"0.10.0","devices":[{"id":"studio","name":"studio-mac","state":"dispatched"},
        {"id":"travel","name":"travel-laptop","state":"refused","detail":"It never reported its version."}]}
        """)
        let answer = try await DeviceCareModel().update([device()], client: client)
        XCTAssertFalse(answer.ok)
        XCTAssertEqual(
            answer.text,
            "travel-laptop: It never reported its version.\n"
                + "Update sent to studio-mac. The version on each device’s card changes once it has restarted."
        )
        XCTAssertEqual(session.lastBody as? [String: [String]], ["deviceIds": ["studio"]])
        let diff = try DeviceCareCopy.updateDiff([device(#","version":"0.9.0","online":true"#), device()], target: "0.10.0")
        XCTAssertEqual(diff, "studio-mac: 0.9.0 → 0.10.0\nstudio-mac: unknown → 0.10.0 (offline — sent on reconnect)")
    }

    func testGatewayWithoutTheseRoutesOffersNothing() async {
        session.respond(status: 404, "{}")
        let model = DeviceCareModel()
        await model.refresh(client)
        XCTAssertNil(model.target)
        XCTAssertNil(model.health)
        XCTAssertFalse(model.checksOutstanding)
    }

    func testHealthCheckIsFollowed() async throws {
        let model = DeviceCareModel()
        session.respond(#"{"devices":[{"deviceId":"studio","state":"running"}]}"#)
        let one = try await model.runHealth("studio", client: client)
        XCTAssertNil(one)
        XCTAssertTrue(model.checksOutstanding)
        let all = try await model.runHealth(nil, client: client)
        XCTAssertEqual(all, DeviceCareAnswer(ok: true, text: DeviceCareCopy.healthAsked))
        session.respond(#"{"devices":[{"deviceId":"studio","state":"failed","detail":"It stopped."}]}"#)
        await model.refreshHealth(client)
        XCTAssertFalse(model.checksOutstanding)
        XCTAssertEqual(model.health?["studio"]?.line, "It stopped.")
    }
}
