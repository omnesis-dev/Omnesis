// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of connecting a phone, another computer or the command line, with the codes and commands to copy.
@MainActor
final class DesktopGalleryPairingTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess
    private typealias Devices = DesktopGalleryDevicesTests

    private static let list = "GET /admin/devices"

    /// Photographs the way to connect one kind of device, or what `prepare` leads to from it.
    private func photograph(
        _ name: String, _ kind: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        let usual = Access.pairing().merging([Self.list: Devices.roster(Devices.desk)]) { $1 }
        try await Access.photograph("pairing-" + name, usual.merging(answers) { $1 }, at: .devices) { page, library in
            try await page.press("devices-connect")
            try await page.shows(id: "connect-device-" + kind)
            try await prepare(page, library)
        }
    }

    func testWhichDevice() async throws {
        try await photograph("choose", "ios") { page, _ in
            try await page.shows(id: "connect-device-cli")
        }
    }

    // MARK: A phone

    private func phone(
        _ name: String, _ answers: Access.Answers = [:], prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await photograph("phone-" + name, "ios", answers) { page, library in
            try await page.press("connect-device-ios")
            try await prepare(page, library)
        }
    }

    func testAPhone() async throws {
        try await phone("code") { page, _ in
            try await page.shows(id: "phone-pairing-qr")
        }
        try await phone("waiting", ["GET /admin/cloud-relay": Access.settingUp]) { page, _ in
            try await page.shows(id: "phone-pairing-waiting")
            try await page.hides("Preparing your code…")
        }
        try await phone("no-code", ["GET /admin/cloud-relay": Access.unreachable]) { page, _ in
            try await page.shows(id: "phone-pairing-setup")
        }
        // The passkey itself is asked for in the system's own sheet; this is the page once that sheet was closed.
        let refusal = PortalFixture.Reply.status(428, #"{"error":"Confirm it is you.","code":"STEP_UP_REQUIRED"}"#)
        try await phone("passkey", ["POST /admin/devices/pair": refusal]) { page, _ in
            try await page.shows("Your passkey is needed")
        }
        try await phone("connected") { page, library in
            try await page.shows(id: "phone-pairing-qr")
            library.answer(Self.list, Devices.roster(Devices.desk, Devices.phone))
            try await page.shows("Maya’s phone is connected")
        }
    }

    // MARK: Reconnecting

    private func reconnect(
        _ name: String, _ device: String, says id: String, prepare: @escaping (DesktopGalleryPage) async throws -> Void = { _ in }
    ) async throws {
        var answers = Access.pairing()
        answers[Self.list] = Devices.roster(Devices.desk, device)
        try await Access.photograph("pairing-reconnect-" + name, answers, at: .devices) { page, _ in
            try await page.press(titled: name == "phone" ? "Reconnect Maya’s phone" : "Reconnect Studio")
            try await page.shows(id: id)
            try await prepare(page)
        }
    }

    func testReconnecting() async throws {
        try await reconnect(
            "phone", Devices.device("phone-1", "Maya’s phone", "ios", online: false, reconnect: true), says: "phone-pairing-qr"
        )
        try await reconnect(
            "computer", Devices.device("studio", "Studio", "collector", online: false, reconnect: true), says: "pairing-code"
        ) { try await $0.hides("On a computer without the app") }
    }

    func testADeviceThatUsedItsCode() async throws {
        let laptop = Devices.device("laptop", "Laptop", "cli")
        try await photograph("cli-connected", "cli") { page, library in
            try await page.press("connect-device-cli")
            try await page.shows(id: "pairing-cli-command")
            library.answer(Self.list, Devices.roster(Devices.desk, laptop))
            try await page.shows("Laptop is connected")
            XCTAssertFalse(library.wasAsked("DELETE /admin/devices/pair"), "A code that was used is not withdrawn")
        }
    }

    // MARK: Computers

    /// A command cannot be used without the library's address, so no code starts running out before there is one.
    func testACommandWaitsForTheAddress() async throws {
        try await photograph("cli-waiting", "cli", ["GET /admin/cloud-relay": Access.settingUp]) { page, library in
            try await page.press("connect-device-cli")
            try await page.shows(id: "computer-address-waiting")
            XCTAssertFalse(library.wasAsked("POST /admin/devices/pair"))
        }
        try await photograph("without-app-no-address", "collector", ["GET /admin/cloud-relay": Access.unreachable]) { page, library in
            try await page.press("connect-device-collector")
            try await page.press("pairing-without-app")
            try await page.shows(id: "computer-address-failure")
            XCTAssertFalse(library.wasAsked("POST /admin/devices/pair"))
        }
    }

    func testAComputer() async throws {
        try await photograph("computer", "collector") { page, _ in
            try await page.press("connect-device-collector")
            try await page.waits(for: "the way without the app") { try page.enabled("pairing-without-app") }
        }
        try await photograph("without-app", "collector") { page, _ in
            try await page.press("connect-device-collector")
            try await page.press("pairing-without-app")
            try await page.shows(id: "pairing-install-command")
            try await page.shows(id: "pairing-code")
        }
        try await photograph("cli", "cli") { page, _ in
            try await page.press("connect-device-cli")
            try await page.shows(id: "pairing-cli-command")
        }
    }
}
