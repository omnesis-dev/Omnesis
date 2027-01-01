// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// What Ask says about a model that does not answer, and about researchers at work.
@MainActor
final class DesktopAskNoticeTests: XCTestCase {
    private func model(_ name: String, _ provider: String, available: Bool = false, configured: Bool = true) -> ModelDisplay {
        ModelDisplay(providerId: "example", providerLabel: provider, modelName: name, available: available, configured: configured)
    }

    func testAChosenModelThatDoesNotAnswerIsNamed() {
        XCTAssertEqual(
            AskModelHeader.notResponding(model("fictional-chat", "Home server")),
            "fictional-chat from Home server isn’t responding."
        )
        XCTAssertEqual(AskModelHeader.notResponding(model("fictional-chat (GGUF)", "Local")), "fictional-chat isn’t responding.")
        XCTAssertEqual(AskModelHeader.notResponding(model("", "Home server")), "Home server isn’t responding.")
        XCTAssertNil(AskModelHeader.notResponding(model("fictional-chat", "Home server", available: true)))
        XCTAssertNil(AskModelHeader.notResponding(model("", "", configured: false)), "No model is chosen, so none is named")
    }

    func testAFinishedResearcherSaysSo() {
        XCTAssertEqual(AskResearch.status("running", documents: 2), "Reading 2 documents")
        XCTAssertEqual(AskResearch.status("complete", documents: 2), "Done · 2 documents")
        XCTAssertEqual(AskResearch.status("complete", documents: 1), "Done · 1 document")
        XCTAssertEqual(AskResearch.status("budget_exhausted", documents: 1), "Stopped at its limit")
        XCTAssertEqual([nil, "running", "complete", "budget_exhausted", "failed"].map(AskResearch.state), [
            .working, .working, .done, .stopped, .stopped,
        ])
    }

