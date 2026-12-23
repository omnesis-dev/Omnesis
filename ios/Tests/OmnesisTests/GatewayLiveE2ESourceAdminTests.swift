// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Looking after sources and the computers that run them, against a live gateway.
final class GatewayLiveE2ESourceAdminTests: GatewayLiveE2ECase {
    /// Adds an invented folder both computers host.
    private func addSharedFolder() async throws -> String {
        // The account the second computer finds in its own folders, which joining checks.
        let account = "notes"
        let added = try await admin.addSource(AddSourceRequest(
            deviceId: fixture.studyDeviceId,
            descriptorId: "example-folder",
            accountIds: [account],
            params: ["folder": "/srv/\(account)"]
        ))
        let id = try XCTUnwrap(added.first)
        try await admin.joinSource(
            sourceId: id,
            deviceId: fixture.hallDeviceId,
            params: ["folder": "/home/hall/\(account)"]
        )
        return id
    }

    func testASourceIsSyncedAndOneOfItsDevicesReadsAgain() async throws {
        let id = try await addSharedFolder()
        let hall = try XCTUnwrap(fixture.hallDeviceId)
        let synced = try await admin.syncSource(sourceId: id)
        XCTAssertTrue(synced.results?.contains(where: \.ok) == true || synced.result != nil, "\(synced)")
        let outcome = try await admin.resyncSourceMember(sourceId: id, deviceId: hall, mode: .inPlace)
        XCTAssertEqual(outcome.mode, "in-place")
        XCTAssertEqual(outcome.deviceIds, [hall])
        let unread = try await admin.sourceWatermark(sourceId: id)
        XCTAssertNil(unread)
        try await admin.removeSource(sourceId: id)
    }

    func testASourceSaysHowFarItHasRead() async throws {
        for source in try await admin.listSources() {
            guard let mark = try await admin.sourceWatermark(sourceId: source.id) else { continue }
            XCTAssertEqual(mark.sourceId, source.id)
            XCTAssertFalse(mark.guarantee.isEmpty)
        }
    }

    @MainActor
    func testOlderHistoryIsImportedOnceAndCanBeStopped() async throws {
        let id = try await addSharedFolder()
        let descriptor = try await admin.listDescriptors().first { $0.id == "example-folder" }
        let spec = try XCTUnwrap(descriptor?.historyImport)
        XCTAssertEqual(spec.label, "Import older notes")
        let values = ["archive": "/srv/archive"]
        XCTAssertTrue(spec.isComplete(values))
        let started = try await admin.startHistoryImport(sourceId: id, values: spec.submission(values))
        XCTAssertEqual(started.deviceId, fixture.studyDeviceId)
        var seen: [HistoryImportEvent] = []
        try await admin.followHistoryImport(sourceId: id, flowId: started.flowId) { seen.append($0) }
        XCTAssertTrue(seen.contains { if case .progress = $0 { true } else { false } }, "\(seen)")
        XCTAssertEqual(seen.last, .finished(HistoryImportSummary(imported: 2, merged: 1, skipped: 0)))

        let slow = try await admin.startHistoryImport(sourceId: id, values: ["archive": "/slow"])
        try await admin.cancelHistoryImport(sourceId: id, flowId: slow.flowId)
        var last: HistoryImportEvent?
        try await admin.followHistoryImport(sourceId: id, flowId: slow.flowId) { last = $0 }
        guard case .failed = last else { return XCTFail("\(String(describing: last))") }
        try await admin.removeSource(sourceId: id)
    }

    func testWebCaptureIsPausedAndADomainLeftOut() async throws {
        let before = try await admin.webCapturePolicy()
        XCTAssertNil(before.pause)
        let until = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 + 3600).rounded())
        let paused = try await admin.pauseWebCapture(until: until)
        XCTAssertEqual(paused.pause?.until, until.timeIntervalSince1970 * 1000)
        let openEnded = try await admin.pauseWebCapture(until: nil)
        XCTAssertNotNil(openEnded.pause)
        XCTAssertNil(openEnded.pause?.until)
        let resumed = try await admin.resumeWebCapture()
        XCTAssertNil(resumed.pause)

        let excluded = try await admin.excludeWebDomain("private.example.com", purge: true)
        XCTAssertTrue(excluded.policy.excludedDomains.contains("private.example.com"))
        XCTAssertEqual(excluded.purged, 0)
        let included = try await admin.includeWebDomain("private.example.com")
        XCTAssertFalse(included.excludedDomains.contains("private.example.com"))
        let screenshots = try XCTUnwrap(before.screenshots).enabled
        let changed = try await admin.setWebScreenshots(!screenshots)
        XCTAssertEqual(changed.screenshots?.enabled, !screenshots)
        let restored = try await admin.setWebScreenshots(screenshots)
        XCTAssertEqual(restored, before)
    }

    func testAComputerIsExaminedAndSaysItIsUpToDate() async throws {
        let hall = try XCTUnwrap(fixture.hallDeviceId)
        _ = try await admin.runFleetDoctor(deviceIds: [hall])
        let entry = try await eventually("the examination") {
            try await admin.fleetDoctor().first { $0.deviceId == hall }
        } until: { $0?.state == .complete }
        let examined = try XCTUnwrap(entry)
        XCTAssertEqual(examined.name, "hall computer")
        XCTAssertEqual(examined.report?.summary.warnings, 1)
        XCTAssertEqual(examined.report?.checks.first?.message, "Disk space is getting low")

        let target = try await admin.fleetUpdateTarget()
        XCTAssertFalse(target.isEmpty)
        let asked = try await admin.requestFleetUpdate(deviceIds: [hall])
        XCTAssertEqual(asked.targetVersion, target)
        XCTAssertEqual(asked.devices.first?.state, "current")
        XCTAssertEqual(asked.devices.first?.declined, false)
        XCTAssertEqual(asked.devices.first?.detail?.isEmpty, false)
        let device = try await admin.listDevices().first { $0.id == hall }
        XCTAssertEqual(device?.updateDisposition?.kind, "current")
    }

    func testADeviceIsRevokedAsItWasReviewed() async throws {
        let hall = try XCTUnwrap(fixture.hallDeviceId)
        try await admin.withdrawRelayPushConsent(deviceId: hall)
        // The device changed since it was reviewed, so nothing is revoked.
        let changed = try await refusal {
            try await admin.revokeDevice(id: hall, impactFingerprint: String(repeating: "0", count: 64))
        }
        XCTAssertEqual(changed.status, 409)
        let device = try await admin.listDevices().first { $0.id == hall }
        XCTAssertNotNil(device)
        XCTAssertNil(device?.revokedAt)
        // A gateway that is not linked to an account has no sign-in to stop trusting.
        let unlinked = try await refusal { try await admin.stopTrustingSignIn(id: "missing") }
        XCTAssertEqual(unlinked.status, 409)
    }
}
