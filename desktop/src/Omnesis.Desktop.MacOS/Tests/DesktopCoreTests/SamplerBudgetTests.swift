// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

/// The readiness sampler's budget against `/usr/bin/sample` runs observed on hosted macOS runners (#2385).
final class SamplerBudgetTests: XCTestCase {
    /// The x64 run that was refused at the deadline with nothing written yet, and the slowest
    /// cold-cache run measured on an x64 runner. Both wrote their report only at the end.
    private let observedRuns: [Duration] = [.milliseconds(5011), .milliseconds(19066)]

    func testObservedSlowSamplesFinishWithinTheBudget() {
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: 7, startedSeconds: 1, startedMicroseconds: 2)
        for elapsed in observedRuns {
            XCTAssertNil(DesktopReadinessFailureDiagnostic.refusal(bytes: 0, elapsed: elapsed, ownedFile: true))
            var acquisition = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(
                parent: 7, firstIdentity: identity, firstImage: "/usr/bin/sample"
            )
            acquisition.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .zero)
            acquisition.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: elapsed)
            XCTAssertEqual(acquisition.phase, .verified)
            XCTAssertNil(acquisition.refusal)
            var lifecycle = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
            XCTAssertEqual(lifecycle.advance(.running, elapsed: elapsed, refused: false), .wait)
            XCTAssertEqual(lifecycle.advance(.joined, elapsed: elapsed + .milliseconds(10), refused: false), .joined)
            XCTAssertTrue(acquisition.hasVerifiedOutputBinding)
        }
    }

    func testBudgetEndsWithTerminationThenAbandonment() {
        let budget = DesktopReadinessFailureDiagnostic.samplerDeadline
        XCTAssertGreaterThan(budget, observedRuns.max() ?? .zero)
        XCTAssertEqual(DesktopReadinessFailureDiagnostic.refusal(bytes: 0, elapsed: budget, ownedFile: true), "deadline")
        XCTAssertGreaterThan(
            DesktopReadinessFailureDiagnostic.samplerAbandonment,
            budget + DesktopReadinessFailureDiagnostic.samplerKillDelay
        )
    }
}
