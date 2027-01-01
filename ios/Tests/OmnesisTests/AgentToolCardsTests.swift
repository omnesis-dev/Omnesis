// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class AgentToolCardsTests: XCTestCase {
    /// The fixture the gateway generates from `AGENT_TOOL_CARDS`, from the
    /// copy that ships beside this test (the native dispatcher rsyncs `ios/`
    /// alone).
    private func fixture() throws -> [String: [String: Any]] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures")
            .appendingPathComponent("agent-tool-cards.json")
        let data = try XCTUnwrap(
            FileManager.default.contents(atPath: file.path),
            "missing \(file.path) — run `npm run wire-fixtures`"
        )
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: [String: Any]])
    }

    func testTableIsTheOneEveryClientFollows() throws {
        let expected = try fixture()
        XCTAssertEqual(Set(AgentToolCards.table.keys), Set(expected.keys))
        for (tool, entry) in expected {
            let card = try XCTUnwrap(AgentToolCards.table[tool], tool)
            XCTAssertEqual(card.presentation.rawValue, entry["presentation"] as? String, tool)
            XCTAssertEqual(card.label, entry["label"] as? String, tool)
            XCTAssertEqual(card.icon, entry["icon"] as? String, tool)
            XCTAssertEqual(card.scrollsContent, (entry["scrollsContent"] as? Bool) ?? false, tool)
            if let icon = card.icon {
                XCTAssertNotNil(AgentToolCards.symbols[icon], "no symbol for \(icon)")
            }
        }
    }

    func testDismissesExactlyTheEphemeralCards() throws {
        for (tool, entry) in try fixture() {
            let presentation = entry["presentation"] as? String
            XCTAssertEqual(
                agentEphemeralTools.contains(tool),
                presentation == "ephemeral" || presentation == "subagent",
                tool
            )
            XCTAssertEqual(AgentToolCards.silentTools.contains(tool), presentation == "silent", tool)
        }
    }

    func testWikiReadUsesTheWikiGlyph() {
        XCTAssertEqual(AgentToolCards.label(for: "knowledge_fetch"), "Read wiki page")
        XCTAssertEqual(AgentToolCards.symbol(for: "knowledge_fetch"), "book.pages")
    }

    func testRecallUsesOneRollingBrainCard() {
        let tool = "knowledge_recall"
        XCTAssertEqual(AgentToolCards.label(for: tool), "Recall context")
        XCTAssertEqual(AgentToolCards.symbol(for: tool), "brain")
        XCTAssertEqual(AgentToolCards.card(for: tool)?.scrollsContent, true)
        XCTAssertTrue(agentEphemeralTools.contains(tool))
        XCTAssertFalse(agentBatchTools.contains(tool))
    }

    func testRecallRollsOpenedBodiesInOrderWithoutErrorsOrUnopenedLeads() throws {
        let data = Data(#"""
        {"kind":"document.batch","items":[
          {"kind":"document","ref":{"documentId":"a","sourceType":"notes","sourceId":"notes","title":"Kites"},
           "document":{"content":" \n  Blue needs a spar.  \nCheck the tail."}},
          {"kind":"error","code":"fetch_failed","message":"Internal details"},
          {"kind":"document","ref":{"documentId":"b","sourceType":"notes","sourceId":"notes","title":"Supplies"},
           "document":{"content":"\n\t"}},
          {"kind":"document","ref":{"documentId":"c","sourceType":"notes","sourceId":"notes","snippet":"Spare string"},
           "document":{}}
        ],"unopened":[{"documentId":"unread","sourceId":"notes","sourceType":"notes","title":"Only a lead"}]}
        """#.utf8)
        let result = try JSONDecoder().decode(AgentToolResult.self, from: data)
        let rows = agentRecallRows(result)
        XCTAssertEqual(rows.compactMap { $0.ref?.documentId }, ["a", "b", "c"])
        XCTAssertEqual(rows.map(\.text), ["Blue needs a spar.", "Supplies", "Spare string"])
    }

    func testRecallSurveyShowsBoundedTitlesAndSnippets() {
        let hits = (0 ..< 14).map { index in
            AgentDocRef(
                documentId: "hit-\(index)",
                sourceType: "notes",
                sourceId: "notes",
                title: index == 0 ? "Kite inventory" : " ",
                snippet: String(repeating: "x", count: 300)
            )
        }
        let result = AgentToolResult.searchResults(query: "Kites", durationMs: 3, candidates: hits.count, results: hits)
        let rows = agentRecallRows(result)
        XCTAssertEqual(rows.compactMap(\.ref), Array(hits.prefix(12)))
        XCTAssertEqual(rows.first?.text, "Kite inventory")
        XCTAssertEqual(rows.last?.text, String(repeating: "x", count: 200))
    }

    func testRecallPendingEmptyAndFailedResultsNeverExposeToolPayloads() {
        XCTAssertTrue(agentRecallRows(nil).isEmpty)
        let survey = AgentToolResult.searchResults(query: "Kites", durationMs: 3, candidates: 0, results: [])
        for result in [survey, .documentBatch(items: [])] {
            XCTAssertEqual(agentRecallRows(result), [.init(ref: nil, text: String(localized: "No results"))])
        }
        let error = AgentToolResult.error(code: "fetch_failed", message: "Internal details")
        let unknown = AgentToolResult.unknown(kind: "future", raw: JSONAny(value: ["private": "value"]))
        for result in [error, .documentBatch(items: [error]), unknown] {
            XCTAssertEqual(agentRecallRows(result), [.init(ref: nil, text: String(localized: "Unavailable"))])
        }
    }

    func testDocumentAndPersonMemoryActionsStayDistinct() {
        for (document, person, verb) in [
            ("annotate_durable", "annotate_person", "Remember"),
            ("annotation_revise", "person_annotation_revise", "Update"),
            ("annotation_retract", "person_annotation_retract", "Forget"),
            ("annotation_supersede", "person_annotation_supersede", "Replace"),
        ] {
            let suffix = verb == "Remember" ? "" : " memory"
            XCTAssertEqual(AgentToolCards.label(for: document), "\(verb) document\(suffix)")
            XCTAssertEqual(AgentToolCards.label(for: person), "\(verb) person\(suffix)")
        }
    }

    func testRenamedDateToolsKeepTheirCard() {
        for (temporal, timeIndex, label) in [
            ("temporal_query", "time_index_query", "Check dates"),
            ("temporal_annotation_add", "time_index_add", "Add date note"),
            ("temporal_annotation_update", "time_index_update", "Update date note"),
            ("temporal_annotation_delete", "time_index_delete", "Remove date note"),
        ] {
            XCTAssertEqual(AgentToolCards.label(for: temporal), label)
            XCTAssertEqual(AgentToolCards.label(for: timeIndex), label)
            XCTAssertTrue(agentEphemeralTools.contains(timeIndex))
        }
    }

    func testUnknownToolKeepsItsNameAndAGenericGlyph() {
        XCTAssertEqual(AgentToolCards.label(for: "annotation_future_action"), "annotation_future_action")
        XCTAssertEqual(AgentToolCards.label(for: ""), "")
        XCTAssertEqual(AgentToolCards.symbol(for: "annotation_future_action"), "wrench.and.screwdriver")
    }

    func testAWikiReadIsTheFirstDocumentOfItsBatch() throws {
        let data = Data("""
        {"kind":"document.batch","items":[{"kind":"error","code":"not_found","message":"gone"},
        {"kind":"document","ref":{"documentId":"wiki-doc","sourceType":"brain-knowledge",
        "sourceId":"brain-knowledge","title":"Pottery workshop"},"document":{"title":"Pottery workshop","content":"Opens at nine."}}]}
        """.utf8)
        let result = try JSONDecoder().decode(AgentToolResult.self, from: data)
        let read = try XCTUnwrap(agentDocumentRead(result))
        XCTAssertEqual(read.ref.title, "Pottery workshop")
        XCTAssertEqual(read.content, "Opens at nine.")
        XCTAssertNil(agentDocumentRead(nil))
    }
}
