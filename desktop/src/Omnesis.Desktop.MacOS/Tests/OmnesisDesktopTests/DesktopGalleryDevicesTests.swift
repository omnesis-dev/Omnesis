// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the devices that use the library, of those that ask to, and of the hold on new ones.
@MainActor
final class DesktopGalleryDevicesTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    // MARK: What the library knows

    static func device(
        _ id: String, _ name: String, _ kind: String, online: Bool = true, removed: Bool = false, reconnect: Bool = false,
        seen: Double = -30
    )
        -> String {
        #"""
        {"id":"\#(id)","name":"\#(name)","kind":"\#(kind)","online":\#(online),"revokedAt":\#(removed ? "\(Access.millis(-86400))" :
            "null"),
         "needsPairing":\#(reconnect),"pairedAt":\#(Access.millis(-864_000)),"lastSeenAt":\#(Access.millis(seen))}
        """#
    }

    static let desk = device("local", "Desk", "collector")
    static let phone = device("phone-1", "Maya’s phone", "ios")
    static let studio = device("studio", "Studio", "collector", online: false, seen: -3600)

    static func roster(_ devices: String...) -> PortalFixture.Reply {
        .json(#"{"items":[\#(devices.joined(separator: ","))]}"#)
    }

    static func request() throws -> GatewayPairingApprovalRequest {
        try Access.decode(GatewayPairingApprovalRequest.self, #"""
        {"requestId":"device-1","kind":"ios","name":"Maya’s phone","status":"pending","verificationCode":"4821-1937",
         "expiresAt":\#(Access.millis(530))}
        """#)
    }

    private static let list = "GET /admin/devices"
    private static let impact = PortalFixture.Reply.json(#"""
    {"fingerprint":"\#(String(repeating: "a", count: 64))","sources":[
      {"id":"notes:studio","type":"notes","multiDeviceMode":"single","otherDeviceCount":0,"deleteScope":"source"},
      {"id":"mail:maya","type":"mail","multiDeviceMode":"replicated","otherDeviceCount":1,"deleteScope":"none"}]}
    """#)

    private func photograph(
        _ name: String, _ answers: Access.Answers, setUp: @escaping (DesktopStore) throws -> Void = { _ in },
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("devices-" + name, answers, at: .devices, setUp: setUp, prepare: prepare)
    }

    // MARK: The list

    func testTheDevices() async throws {
        let all = Self.roster(
            Self.desk, Self.device("phone-1", "Maya’s phone", "ios", online: false, reconnect: true), Self.studio,
            Self.device("old", "Old laptop", "collector", online: false, removed: true)
        )
        try await photograph("list", [Self.list: all]) { page, _ in
            try await page.shows("Old laptop")
        }
        try await photograph("one", [Self.list: Self.roster(Self.desk)]) { page, _ in
            try await page.shows(id: "device-row-Desk")
            try await page.shows("Use your library everywhere")
        }
        let lost = Self.roster(Self.desk, Self.device("phone-1", "Maya’s phone", "ios", online: false, reconnect: true))
        try await photograph("reconnect", [Self.list: lost]) { page, _ in
            try await page.shows("Needs reconnecting")
        }
    }

    // MARK: Changing one

    private func renaming(_ page: DesktopGalleryPage) async throws {
        try await page.choose("Rename…", fromMenu: "Actions for Maya’s phone")
        try await page.shows("Use a unique name up to 64 characters")
    }

    func testRenamingADevice() async throws {
        let two = Self.roster(Self.desk, Self.phone)
        try await photograph("rename", [Self.list: two]) { page, _ in
            try await self.renaming(page)
        }
        try await photograph("rename-taken", [Self.list: two, "PATCH /admin/devices/phone-1": .status(409)]) { page, _ in
            try await self.renaming(page)
            try await page.press(titled: "Rename")
            try await page.shows("Another device already has that name.")
        }
    }

    func testRemovingADevice() async throws {
        let two = Self.roster(Self.desk, Self.phone)
        let review = "GET /admin/devices/phone-1/forget-impact"
        let none = PortalFixture.Reply.json(#"{"fingerprint":"\#(String(repeating: "a", count: 64))","sources":[]}"#)
        try await photograph("remove", [Self.list: two, review: none]) { page, _ in
            try await page.choose("Remove…", fromMenu: "Actions for Maya’s phone")
            try await page.shows("Remove Maya’s phone?")
        }
        try await photograph("remove-failed", [Self.list: two, review: none]) { page, library in
            try await page.choose("Remove…", fromMenu: "Actions for Maya’s phone")
            for path in ["DELETE /admin/devices/phone-1", "POST /admin/devices/phone-1/revoke"] {
                library.answer(path, .status(500))
            }
            try await page.press(titled: "Remove")
            try await page.shows("Maya’s phone could not be removed. Try again.")
        }
        let removed = Self.roster(Self.desk, Self.device("phone-1", "Maya’s phone", "ios", online: false, removed: true))
        try await photograph("forget", [Self.list: removed, review: none]) { page, _ in
            try await page.choose("Forget…", fromMenu: "Actions for Maya’s phone")
            try await page.shows("Forget Maya’s phone?")
        }
    }

    /// A computer that collects goes for good, and what it collected stays unless the owner says otherwise twice.
    func testRemovingAComputerThatCollects() async throws {
        let answers = [Self.list: Self.roster(Self.desk, Self.studio), "GET /admin/devices/studio/forget-impact": Self.impact]
        let gone = "DELETE /admin/devices/studio"
        try await photograph("remove-collector", answers) { page, library in
            try await page.choose("Remove…", fromMenu: "Actions for Studio")
            try await page.shows(id: "device-remove-data-keep")
            try await page.shows("Remove Studio")
            XCTAssertFalse(library.wasAsked(gone))
        }
        try await photograph("remove-collector-kept", answers.merging([gone: .json("{}")]) { $1 }) { page, library in
            try await page.choose("Remove…", fromMenu: "Actions for Studio")
            try await page.shows(id: "device-remove-confirm")
            library.answer(Self.list, Self.roster(Self.desk))
            try await page.press("device-remove-confirm")
            try await page.waits(for: "the removal") { library.wasAsked(gone) }
            try await page.shows("Use your library everywhere")
        }
        try await photograph("remove-collector-delete", answers) { page, library in
            try await page.choose("Remove…", fromMenu: "Actions for Studio")
            try await page.press("device-remove-data-delete")
            try await page.press("device-remove-confirm")
            try await page.shows("Remove Studio and delete what it collected?")
            XCTAssertFalse(library.wasAsked(gone), "Deleting is asked about a second time")
        }
    }

    func testForgettingAComputerThatCollected() async throws {
        let removed = Self.roster(Self.desk, Self.device("studio", "Studio", "collector", online: false, removed: true))
        let answers = [Self.list: removed, "GET /admin/devices/studio/forget-impact": Self.impact]
        try await photograph("forget-collector", answers) { page, _ in
            try await page.choose("Forget…", fromMenu: "Actions for Studio")
            try await page.shows(id: "device-remove-data-keep")
        }
        try await photograph("forget-delete", answers) { page, _ in
            try await page.choose("Forget…", fromMenu: "Actions for Studio")
            try await page.press("device-remove-data-delete")
            try await page.press("device-remove-confirm")
            try await page.shows("Forget Studio and delete what it collected?")
        }
    }

    // MARK: New devices

    func testADeviceAsksToJoin() async throws {
        try await photograph("request", [Self.list: Self.roster(Self.desk)]) { store in
            try store.approvals.apply(deviceRequests: [Self.request()])
        } prepare: { page, _ in
            try await page.shows("4821-1937")
        }
    }

    /// Opens the page that connects a phone while the library holds every new device.
    private func held(
        _ name: String, foreignCertificate: Bool = true, prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        var answers = Access.pairing()
        answers["GET /admin/cloud-relay"] = Access.held(foreignCertificate: foreignCertificate)
        answers[Self.list] = Self.roster(Self.desk)
        try await photograph(name, answers) { store in
            try store.approvals.apply(deviceRequests: [Self.request()])
        } prepare: { page, library in
            try await page.press("devices-connect")
            try await page.press("connect-device-ios")
            try await page.shows(id: "security-hold-review")
            try await page.shows(id: "phone-pairing-qr")
            try await prepare(page, library)
        }
    }

    func testNewDevicesAreHeld() async throws {
        try await held("hold-banner") { _, _ in }
        for foreign in [true, false] {
            try await held(foreign ? "hold-certificate" : "hold-issuer", foreignCertificate: foreign) { page, _ in
                try await page.press("security-hold-review")
                try await page.shows(id: "security-hold-summary")
            }
        }
        try await held("hold-failed") { page, library in
            library.answer("POST /admin/cloud-relay/incidents/ack", .status(500))
            try await page.press("security-hold-review")
            try await page.press("security-hold-resume")
            try await page.press(titled: "Go Back to Automatic Approval")
            try await page.shows(id: "security-hold-failure")
        }
    }
}
