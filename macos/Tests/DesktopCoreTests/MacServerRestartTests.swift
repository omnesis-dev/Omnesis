// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import XCTest

final class MacServerRestartTests: XCTestCase {
    typealias Restart = DesktopMacServerPowerObservation.Restart

    func testAutomaticLoginForThisUserStartsByItself() {
        XCTAssertEqual(Restart.read(autoLoginUser: "maya", currentUser: "maya", fileVaultStatus: "FileVault is Off.\n"), .automatic)
    }

    func testAnotherUsersAutomaticLoginOrNoneWaitsForSignIn() {
        XCTAssertEqual(
            Restart.read(autoLoginUser: "jamie", currentUser: "maya", fileVaultStatus: "FileVault is Off.\n"),
            .waitsForSignIn(fileVault: false)
        )
        XCTAssertEqual(
            Restart.read(autoLoginUser: nil, currentUser: "maya", fileVaultStatus: "FileVault is On.\n"),
            .waitsForSignIn(fileVault: true)
        )
        XCTAssertEqual(Restart.read(autoLoginUser: "", currentUser: "maya", fileVaultStatus: nil), .waitsForSignIn(fileVault: nil))
        XCTAssertEqual(
            Restart.read(autoLoginUser: nil, currentUser: "maya", fileVaultStatus: "unexpected output"),
            .waitsForSignIn(fileVault: nil)
        )
    }

    func testEncryptionInProgressCountsAsFileVaultOn() {
        XCTAssertEqual(
            Restart.read(autoLoginUser: nil, currentUser: "maya", fileVaultStatus: "FileVault is Off.\nEncryption in progress: Percent completed = 12\n"),
            .waitsForSignIn(fileVault: true)
        )
    }

    func testOnlyADesktopThatCanSignInByItselfNeedsThePerson() throws {
        let desktopOff = try XCTUnwrap(DesktopMacServerGuidance.restart(for: .init(status: .ready, restart: .waitsForSignIn(fileVault: false))))
        XCTAssertEqual(desktopOff.kind, .attention)
        XCTAssertTrue(desktopOff.offersAutomaticLogin)
        XCTAssertTrue(desktopOff.needsPerson)

        let desktopVault = try XCTUnwrap(DesktopMacServerGuidance.restart(for: .init(status: .ready, restart: .waitsForSignIn(fileVault: true))))
        XCTAssertEqual(desktopVault.kind, .attention)
        XCTAssertFalse(desktopVault.offersAutomaticLogin, "With FileVault on, automatic login can't be turned on")
        XCTAssertFalse(desktopVault.needsPerson)
        XCTAssertTrue(try XCTUnwrap(desktopVault.detail).contains("FileVault"))

        let automatic = try XCTUnwrap(DesktopMacServerGuidance.restart(for: .init(status: .ready, restart: .automatic)))
        XCTAssertEqual(automatic.kind, .ready)
        XCTAssertEqual(automatic.title, "After a restart, Omnesis starts by itself")

        let laptop = try XCTUnwrap(DesktopMacServerGuidance.restart(
            for: .init(status: .onBattery, laptop: true, restart: .waitsForSignIn(fileVault: false))
        ))
        XCTAssertEqual(laptop.kind, .note)
        XCTAssertFalse(laptop.needsPerson)
        XCTAssertFalse(laptop.offersAutomaticLogin)

        XCTAssertNil(DesktopMacServerGuidance.restart(for: .init(status: .ready)))
        XCTAssertNil(DesktopMacServerGuidance.restart(for: nil))
    }
}
