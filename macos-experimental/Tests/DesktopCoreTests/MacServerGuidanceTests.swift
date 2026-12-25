// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import XCTest

final class MacServerGuidanceTests: XCTestCase {
    func testEnergyPaneMatchesSupportedMacOSNames() {
        XCTAssertEqual(DesktopMacServerGuidance.desktopEnergyPane(macOSMajorVersion: 14), "Energy Saver")
        XCTAssertEqual(DesktopMacServerGuidance.desktopEnergyPane(macOSMajorVersion: 15), "Energy")
        XCTAssertEqual(DesktopMacServerGuidance.desktopEnergyPane(macOSMajorVersion: 26), "Energy")
    }

    func testUnknownMacsSeeBothGroupsWithNothingTicked() {
        for observation in [nil, DesktopMacServerPowerObservation(status: .unavailable, laptop: true)] {
            let groups = DesktopMacServerGuidance.steps(for: observation, macOSMajorVersion: 15)
            XCTAssertEqual(groups.map(\.machine), [.desktop, .laptop])
            XCTAssertTrue(groups.allSatisfy { $0.steps.allSatisfy { !$0.done } })
            XCTAssertTrue(groups[0].steps.contains { $0.text.contains("power failure") })
        }
    }

    func testAPluggedInLaptopSeesOnlyItsStepsWithTheLidCaveatStillOpen() {
        let groups = DesktopMacServerGuidance.steps(
            for: DesktopMacServerPowerObservation(status: .sleepEnabled, laptop: true),
            macOSMajorVersion: 15
        )
        XCTAssertEqual(groups.map(\.machine), [.laptop])
        XCTAssertEqual(groups[0].steps.map(\.done), [true, false, false, false])
        XCTAssertTrue(groups[0].steps[3].text.contains("lid open"))

        let onBattery = DesktopMacServerGuidance.steps(
            for: DesktopMacServerPowerObservation(status: .onBattery, laptop: true),
            macOSMajorVersion: 15
        )
        XCTAssertFalse(onBattery[0].steps[0].done)

        let ready = DesktopMacServerGuidance.steps(for: DesktopMacServerPowerObservation(status: .ready, laptop: true), macOSMajorVersion: 15)
        XCTAssertEqual(ready[0].steps.map(\.done), [true, true, true, false])
    }

    func testBatteryKeepsThePowerAdapterSettingWhenAddingRestartInfo() {
        for minutes in [0, 10] {
            let observation = DesktopMacServerPowerObservation.parse(
                custom: "Battery Power:\n sleep 1\nAC Power:\n sleep \(minutes)\n",
                battery: "Now drawing from 'Battery Power'"
            ).with(restart: .automatic)
            XCTAssertEqual(observation.status, .onBattery)
            let groups = DesktopMacServerGuidance.steps(for: observation, macOSMajorVersion: 15)
            XCTAssertEqual(groups[0].steps.map(\.done), [false, minutes == 0, minutes == 0, false])
        }
    }

    func testADesktopMacSeesThePowerFailureStepOnlyWhenItOffersIt() {
        let off = DesktopMacServerGuidance.steps(
            for: DesktopMacServerPowerObservation(status: .ready, autoRestart: false),
            macOSMajorVersion: 14
        )
        XCTAssertEqual(off.map(\.machine), [.desktop])
        XCTAssertEqual(off[0].steps.map(\.done), [false, true, false])
        XCTAssertTrue(off[0].steps[0].text.contains("Energy Saver"))

        let on = DesktopMacServerGuidance.steps(for: DesktopMacServerPowerObservation(status: .ready, autoRestart: true), macOSMajorVersion: 15)
        XCTAssertEqual(on[0].steps.map(\.done), [true, true, true])

        let unsupported = DesktopMacServerGuidance.steps(for: DesktopMacServerPowerObservation(status: .sleepEnabled), macOSMajorVersion: 15)
        XCTAssertEqual(unsupported[0].steps.count, 2)
        XCTAssertFalse(unsupported[0].steps.contains { $0.text.contains("power failure") })
    }
}
