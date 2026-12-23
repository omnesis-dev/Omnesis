// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

@MainActor
final class StandingInstructionsEditorTests: XCTestCase {
    private func file(_ content: String, _ version: String) -> String {
        #"{"exists":true,"content":"\#(content)","updatedAt":"\#(version)","maxBytes":64}"#
    }

    func testASaveLostToAnotherOneKeepsTheDraftAndReplacesTheNewVersionNext() async throws {
        let session = GatewaySettingsSession()
        session.replies = [
            "GET /admin/instructions": [.json(file("Old", "1")), .json(file("Theirs", "2"))],
            "PUT /admin/instructions": [.json(#"{"error":"changed"}"#, status: 409), .json(file("Mine", "3"))],
        ]
        let client = try session.client
        let editor = StandingInstructionsEditor()
        await editor.load(client)
        editor.text = "Mine"
        await editor.save(client)
        XCTAssertEqual(editor.text, "Mine")
        XCTAssertTrue(editor.conflicted)
        XCTAssertTrue(editor.canSave)
        XCTAssertFalse(editor.saved)
        await editor.save(client)
        XCTAssertEqual(session.last, #"PUT /admin/instructions {"content":"Mine","expectedUpdatedAt":"2"}"#)
        XCTAssertTrue(editor.saved)
        XCTAssertFalse(editor.conflicted)
        XCTAssertFalse(editor.dirty)
    }

    func testAReadKeepsADraftAndSaysTheFileChanged() async throws {
        let session = GatewaySettingsSession()
        session.replies = ["GET /admin/instructions": [.json(file("Old", "1")), .json(file("Theirs", "2"))]]
        let client = try session.client
        let editor = StandingInstructionsEditor()
        await editor.load(client)
        editor.text = "Mine"
        await editor.load(client)
        XCTAssertEqual(editor.text, "Mine")
        XCTAssertTrue(editor.conflicted)
        editor.discard()
        XCTAssertFalse(editor.dirty)
    }

    func testAFailedSaveKeepsTheDraft() async throws {
        let session = GatewaySettingsSession()
        session.replies = [
            "GET /admin/instructions": [.json(#"{"exists":false,"maxBytes":64}"#)],
            "PUT /admin/instructions": [.dropped],
        ]
        let client = try session.client
        let editor = StandingInstructionsEditor()
        await editor.load(client)
        XCTAssertFalse(editor.editable)
        editor.beginWriting()
        editor.text = "Short answers"
        await editor.save(client)
        XCTAssertNotNil(editor.failure)
        XCTAssertEqual(editor.text, "Short answers")
        XCTAssertTrue(editor.dirty)
        editor.text = String(repeating: "é", count: 33)
        XCTAssertTrue(editor.overLimit)
        XCTAssertFalse(editor.canSave)
    }

    func testAFileWhoseContentIsNotServedCannotBeOverwritten() async throws {
        let session = GatewaySettingsSession()
        session.replies = ["GET /admin/instructions": [.json(#"{"exists":true,"problem":"too-large","updatedAt":"1"}"#)]]
        let editor = StandingInstructionsEditor()
        try await editor.load(session.client)
        XCTAssertFalse(editor.editable)
        XCTAssertFalse(editor.canSave)
    }
}
