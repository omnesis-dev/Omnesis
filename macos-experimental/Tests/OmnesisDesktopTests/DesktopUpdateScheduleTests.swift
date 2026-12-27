// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopUpdateScheduleTests: XCTestCase {
    private let installation = "desktop-0123456789abcdef"
    private let token = String(repeating: "b", count: 64)
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func withPreferences(_ body: (DesktopUpdateSchedule, UserDefaults) throws -> Void) throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try body(DesktopUpdateSchedule(installation: installation, defaults: defaults), defaults)
    }

    private func update(_ phase: String, version: String = "2.1.0", confirmation: String? = nil) throws -> DesktopUpdatePresentation {
        try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data("""
        {"kind":"desktopUpdate","phase":"\(phase)","currentVersion":"2.0.0","targetVersion":"\(version)",
         "confirmationId":"\(confirmation ?? token)","message":"Update status."}
        """.utf8))
    }

    func testOnlyExplicitOptInSurvivesRelaunchForThisInstallation() throws {
        XCTAssertFalse(DesktopUpdateSchedule.enabled, "Tests may never discover a release")
        XCTAssertNil(DesktopStore(startRuntime: false).updateSchedule)
        let offer = try update("available")
        try withPreferences { schedule, defaults in
            XCTAssertTrue(schedule.checks)
            XCTAssertFalse(schedule.installs)
            XCTAssertNil(schedule.candidate(offer))
            schedule.installs = true
            let reopened = DesktopUpdateSchedule(installation: installation, defaults: defaults)
            XCTAssertEqual(reopened.candidate(offer), token)
            XCTAssertNil(DesktopUpdateSchedule(installation: "desktop-0000000000000002", defaults: defaults).candidate(offer))
            reopened.checks = false
            let disabled = DesktopUpdateSchedule(installation: installation, defaults: defaults)
            XCTAssertFalse(disabled.due(offer, idle: true, now: now))
            XCTAssertNil(disabled.notice(offer))
            disabled.checks = true
            XCTAssertFalse(disabled.installs, "Enabling discovery must never reinstate installation consent")
        }
    }

    func testChecksOnceADayAndRetriesUnavailableFeedAfterAnHour() throws {
        try withPreferences { schedule, defaults in
            let status = try update("idle")
            XCTAssertTrue(schedule.due(status, idle: false, now: now))
            schedule.record(status, now: now)
            let reopened = DesktopUpdateSchedule(installation: installation, defaults: defaults)
            XCTAssertFalse(reopened.due(status, idle: true, now: now.addingTimeInterval(86399)))
            let tomorrow = now.addingTimeInterval(86400)
            XCTAssertTrue(reopened.due(status, idle: false, now: tomorrow))
            reopened.record(nil, now: tomorrow)
            XCTAssertTrue(reopened.failed)
            XCTAssertFalse(reopened.due(status, idle: true, now: tomorrow.addingTimeInterval(3599)))
            XCTAssertTrue(reopened.due(status, idle: true, now: tomorrow.addingTimeInterval(3600)))
            XCTAssertTrue(reopened.due(status, idle: true, now: now), "A clock adjustment must not strand checks")
        }
    }

    func testOnlyRechecksAnOfferForUnattendedInstallationAndNeverLoopsOnTheSameVersion() throws {
        try withPreferences { schedule, defaults in
            let offer = try update("available")
            schedule.record(offer, now: now)
            XCTAssertFalse(schedule.due(offer, idle: true, now: now))
            XCTAssertEqual(schedule.notice(offer), "2.1.0")
            schedule.acknowledge("2.1.0")
            schedule.installs = true
            XCTAssertFalse(schedule.due(offer, idle: false, now: now))
            XCTAssertTrue(schedule.due(offer, idle: true, now: now))
            schedule.deferInstallation(now: now)
            XCTAssertFalse(schedule.due(offer, idle: true, now: now.addingTimeInterval(5)))
            schedule.preventRetry("2.1.0")
            let reopened = DesktopUpdateSchedule(installation: installation, defaults: defaults)
            XCTAssertNil(reopened.notice(offer))
            XCTAssertNil(reopened.candidate(offer))
            XCTAssertFalse(reopened.due(offer, idle: true, now: now))
            let newer = try update("available", version: "2.2.0")
            XCTAssertEqual(reopened.notice(newer), "2.2.0")
            XCTAssertEqual(reopened.candidate(newer), token)
        }
    }

    func testRollbackAllowsDiscoveryButDoesNotReinstallTheFailedVersion() throws {
        try withPreferences { schedule, _ in
            schedule.installs = true
            schedule.preventRetry("2.1.0")
            let resumed = try update("resumed")
            XCTAssertTrue(schedule.due(resumed, idle: false, now: now))
            XCTAssertNil(schedule.candidate(resumed))
            schedule.record(resumed, now: now)
            XCTAssertFalse(schedule.due(resumed, idle: true, now: now))
            XCTAssertNil(schedule.candidate(try update("available")))
            XCTAssertEqual(schedule.candidate(try update("available", version: "2.2.0")), token)
        }
    }

    func testNoRecoveryOrUnconfirmedOfferCanStartAnInstall() throws {
        try withPreferences { schedule, _ in
            schedule.installs = true
            for phase in ["verified", "stopping", "backed-up", "installer-opened", "candidate-started",
                          "application-replaced", "application-older", "recovery-required"] {
                let state = try update(phase)
                XCTAssertNil(schedule.candidate(state), phase)
                XCTAssertFalse(schedule.due(state, idle: true, now: now), phase)
            }
            XCTAssertNil(schedule.candidate(try update("available", confirmation: "invalid")))
            XCTAssertNil(schedule.candidate(try update("available", version: "2.0.0")))
            XCTAssertNil(schedule.candidate(try update("available", version: "1.0.0")))
            XCTAssertNil(schedule.candidate(try update("available", version: "3.0.0-preview")))
            XCTAssertNil(schedule.candidate(try update("complete")))
            XCTAssertTrue(schedule.due(try update("complete"), idle: false, now: now))
        }
    }

    func testRequireAnOpenProtectedLibraryOfTheSameIdentity() throws {
        try withPreferences { schedule, _ in
            @MainActor func accepts(_ fields: String) throws -> Bool {
                let state = try JSONDecoder().decode(DesktopState.self, from: Data("""
                {"phase":"ready","mode":"home","connection":{"url":"https://localhost:18601","token":"fixture-only"},\(fields)}
                """.utf8))
                return schedule.accepts(state)
            }
            let valid = #""installationId":"\#(installation)","encrypted":true"#
            XCTAssertTrue(try accepts(valid))
            XCTAssertFalse(try accepts(#""encrypted":true"#))
            XCTAssertFalse(try accepts(#""installationId":"desktop-0000000000000002","encrypted":true"#))
            XCTAssertFalse(try accepts(#""installationId":"\#(installation)","encrypted":false"#))
            for issue in [#""pending":"restore""#, #""pending":"update""#, #""retired":true"#, #""stopped":true"#,
                          #""pairingRepairRequired":true"#, #""pendingSignIn":"pending""#] {
                XCTAssertFalse(try accepts(valid + "," + issue), issue)
            }
        }
    }

    func testUpdateNoticeOffersReviewAndDismissal() async throws {
        var responses: [Bool] = []
        try await DesktopSnapshotRenderer.render(
            DesktopTheme.canvas.overlay(alignment: .bottomTrailing) {
                DesktopUpdateNotice(version: "2.1.0") { responses.append($0) }.padding()
            },
            name: "update-notice", size: CGSize(width: 520, height: 220)
        ) { view in
            responses.removeAll()
            try DesktopAccessibilityDriver.press("available-update-action", in: view)
            try DesktopAccessibilityDriver.press("available-update-dismiss", in: view)
            XCTAssertEqual(responses, [true, false])
        }
    }

    func testAutomaticUpdateSettingsExposeNamedIndependentControls() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let schedule = DesktopUpdateSchedule(installation: installation, defaults: defaults)
        for checks in [true, false] {
            schedule.checks = checks
            try await DesktopSnapshotRenderer.render(
                DesktopAutomaticUpdateSettings(schedule: schedule).environment(DesktopStore(startRuntime: false)),
                name: "automatic-updates-checks-\(checks)", size: CGSize(width: 720, height: 320)
            ) { view in
                let checking = try DesktopAccessibilityDriver.element("update-check-automatically", in: view)
                let installing = try DesktopAccessibilityDriver.element("update-install-automatically", in: view)
                XCTAssertTrue(checking.isAccessibilityEnabled())
                XCTAssertEqual(installing.isAccessibilityEnabled(), checks)
            }
        }
    }
}
