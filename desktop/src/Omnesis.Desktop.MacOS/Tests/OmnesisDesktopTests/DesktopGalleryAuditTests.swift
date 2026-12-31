// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of Audit: what assistants asked, read and watched, and what left the library.
@MainActor
final class DesktopGalleryAuditTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private static let agent =
        #"{"displayName":"Desk helper (desk-helper)","narrativeName":"Desk helper","clientName":"claude-code","source":"principal"}"#
    private static let exchanges = "GET /admin/privacy/exchanges"
    private static let conversation = "/admin/privacy/conversations/c1"
    private static let sessions = "GET /admin/privacy/direct/sessions"

    // MARK: What was recorded

    private static func citation(_ id: String, _ title: String, link: String? = nil) -> String {
        #"{"documentId":"\#(id)","sourceType":"notes","title":"\#(title)","sourceUrl":\#(link.map { "\"\($0)\"" } ?? "null")}"#
    }

    private static func exchange(_ outcome: String) -> String {
        let (running, shared) = (outcome == "checking", outcome == "shared_with_reductions")
        let status = running ? "running" : shared ? "released_with_reductions" : "denied"
        let start = #"""
        "taskId":"t1","conversationId":"c1","workflowId":"trip","externalAgent":\#(
            agent
        ),"workflow":{"name":"Trip","purpose":"Plan the trip"},
        "question":"When does the ferry leave?","status":"\#(status)","outcome":"\#(outcome)","createdAt":\#(Access.millis(-900))
        """#
        guard !running else { return "{\(start),\"reductions\":[]}" }
        let plan = citation("d1", "Trip plan", link: "https://notes.example.com/1")
        let ending = shared
            ? #"""
            "sharedAt":\#(Access.millis(-891)),"sharedAnswer":"At noon.","sharedCitations":[\#(citation("d1", "Trip plan"))],
            "reductions":["The pier"]
            """#
            : #""reductions":[],"denialReason":"privacy_policy""#
        return #"""
        {\#(start),"draftAnswer":"At noon, from pier 4.","draftCitations":[\#(plan),\#(citation("d2", "Packing list"))],\#(ending),
         "review":{"rationale":"\#(shared ? "The pier is not needed." : "Your policy keeps travel plans private.")",
           "policyFamilyId":"balanced","policyFamilyName":"Balanced","findings":[{"category":"location","detailLevel":"exact",
             "subject":"user","disposition":"\#(shared ? "reduce" : "deny")","description":"Where the ferry leaves"}]},
         "agentTraces":[{"attempt":1,"provider":"example","model":"model-one","sessionId":"trace-1","createdAt":\#(Access.millis(-899)),
           "messages":[{"role":"user","parts":[{"kind":"text","text":"When does the ferry leave?"}]},
             {"role":"assistant","parts":[{"kind":"tool_use","toolCallId":"u1","tool":"search_many","args":{"q":"ferry"}}]},
             {"role":"user","parts":[{"kind":"tool_result","toolCallId":"u1","result":"timetable"}]}]}]}
        """#
    }

    private static func events(_ outcome: String) -> PortalFixture.Reply {
        func event(_ kind: String, _ seconds: Double, _ title: String, _ more: String = "") -> String {
            #"""
            {"id":"e-\#(kind)","taskId":"t1","conversationId":"c1","workflowId":"trip","sequence":\#(Int(seconds)),"kind":"\#(kind)",
             "createdAt":\#(Access.millis(-900 + seconds)),"display":{"title":"\#(title)"\#(more)}}
            """#
        }
        var events = [event("external_request", 0, "Desk helper asked")]
        if outcome != "checking" {
            events.append(event("candidate_generated", 2, "Omnesis wrote an answer", #","provider":"example","model":"model-one""#))
            events.append(event("privacy_review", 4, "Privacy check", #","provider":"example","model":"checker""#))
        }
        if outcome == "shared_with_reductions" {
            events += [event("released", 6, "Answer released"), event("egress", 9, "Desk helper received the answer")]
        }
        return .json(#"{"events":[\#(events.joined(separator: ","))]}"#)
    }

    // MARK: The attempt that runs

    private static let live = "GET /admin/privacy/answers/t1/live/events"
    private static let nothingYet =
        #"{"taskId":"t1","state":"running","startedAt":\#(Access.millis(-20)),"messages":[],"omittedParts":0}"#

    private static func sent(_ event: String, _ data: String) -> String {
        "event: \(event)\ndata: \(data)\n\n"
    }

    /// One search is done, and a document is being read.
    private static let working = sent("snapshot", nothingYet)
        + sent("begin", #"{"provider":"example","model":"model-one"}"#)
        + sent(
            "messages",
            #"{"from":0,"omittedParts":0,"messages":["#
                + #"{"role":"user","parts":[{"kind":"text","text":"When does the ferry leave?"}]},"#
                + #"{"role":"assistant","parts":[{"kind":"tool_use","toolCallId":"u1","tool":"search_many","args":{"q":"ferry"}}]},"#
                + #"{"role":"user","parts":[{"kind":"tool_result","toolCallId":"u1","result":"timetable"}]},"#
                + #"{"role":"assistant","parts":[{"kind":"text","text":"The timetable was sent by mail."},"#
                + #"{"kind":"tool_use","toolCallId":"u2","tool":"fetch_document","args":{"id":"d1"}}]}]}"#
        )

    private static func answers(_ outcome: String = "shared_with_reductions") -> Access.Answers {
        let session = #"""
        {"id":"s1","ownerId":"owner","principalId":"p2","principalName":"Shell helper","credentialId":"k2","grantId":"g2","explicitKey":null,
         "heuristicKey":"h","createdAt":\#(Access.millis(-960)),"lastEventAt":\#(Access.millis(-930)),"eventCount":2,"clientName":"codex"}
        """#
        let review = #"""
        {"id":"w1","subscriptionId":"sub-1","workflowHandle":"ferries","integration":\#(agent),"status":"denied",
         "interpretedCondition":{"summary":"A ferry is cancelled","pushDetail":"existence"},"revisionId":"r1","revision":1,
         "createdAt":\#(Access.millis(-990)),"expiresAt":\#(Access.millis(-900)),"resolvedAt":\#(Access.millis(-990)),"resolvedBy":"policy"}
        """#
        let activity = #"""
        {"id":"9","at":\#(Access
            .millis(-1020)),"kind":"call","connection":{"externalAgent":\#(agent)},"method":"delete_watch","outcome":"ok"}
        """#
        return [
            exchanges: .json(#"{"exchanges":[\#(exchange(outcome))],"nextCursor":null}"#),
            "GET " + conversation + "/exchanges": .json(#"{"exchanges":[\#(exchange(outcome))]}"#),
            "GET " + conversation + "/events": events(outcome),
            sessions: .json(#"{"sessions":[\#(session)]}"#),
            "GET /admin/privacy/subscription-approvals": .json(#"{"approvals":[\#(review)],"nextCursor":null}"#),
            "GET /admin/watch/agents/activity": .json(#"{"items":[\#(activity)],"pageInfo":{"hasMore":false}}"#),
        ].merging(directCalls) { $1 }
    }

    private static var directCalls: Access.Answers {
        func call(_ id: String, _ sequence: Int, _ outcome: String, _ payload: String? = nil) -> String {
            #"""
            {"id":"\#(id)","sequence":\#(sequence),"sessionId":"s1","tool":"search_documents","outcome":"\#(outcome)","requestId":"q-\#(
                id
            )",
             "display":{"title":"Direct search_documents","text":"Raw corpus read finished with outcome \#(outcome)."},
             "payloadTruncated":false,"payloadBytes":120,"originalPayloadBytes":120,
             "createdAt":\#(Access.millis(Double(sequence) - 940))\#(payload.map { ",\"payload\":" + $0 } ?? "")}
            """#
        }
        let found = #"""
        {"args":{"query":"ferry"},"result":{"kind":"search.results","results":[{"documentId":"d1","title":"Trip plan"},
          {"documentId":"d2","title":"Packing list"}]}}
        """#
        let path = "GET /admin/privacy/direct/"
        return [
            path + "sessions/s1/events": .json(
                #"{"events":[\#(call("k2", 2, "refused")),\#(call("k1", 1, "ok"))]}"#
            ),
            path + "events/k1": .json(#"{"event":\#(call("k1", 1, "ok", found))}"#),
            path + "events/k2": .json(
                #"{"event":\#(call("k2", 2, "refused", #"{"args":{"query":"tides"},"outcome":"refused"}"#))}"#
            ),
        ]
    }

    private func photograph(
        _ name: String, _ answers: Access.Answers? = nil, prepare: @escaping (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Access.photograph("audit-" + name, answers ?? Self.answers(), at: .audit) { store in
            store.approvals.features.watches = true
        } prepare: { page, _ in try await prepare(page) }
    }

    // MARK: The timeline

    func testTheTimeline() async throws {
        try await photograph("all") { page in
            try await page.shows("When does the ferry leave?")
            try await page.shows("Shell helper read your library")
        }
        let nothing: Access.Answers = [
            Self.exchanges: .json(#"{"exchanges":[],"nextCursor":null}"#), Self.sessions: .json(#"{"sessions":[]}"#),
            "GET /admin/privacy/subscription-approvals": .json(#"{"approvals":[],"nextCursor":null}"#),
            "GET /admin/watch/agents/activity": .json(#"{"items":[],"pageInfo":{"hasMore":false}}"#),
        ]
        try await photograph("none", nothing) { page in
            try await page.shows("No activity recorded")
        }
        try await photograph("no-match") { page in
            try await page.press(titled: "Answers")
            try await page.press(titled: "Waiting")
            try await page.shows("No matching activity loaded")
        }
        var failing = Self.answers()
        failing[Self.exchanges] = .status(500)
        try await photograph("failed", failing) { page in
            try await page.shows("Your answers could not be read.")
        }
        var unchecked = Self.answers()
        unchecked["GET /admin/privacy/reviewer-health"] = .json(
            #"{"status":"attention","recentOperationalFailureCount":3,"lastFailureAt":\#(Access.millis(-300))}"#
        )
        try await photograph("unchecked", unchecked) { page in
            try await page.shows(id: "audit-reviewer-trouble")
            try await page.shows("When does the ferry leave?")
        }
    }

    // MARK: One question

    private func open(_ page: DesktopGalleryPage) async throws {
        try await page.press("audit-exchange-t1")
        try await page.shows(id: "audit-question")
    }

    func testOneQuestion() async throws {
        try await photograph("question") { page in
            try await self.open(page)
            try await page.reveal("audit-shared-answer")
        }
        try await photograph("question-record") { page in
            try await self.open(page)
            try await page.reveal("audit-attempt-1")
            try await page.press(titled: "Search")
            try await page.shows("timetable")
        }
        try await photograph("question-not-shared", Self.answers("not_shared")) { page in
            try await self.open(page)
            try await page.reveal(text: "Your policy keeps travel plans private.")
        }
        try await photograph("question-running", Self.answers("checking")) { page in
            try await self.open(page)
        }
        try await photograph("question-live", Self.answers("checking").merging([Self.live: .events(Self.working)]) { $1 }) { page in
            try await self.open(page)
            try await page.reveal("audit-attempt-1")
            try await page.shows("Running")
            try await page.shows("The timetable was sent by mail.")
            try await page.shows("Open document")
            try await page.hides("fetch_document")
        }
        try await photograph("question-live-waiting", Self.answers("checking").merging([
            Self.live: .events(Self.sent("snapshot", Self.nothingYet)),
        ]) { $1 }) { page in
            try await self.open(page)
            try await page.shows("Waiting for the first step.")
        }
        try await photograph("question-delete") { page in
            try await self.open(page)
            try await page.choose("Delete Conversation…", from: "audit-actions")
            try await page.shows("Delete this conversation from Audit?")
        }
    }

    func testADirectSession() async throws {
        try await photograph("direct") { page in
            try await page.press("audit-direct-s1")
            try await page.shows(id: "direct-call-k2")
            try await page.shows("without a privacy check")
            try await page.hides("search_documents")
            try await page.hides("Raw corpus read")
        }
    }
}
