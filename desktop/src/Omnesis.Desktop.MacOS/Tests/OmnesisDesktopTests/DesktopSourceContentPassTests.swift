// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Reading only the pictures or the PDFs of a source again, from its page: the choice, how far it is, Stop, and a
/// second try of one that stopped early. The library is a fixture on this Mac.
@MainActor
final class DesktopSourceContentPassTests: XCTestCase {
    private static let id = "example-drive:maya"

    func testTheQuestionStartsOnlyWhatIsChosen() async throws {
        let library = try library(passes: "[]")
        let choices = [
            "Update what’s here", "Only pictures", "Only PDFs", "Delete and start over",
            "Reads PDFs in Example Drive again and adds the text that is missing.",
        ]
        try await DrawnPage.answer(
            page(library), library.store, "source-read-again", press: "source-settings-read-again",
            says: choices, answers: ["source-read-again-from-scratch", "source-read-again-cancel"]
        )
        XCTAssertEqual(posts(library), [], "Choosing starts nothing, and Cancel is there")
        try await DrawnPage.answer(
            page(library), library.store, "source-read-again-pdfs", press: "source-settings-read-again",
            says: ["Nothing is deleted."], answers: ["source-read-again-pdfs", "source-read-again-start"]
        ) { !self.posts(library).isEmpty }
        let sent = try XCTUnwrap(library.fixture.requests.last { $0.httpMethod == "POST" })
        XCTAssertEqual(sent.url?.path, "/admin/sources/\(Self.id)/resync")
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: XCTUnwrap(sent.httpBody)) as? NSDictionary,
            ["mode": "in-place", "content": "pdfs"] as NSDictionary
        )
    }

    func testWhatIsUnderWayIsShownAndStopped() async throws {
        let library = try library(passes: #"[{"content":"pdfs","state":"running","seen":4,"added":2,"failed":0}]"#)
        try await DrawnPage.draw(page(library), library.store, "source-content-pass-running") { view in
            try DesktopAccessibilityDriver.contains("4 checked, 2 added", in: view)
        }
        try await DrawnPage.press(page(library), library.store, "source-settings-reading-pdfs-stop") {
            self.posts(library) == ["/admin/sources/\(Self.id)/content-passes/pdfs/cancel"]
        }
    }

    func testOneThatStoppedEarlySaysWhyAndIsTriedAgain() async throws {
        let library = try library(passes: """
        [{"content":"pdfs","state":"failed","seen":4,"added":1,"failed":1,"reason":"The service stopped answering."}]
        """)
        try await DrawnPage.draw(page(library), library.store, "source-content-pass-failed") { view in
            try DesktopAccessibilityDriver.contains("It stopped before the end: The service stopped answering.", in: view)
                && DesktopAccessibilityDriver.contains("The PDFs already fetched are kept.", in: view)
        }
        try await DrawnPage.press(page(library), library.store, "source-settings-reading-pdfs-retry") {
            self.posts(library) == ["/admin/sources/\(Self.id)/resync"]
        }
    }

    func testASourceReadWholeHasNoStop() async throws {
        let library = try library(passes: #"[{"content":"pictures","state":"running","seen":40,"added":2,"failed":0,"whole":true}]"#)
        try await DrawnPage.draw(page(library), library.store, "source-content-pass-whole") { view in
            try DesktopAccessibilityDriver.contains("Reading everything again for pictures", in: view)
                && DesktopAccessibilityDriver.contains(PictureCopy.wholeSourceUnderWay, in: view)
                && (try? DesktopAccessibilityDriver.element("source-settings-reading-pictures-stop", in: view)) == nil
        }
    }

    func testAPressThatFailsSaysSoOnItsCard() async throws {
        let library = try library(passes: #"[{"content":"pdfs","state":"waiting","seen":0,"added":0,"failed":0}]"#, refuses: true)
        var pressed: ObjectIdentifier?
        try await DrawnPage.draw(page(library), library.store, "source-content-pass-problem") { view in
            if pressed != ObjectIdentifier(view),
               (try? DesktopAccessibilityDriver.press("source-settings-reading-pdfs-stop", in: view)) != nil {
                pressed = ObjectIdentifier(view)
            }
            return try DesktopAccessibilityDriver.contains("couldn’t do this for Example Drive", in: view)
        }
    }

    func testWithoutImageUnderstandingTheNativeQuestionOffersTheTwoWaysAndNoPassShows() async throws {
        let library = try library(
            passes: #"[{"content":"pdfs","state":"running","seen":4,"added":2,"failed":0}]"#, understands: false
        )
        try await DrawnPage.confirm(
            page(library), library.store, "source-read-again-plain", press: "source-settings-read-again",
            says: "Updating keeps everything and search keeps working."
        )
        XCTAssertEqual(posts(library), [])
        try await DrawnPage.confirm(
            page(library), library.store, "source-read-again-plain", press: "source-settings-read-again",
            says: "Updating keeps everything and search keeps working.", answer: "Update what’s here"
        ) { !self.posts(library).isEmpty }
        let sent = try XCTUnwrap(library.fixture.requests.last { $0.httpMethod == "POST" })
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: XCTUnwrap(sent.httpBody)) as? NSDictionary, ["mode": "in-place"] as NSDictionary
        )
        try await DrawnPage.draw(page(library), library.store, "source-content-pass-off") { view in
            (try? DesktopAccessibilityDriver.element("source-settings-read-again", in: view)) != nil
                && (try? DesktopAccessibilityDriver.element("source-settings-reading-pdfs", in: view)) == nil
        }
        XCTAssertEqual(DesktopSourceAction.resync(.everything(.inPlace)).workingLabel(imageUnderstanding: false), "Starting over…")
        XCTAssertEqual(DesktopSourceAction.resync(.everything(.inPlace)).workingLabel(imageUnderstanding: true), "Starting…")
        XCTAssertEqual(DesktopSourceAction.resync(.everything(.fromScratch)).workingLabel(imageUnderstanding: true), "Starting over…")
    }

    // MARK: Fixture

    private struct Library {
        let fixture: PortalFixture
        let store: DesktopStore
        let source: DesktopSource
    }

    private func page(_ library: Library) throws -> DesktopSourceSettingsView {
        try DesktopSourceSettingsView(flow: DesktopSourceSettingsFlow(
            source: library.source, descriptor: nil, api: XCTUnwrap(library.store.api)
        ))
    }

    private func posts(_ library: Library) -> [String] {
        library.fixture.requests.filter { $0.httpMethod == "POST" }.compactMap { $0.url?.path }.filter { $0 != "/documents/bulk" }
    }

    /// Its session is never invalidated: a page may still be asking when its test ends.
    private func library(passes: String, refuses: Bool = false, understands: Bool = true) throws -> Library {
        let source = """
        {"id":"\(Self.id)","type":"example-drive","accountId":"maya","enabled":true,"deviceId":"d1","config":{},"createdAt":1,"updatedAt":1,
         "resyncModes":["in-place","from-scratch"],"hasSettings":false,"contentPasses":\(passes),
         "resyncContents":[{"content":"pictures","narrow":true},{"content":"pdfs","narrow":true}]}
        """
        let fixture = try PortalFixture { request in
            let path = request.url?.path ?? ""
            if request.httpMethod == "POST",
               path.hasSuffix("/resync") || path.hasSuffix("/cancel") { return refuses ? .status(500) : .json("{}") }
            switch path {
            case "/admin/sources": return .json(#"{"items":[\#(source)],"pageInfo":{"hasMore":false,"limit":50}}"#)
            case "/admin/sources/\(Self.id)/settings", "/admin/sources/\(Self.id)": return .json(
                    #"{"source":\#(source),"revision":"\#(String(repeating: "a", count: 64))"}"#
                )
            default: return .json(#"{"items":[]}"#)
            }
        }
        let store = DesktopStore.preview()
        store.api = fixture.api
        store.approvals.features.imageUnderstanding = understands
        let decoded = try JSONDecoder().decode(DesktopSource.self, from: Data(source.utf8))
        store.sources = [decoded]
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data("""
        [{"id":"example-drive","name":"Example Drive","description":"Invented","hasAuthFlow":false,"hasDiscover":false}]
        """.utf8))
        return Library(fixture: fixture, store: store, source: decoded)
    }
}