    /// While an answer is written, each step says what it works on in words, and what went wrong.
    func testAStepSaysWhatItWorksOn() throws {
        func call(_ tool: String, _ args: [String: Any] = [:], summary: String = "", result: AgentToolResult? = nil) -> AgentToolCall {
            AgentToolCall(
                toolCallId: "t1", tool: tool, args: JSONAny(value: args), argsSummary: summary, argsKnown: true, result: result
            )
        }
        XCTAssertEqual(AskActivityContent.title("weigh_the_options"), "Weigh the options", "A step only a newer library knows")
        XCTAssertEqual(AskActivityContent.title("search_documents"), AgentToolCards.label(for: "search_documents"))
        XCTAssertEqual(AskActivityContent.argument(call("query_sql", ["sql": "SELECT day\n  FROM steps"])), "SELECT day FROM steps")
        XCTAssertEqual(AskActivityContent.argument(call("other", ["question": "Who comes?"])), "Who comes?")
        XCTAssertEqual(AskActivityContent.argument(call("other", summary: "ferry times limit=20")), "ferry times")
        for nothing in ["3f2a9c1e-77b0-4d1a-9f00-12ab34cd56ef", "documentId_0123456789abcdef", #"{"limit":20}"#, "limit=20"] {
            XCTAssertEqual(AskActivityContent.argument(call("other", summary: nothing)), "", nothing)
        }
        let refused = try JSONDecoder().decode(AgentToolResult.self, from: Data(#"{"kind":"error","code":"failed","message":"No"}"#.utf8))
        XCTAssertTrue(AskActivityContent.failed(call("search_documents", result: refused)))
        XCTAssertFalse(AskActivityContent.failed(call("search_documents")))
    }

    func testRecallRollsReadPassagesAndSurveyTitlesInOnePassingStep() throws {
        let tool = "knowledge_recall"
        let first = DesktopGalleryAskAnswers.notes
        let second = DesktopGalleryAskAnswers.mail
        func lines(_ result: [String: Any]) throws -> [AskActivityLine] {
            let response = try JSONDecoder().decode(AgentToolResult.self, from: JSONSerialization.data(withJSONObject: result))
            let call = AgentToolCall(
                toolCallId: "recall", tool: tool, args: JSONAny(value: [:] as [String: Any]),
                argsSummary: "", argsKnown: true, result: response
            )
            return AskActivityContent.lines(call)
        }
        XCTAssertTrue(agentEphemeralTools.contains(tool))
        XCTAssertFalse(agentBatchTools.contains(tool))
        XCTAssertEqual(AskActivityContent.title(tool), "Recall context")
        XCTAssertEqual(AgentToolCards.symbol(for: tool), "brain")
        let items: [[String: Any]] = [
            ["kind": "document", "ref": first, "document": ["content": "\n  Travel stays flat next year.\nTraining moves to January."]],
            ["kind": "error", "code": "fetch_failed", "message": "Internal detail"],
            ["kind": "document", "ref": second, "document": ["content": "  "]],
        ]
        let batch = try lines(["kind": "document.batch", "items": items])
        XCTAssertEqual(batch.map(\.text), ["Travel stays flat next year.", "Q4 budget review"])
        XCTAssertEqual(batch.map(\.documentId), ["doc-4", "doc-7"])
        XCTAssertEqual(batch.map(\.sourceId), ["notes:local", "mail:maya"])
        let survey = try lines(DesktopGalleryAskAnswers.found("budget", [first, second]))
        XCTAssertEqual(survey.map(\.text), ["Planning meeting notes", "Q4 budget review"])
        XCTAssertEqual(try lines(["kind": "document.batch", "items": []]).map(\.text), ["No results"])
        XCTAssertEqual(try lines(["kind": "error", "code": "failed", "message": "Internal detail"]).map(\.text), ["Unavailable"])
    }

    /// The app a citation came from opens it when it is on this Mac, else its web address does.
    func testAnOriginalOpensWhereThisMacCanOpenIt() {
        let app = "notes://show?id=1", site = "https://notes.example.com/1"
        func url(_ app: String?, _ site: String?, opens: @escaping (URL) -> Bool) -> String? {
            DesktopOpenInSourceIcon.url(appUrl: app, sourceUrl: site, opens: opens)?.absoluteString
        }
        XCTAssertEqual(url(app, site) { _ in true }, app)
        XCTAssertEqual(url(app, site) { $0.scheme == "https" }, site)
        XCTAssertEqual(url(app, nil) { _ in false }, app)
        XCTAssertNil(url("file:///tmp/plan", nil) { _ in true })
    }

    /// A Deep Research report names its sources in one list; they stand among the sources with what else is cited.
    func testTheSourcesOfAReportStandInTheSourcesPane() {
        func ref(_ id: String, _ title: String) -> AgentDocRef {
            AgentDocRef(documentId: id, sourceType: "example-notes", sourceId: "example-notes:work", documentType: "note", title: title, ts: 0)
        }
        func citation(_ id: String, _ title: String) -> AgentCitation {
            AgentCitation(documentId: id, ref: ref(id, title), docNote: nil, entries: [])
        }
        let cited = AgentTrailAnnotations(byDoc: ["plan": AgentDocAnnotations(ref: ref("plan", "Spring plan"), note: "The dates", quotes: [])])
        let all = DesktopChatSourcesView.annotations(cited, citations: [citation("plan", "Another title"), citation("list", "Packing list")])
        XCTAssertEqual(all.byDoc["plan"]?.ref?.title, "Spring plan")
        XCTAssertEqual(all.byDoc["plan"]?.note, "The dates")
        XCTAssertEqual(all.byDoc["list"]?.ref?.title, "Packing list")
        XCTAssertEqual(all.byDoc.count, 2)
    }

    func testALibraryWithoutPeopleIsNotAskedWhoItsOwnerIs() {
        XCTAssertFalse(DesktopOwnerQuestion(state: .asking(candidate: nil)).asks(people: 0))
        XCTAssertTrue(DesktopOwnerQuestion(state: .asking(candidate: nil)).asks(people: 3))
        XCTAssertTrue(DesktopOwnerQuestion(state: .asking(candidate: "maya@example.com")).asks(people: 0))
    }
}
