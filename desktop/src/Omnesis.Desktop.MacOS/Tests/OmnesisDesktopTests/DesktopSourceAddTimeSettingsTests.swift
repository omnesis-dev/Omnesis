// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// The settings a new source is given before its first item, against a scripted library.
@MainActor
final class DesktopSourceAddTimeSettingsTests: XCTestCase {
    static let settings: [DesktopGallerySources.Object] = [
        ["name": "folder", "kind": "path", "label": "Folder", "scope": "member"],
        ["name": "depth", "kind": "number", "label": "How deep to look", "min": 1, "integer": true, "default": 4],
        ["name": "account", "kind": "string", "label": "Account", "readOnly": "fixed"],
    ]
    private static let attachments: Gallery.Object = [
        "name": "extractAttachments", "kind": "boolean", "label": "Read attachments", "owner": "omnesis", "change": "resync",
    ]

    func testAComputerThatAppliesThemOffersWhatTheFormDoesNotAsk() async throws {
        let (flow, library) = try setUp()
        defer { library.cleanup() }
        XCTAssertTrue(flow.addTimeSettings.isEmpty, "Nothing is offered before the computer answers")
        await flow.prepareSelectedDevice()
        XCTAssertEqual(flow.addTimeSettings.map(\.id), ["depth", "syncInterval", "extractAttachments"])
        XCTAssertEqual(flow.addTimeSettings.map(\.parameter.placeholder), ["4", "12h", nil])
        XCTAssertEqual(flow.addTimeSettings.last?.parameter.options?.map(\.value), ["true", "false"])
    }

    func testAnOlderComputerOrARepairOffersNone() async throws {
        for (applies, hostId) in [(false, String?.none), (true, "local")] {
            let (flow, library) = try setUp(applies: applies, hostId: hostId)
            defer { library.cleanup() }
            await flow.prepareSelectedDevice()
            XCTAssertNil(flow.error)
            XCTAssertTrue(flow.addTimeSettings.isEmpty)
        }
    }

    func testAValueThatCannotBeUsedStopsBeforeAnythingIsAdded() async throws {
        let (flow, library) = try setUp()
        defer { library.cleanup() }
        flow.params["folder"] = "/Users/maya/Notes"
        await flow.prepareSelectedDevice()
        flow.settings = ["depth": "0", "syncInterval": "12"]
        await flow.begin()
        XCTAssertEqual(Set(flow.fieldProblems.keys), ["depth", "syncInterval"])
        XCTAssertNil(added(library))
        flow.settings["depth"] = "2"
        XCTAssertEqual(Set(flow.fieldProblems.keys), ["syncInterval"])
        flow.settings["syncInterval"] = " "
        await flow.begin()
        XCTAssertTrue(flow.complete, flow.error ?? "")
        XCTAssertNil(added(library)?["settings"], "What nobody chose is left to Omnesis")
    }

    func testTheChosenValuesGoWithTheNewSource() async throws {
        let (flow, library) = try setUp()
        defer { library.cleanup() }
        flow.params["folder"] = "/Users/maya/Notes"
        await flow.prepareSelectedDevice()
        flow.settings = ["depth": "2", "syncInterval": " 6h ", "extractAttachments": "false"]
        await flow.begin()
        XCTAssertTrue(flow.complete, flow.error ?? "")
        let sent = try XCTUnwrap(added(library))
        XCTAssertEqual(sent["params"] as? [String: String], ["folder": "/Users/maya/Notes", "depth": "2"])
        XCTAssertEqual(sent["settings"] as? NSDictionary, ["syncInterval": "6h", "extractAttachments": false])
    }

    // MARK: The library

    private func setUp(applies: Bool = true, hostId: String? = nil) throws -> (DesktopSourceFlow, PortalFixture) {
        let notes = Gallery.folderNotes(["settings": Self.settings, "frameworkSettings": [Gallery.syncEvery, Self.attachments]])
        let answers: Gallery.Answers = [
            "GET /admin/devices": Gallery.reply(["items": [
                Gallery.device("local", online: true, applies ? ["capabilities": ["sourceSettings": true]] : [:]),
            ]]),
            "GET /admin/sources/descriptors": Gallery.reply(["deviceId": "local", "items": [notes]]),
            "GET /admin/sources": Gallery.listed([]),
            "POST /admin/sources/validate-param": .json(#"{"valid":true}"#),
        ]
        let library = try PortalFixture(collectorDeviceId: "local") { request in
            answers["\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"] ?? .json("{}")
        }
        let descriptor = try JSONDecoder().decode(DesktopDescriptor.self, from: JSONSerialization.data(withJSONObject: notes))
        return (DesktopSourceFlow(descriptor: descriptor, api: library.api, hostId: hostId), library)
    }

    private func added(_ library: PortalFixture) -> [String: Any]? {
        library.requests.last { $0.url?.path == "/admin/sources/add" }.flatMap { PortalFixture.body($0) }
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }
}
