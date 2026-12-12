// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import OmnesisDesktop
import XCTest

final class UpdateRetainedApplicationAssessmentTests: XCTestCase {
    private enum Failure: Error, Equatable { case invalidSeal, distributionRefused }

    func testAnInvalidSealIsRefusedBeforeDistributionAssessmentInEveryBuild() {
        var observations: [String] = []
        XCTAssertThrowsError(try DesktopRetainedApplicationAssessment.validate(
            seal: { observations.append("seal")
                throw Failure.invalidSeal
            },
            distribution: { observations.append("distribution") }
        )) { error in
            XCTAssertEqual(error as? Failure, .invalidSeal)
        }
        XCTAssertEqual(observations, ["seal"])
    }

    func testOnlyDebugCanUseAValidSealWithoutDistributionApproval() throws {
        var observations: [String] = []
        let validate = {
            try DesktopRetainedApplicationAssessment.validate(
                seal: { observations.append("seal") },
                distribution: { observations.append("distribution")
                    throw Failure.distributionRefused
                }
            )
        }
        #if DEBUG
        try validate()
        XCTAssertEqual(observations, ["seal"])
        #else
        XCTAssertThrowsError(try validate()) { error in
            XCTAssertEqual(error as? Failure, .distributionRefused)
        }
        XCTAssertEqual(observations, ["seal", "distribution"])
        #endif
    }
}
