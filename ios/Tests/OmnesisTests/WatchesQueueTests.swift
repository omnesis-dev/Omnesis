// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The Watches list's decisions and compiles: the approval signal on the
/// "watches" topic, the list joined from watches, pending requests and
/// compiling requests, the foreground prompt's queue of watch decisions, the
/// already-decided sentence, and the live compile transcript.
final class WatchesQueueTests: XCTestCase {
    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private let agent = PrivacyExternalAgent(displayName: "Atlas", source: .token)

    // MARK: - Fixtures (invented)

    private func approval(
        _ id: String,
        subscription: String,
        status: String = "pending",
        createdAt: Int64 = 100
    )
        -> PrivacySubscriptionApprovalSummary {
        PrivacySubscriptionApprovalSummary(
            id: id,
            subscriptionId: subscription,
            workflowHandle: "workflow-\(id)",
            integration: agent,
            status: status,
            interpretedCondition: PrivacyInterpretedCondition(summary: "An invented condition for \(id)"),
            revisionId: "revision-\(id)",
            revision: 1,
            createdAt: createdAt,
            expiresAt: createdAt + 1000,
            resolvedAt: status == "pending" ? nil : createdAt + 10
        )
    }

    private func watch(
        _ id: String,
        status: String = "active",
        firings: Int = 0,
        request: String? = nil,
        subscription: String? = nil,
        disclosureStatus: String = "active",
        change: Bool = false,
        pendingApprovalId: String? = nil
    )
        -> WatchRecord {
        WatchRecord(
            id: id,
            name: "\(id)-slug",
            status: status,
            firings: firings,
            note: nil,
            request: request,
            disclosure: subscription.map {
                WatchDisclosure(authoredBy: "integration", subscriptionId: $0, status: disclosureStatus)
            },
            instructionsChange: change
                ? WatchInstructionsChangeRef(id: "change-\(id)", requestedAt: "2026-12-01T09:00:00.000Z")
                : nil,
            pendingApprovalId: pendingApprovalId
        )
    }

    private func compiling(_ id: String, status: String = "compiling") -> WatchAgentRequest {
        WatchAgentRequest(id: id, watchId: "w-\(id)", status: status, condition: "Invented request \(id)", startedAt: 1000)
    }

    // MARK: - The approval signal

    func testApprovalSignalAcceptsWatchesTopic() {
        var parser = PrivacyApprovalSignalParser()
        let frame = "event: changed\ndata: {\"topic\":\"watches\"}\n\n"
        XCTAssertEqual(frame.components(separatedBy: "\n").filter { parser.consume(line: $0) }.count, 1)
        let other = "event: changed\ndata: {\"topic\":\"devices\"}\n\n"
        XCTAssertFalse(other.components(separatedBy: "\n").contains { parser.consume(line: $0) })
    }

    // MARK: - The list

    func testListJoinsPendingCompilingAndRunning() {
        let byId = watch("w-by-id", request: "Tell me when a parcel arrives", pendingApprovalId: "approval-b")
        let bySubscription = watch("w-by-sub", subscription: "sub-a", disclosureStatus: "pending_approval")
        let orphanPending = watch("w-orphan", subscription: "sub-z", disclosureStatus: "pending_approval")
        let changed = watch("w-changed", firings: 3, change: true)
        let retiredChange = watch("w-retired", status: "retired", change: true)
        let running = watch("w-running", firings: 1)
        let sections = watchesListSections(
            watches: [running, byId, retiredChange, changed, orphanPending, bySubscription],
            pendingApprovals: [
                approval("approval-a", subscription: "sub-a"),
                approval("approval-b", subscription: "sub-b"),
                approval("approval-unmatched", subscription: "sub-none"),
                approval("approval-done", subscription: "sub-done", status: "approved"),
            ],
            requests: [compiling("one"), compiling("refused", status: "refused"), compiling("two")]
        )

        XCTAssertEqual(sections.needsApproval.map(\.id), [
            "approval:approval-a",
            "approval:approval-b",
            "approval:approval-unmatched",
            "pending:w-orphan",
            "change:w-changed",
        ])
        XCTAssertEqual(sections.needsApproval[0].watch?.id, "w-by-sub")
        XCTAssertEqual(sections.needsApproval[1].watch?.id, "w-by-id")
        XCTAssertNil(sections.needsApproval[2].watch)
        XCTAssertNil(sections.needsApproval[3].approvalId)
        XCTAssertNil(sections.needsApproval[4].approvalId)
        XCTAssertEqual(sections.compiling.map(\.id), ["one", "two"])
        XCTAssertEqual(sections.notCompiled.map(\.id), ["refused"])
        XCTAssertEqual(Set(sections.watches.map(\.id)), ["w-running", "w-retired"])
        XCTAssertEqual(pendingApprovalId(forWatch: "w-by-id", in: sections), "approval-b")
        XCTAssertNil(pendingApprovalId(forWatch: "w-running", in: sections))
        XCTAssertFalse(sections.isEmpty)
    }

    func testListWithoutApprovalsOrRequestsIsTheWatches() {
        let sections = watchesListSections(
            watches: [watch("w-one"), watch("w-two")],
            pendingApprovals: [],
            requests: []
        )
        XCTAssertTrue(sections.needsApproval.isEmpty)
        XCTAssertTrue(sections.compiling.isEmpty)
        XCTAssertEqual(sections.watches.count, 2)
        XCTAssertTrue(WatchesListSections().isEmpty)
    }

    func testWatchTitlePrefersLabelThenRequest() {
        let named = watch("w-plain", firings: 1)
        XCTAssertEqual(watchDisplayTitle(named), "w-plain-slug")
        XCTAssertEqual(watchNameAndFirings(named), "1 firing")
        let asked = watch("w-asked", firings: 4, request: "  Tell me when the invented report lands  ")
        XCTAssertEqual(watchDisplayTitle(asked), "Tell me when the invented report lands")
        XCTAssertEqual(watchNameAndFirings(asked), "w-asked-slug · 4 firings")
        let labelled = WatchRecord(
            id: "w-labelled",
            name: "labelled-slug",
            status: "active",
            firings: 0,
            note: nil,
            request: "Tell me when the invented report lands",
            label: " Report watch "
        )
        XCTAssertEqual(watchDisplayTitle(labelled), "Report watch")
        let blankLabel = WatchRecord(
            id: "w-blank",
            name: "blank-slug",
            status: "active",
            firings: 0,
            note: nil,
            request: nil,
            label: "  "
        )
        XCTAssertEqual(watchDisplayTitle(blankLabel), "blank-slug")
    }

    func testWatchLabelIsOptionalOnTheWire() throws {
        struct Wrap: Decodable { let watches: [WatchRecord] }
        let json = #"""
        {"watches":[
          {"id":"w-1","name":"one","status":"active","firings":0,"label":"Parcel watch"},
          {"id":"w-2","name":"two","status":"active","firings":0,"label":null},
          {"id":"w-3","name":"three","status":"active","firings":0}
        ]}
        """#
        let watches = try JSONDecoder().decode(Wrap.self, from: Data(json.utf8)).watches
        XCTAssertEqual(watches.map(\.label), ["Parcel watch", nil, nil])
    }

    // MARK: - The foreground prompt's queue

    func testOffersQueueAnswersThenWatchRequestsOldestFirstThenChanges() {
        let answer = PrivacyApprovalSummary(
            id: "answer-1",
            taskId: "task-example",
            workflowId: "workflow-example",
            conversationId: "conversation-example",
            workflowName: "Example review",
            status: .pending,
            createdAt: 100,
            expiresAt: 200,
            resolvedAt: nil
        )
        let requests = [
            approval("request-new", subscription: "sub-new", createdAt: 300),
            approval("request-old", subscription: "sub-old", createdAt: 200),
            approval("request-decided", subscription: "sub-decided", status: "denied", createdAt: 100),
        ]
        var offers = PrivacyApprovalOffers()
        var shown: [PrivacyApprovalOffer] = []
        while let offer = offers.next(answers: [answer], watchRequests: requests, instructionChangeWatchIds: ["w-a", "w-b"]) {
            shown.append(offer)
            offers.offered.insert(offer.key)
        }
        XCTAssertEqual(shown, [
            .answer(id: "answer-1"),
            .watchRequest(id: "request-old"),
            .watchRequest(id: "request-new"),
            .instructionChange(watchId: "w-a"),
            .instructionChange(watchId: "w-b"),
        ])
        XCTAssertEqual(PrivacyApprovalOffer.instructionChange(watchId: "w-a").key, "watch-instructions:w-a")

        offers.beginForeground(visibleApprovalId: "request-old")
        XCTAssertEqual(
            offers.next(answers: [], watchRequests: requests, instructionChangeWatchIds: []),
            .watchRequest(id: "request-new")
        )
    }

    // MARK: - The already-decided sentence

    func testDecidedSentenceNamesWhatAndWho() {
        XCTAssertEqual(
            watchApprovalDecidedSentence(detail(status: "approved", by: .owner)),
            "You approved this watch request."
        )
        XCTAssertEqual(
            watchApprovalDecidedSentence(detail(status: "denied", by: .operator)),
            "You denied this watch request."
        )
        XCTAssertEqual(
            watchApprovalDecidedSentence(detail(status: "approved", by: .policy)),
            "Your privacy policy approved this watch request."
        )
        XCTAssertEqual(
            watchApprovalDecidedSentence(detail(status: "expired", by: nil)),
            "This watch request expired before you decided."
        )
        XCTAssertNil(watchApprovalDecidedSentence(detail(status: "approved", by: nil)))
        XCTAssertNil(watchApprovalDecidedSentence(detail(status: "pending", by: nil)))
    }

    private func detail(status: String, by resolver: PrivacySubscriptionResolver?) -> PrivacySubscriptionApprovalDetail {
        let interpretation = PrivacyInterpretedCondition(summary: "An invented update asks for a decision.")
        return PrivacySubscriptionApprovalDetail(
            id: "approval-example",
            subscriptionId: "subscription-example",
            workflowHandle: "workflow-example",
            integration: agent,
            status: status,
            interpretedCondition: interpretation,
            interpretation: interpretation,
            workflowId: "workflow-example",
            integrationDeviceId: nil,
            integrationDevice: nil,
            workflow: PrivacySubscriptionWorkflow(id: "workflow-example", name: "Invented review", purpose: "Review."),
            revisionId: "revision-example",
            revision: 1,
            createdAt: 100,
            expiresAt: 200,
            resolvedAt: status == "pending" ? nil : 150,
            condition: PrivacySubscriptionCondition(description: "An invented update asks for a decision."),
            reaction: PrivacySubscriptionReaction(instruction: "Prepare an invented checklist."),
            categories: ["documents"],
            policyRevision: "policy-example",
            resolvedBy: resolver
        )
    }

    // MARK: - Compiling requests

    func testAgentRequestDecodesLenientlyAndDescribesItsWait() throws {
        let json = #"""
        {"requests":[
          {"id":"r-1","watchId":"w-1","status":"compiling","condition":"Tell me about invented parcels",
           "startedAt":1000,"queuedAhead":2,"externalAgent":"not-an-object"},
          {"id":"r-2","status":"refused"}
        ]}
        """#
        struct Wrap: Decodable { let requests: [WatchAgentRequest] }
        let requests = try JSONDecoder().decode(Wrap.self, from: Data(json.utf8)).requests
        XCTAssertEqual(requests.map(\.id), ["r-1", "r-2"])
        XCTAssertEqual(requests[0].queuedAhead, 2)
        XCTAssertNil(requests[0].externalAgent)
        XCTAssertTrue(requests[0].isCompiling)
        XCTAssertFalse(requests[1].isCompiling)
        XCTAssertEqual(requests[1].condition, "")
        XCTAssertEqual(watchRequestTitle(requests[1]), "A watch request")
        XCTAssertEqual(watchRequestTitle(requests[0]), "Tell me about invented parcels")

        let now = Date(timeIntervalSince1970: 100)
        XCTAssertEqual(watchCompilingDetail(requests[0], now: now), "Queued · 2 ahead")
        let next = WatchAgentRequest(id: "n", status: "compiling", condition: "", startedAt: nil, queuedAhead: 0)
        XCTAssertEqual(watchCompilingDetail(next, now: now), "Queued · next")
        let running = WatchAgentRequest(id: "s", status: "compiling", condition: "", startedAt: 100_000 - 47000)
        XCTAssertEqual(watchCompilingDetail(running, now: now), "Compiling for 47 s")
        let long = WatchAgentRequest(id: "l", status: "compiling", condition: "", startedAt: 100_000 - 125_000)
        XCTAssertEqual(watchCompilingDetail(long, now: now), "Compiling for 2 min 5 s")
        XCTAssertNil(watchCompilingDetail(WatchAgentRequest(id: "u", status: "compiling", condition: "", startedAt: nil), now: now))
        XCTAssertEqual(watchCompileQueuedLine(0), "Waiting for a free compile slot · next")
        XCTAssertEqual(watchCompileQueuedLine(3), "Waiting for a free compile slot · 3 ahead")
    }

    func testRequestsThatEndedWithoutAWatchSayWhy() throws {
        let json = #"""
        {"requests":[
          {"id":"run-1","status":"refused","condition":"Invented weather alert","startedAt":1,"finishedAt":2,
           "compileRunId":"run-1","reasons":["  Nothing publishes weather.  "],
           "refusals":[{"code":"unsupported_condition","sentence":"Not supported."}]},
          {"id":"run-2","status":"refused","condition":"Invented alert","startedAt":1,
           "refusals":[{"code":"unsupported_condition","sentence":"Not supported."},{"code":"x"}]},
          {"id":"run-3","status":"failed","condition":"Invented invoice","startedAt":1,"reasons":[],"refusals":[]},
          {"id":"req-4","watchId":"w-4","status":"compiling","condition":"Invented parcel","startedAt":1,"refusals":[]}
        ]}
        """#
        struct Wrap: Decodable { let requests: [WatchAgentRequest] }
        let requests = try JSONDecoder().decode(Wrap.self, from: Data(json.utf8)).requests
        XCTAssertEqual(requests.map(\.whyNotCompiled), [["Nothing publishes weather."], ["Not supported."], [], []])
        XCTAssertEqual(requests.map(\.isNotCompiled), [true, true, true, false])
        XCTAssertEqual(watchNotCompiledReason(requests[0].whyNotCompiled), "Nothing publishes weather.")
        XCTAssertEqual(watchNotCompiledReason(requests[2].whyNotCompiled), "The compiler did not produce a watch.")
        let agent = externalAgentNarrativeName(nil)
        XCTAssertEqual(watchNotCompiledSubtitle(requests[0]), "\(agent)'s watch request could not be compiled")
        XCTAssertEqual(watchNotCompiledSubtitle(requests[2]), "\(agent)'s watch request failed to compile")

        let sections = watchesListSections(watches: [], pendingApprovals: [], requests: requests)
        XCTAssertEqual(sections.compiling.map(\.id), ["req-4"])
        XCTAssertEqual(sections.notCompiled.map(\.id), ["run-1", "run-2", "run-3"])
        let onlyEnded = watchesListSections(watches: [], pendingApprovals: [], requests: [requests[2]])
        XCTAssertFalse(onlyEnded.isEmpty)
    }

    func testOlderGatewayWithoutTheRouteHasNoRequests() async throws {
        let http = SafariScriptedHTTP([(404, #"{"error":"not found"}"#)])
        let baseURL = try XCTUnwrap(URL(string: "https://gateway.example.test:17600"))
        let client = WatchesClient(baseURL: baseURL, token: "omn_phone", session: Session(http: http))
        let requests = try await client.listAgentRequests()
        XCTAssertTrue(requests.isEmpty)
        XCTAssertEqual(http.requests.first?.url?.path, "/admin/watch/agents/requests")
    }

    func testCompileTranscriptCapabilityIsFeatureDetected() throws {
        let with = try JSONDecoder().decode(
            GatewayCapabilities.self,
            from: Data(#"{"watchCompileTranscript":{"min":1,"max":1}}"#.utf8)
        )
        XCTAssertTrue(with.supportsWatchCompileTranscript)
        let without = try JSONDecoder().decode(GatewayCapabilities.self, from: Data("{}".utf8))
        XCTAssertFalse(without.supportsWatchCompileTranscript)
    }

    // MARK: - The live transcript

    func testCompileEventsParseAndUnknownOnesAreIgnored() {
        var parser = WatchCompileEventParser()
        let stream = [
            "event: snapshot",
            #"data: {"watchId":"w-1","state":"compiling","model":"","#
                + #""entries":[{"seq":2,"kind":"reply","text":"b"},{"seq":1,"kind":"request","text":"a"}]}"#,
            "",
            "event: beat",
            "data: {}",
            "",
            "event: entry\r",
            #"data: {"seq":3,"kind":"thinking","text":"c"}"# + "\r",
            "\r",
            "event: queue",
            #"data: {"queuedAhead":1}"#,
            "",
            "event: queue",
            #"data: {"queuedAhead":null}"#,
            "",
            "event: something-new",
            "data: {}",
            "",
            "event: done",
            #"data: {"outcome":"compiled","watchStatus":"active","finishedAt":5,"runId":"run-1"}"#,
            "",
        ]
        let events = stream.compactMap { parser.consume(line: $0) }
        XCTAssertEqual(events.count, 5)
        guard case .snapshot(let document) = events[0] else { return XCTFail("expected a snapshot") }
        XCTAssertEqual(document.entries.map(\.seq), [1, 2])
        XCTAssertNil(document.model)
        XCTAssertNil(document.done)
        XCTAssertEqual(events[1], .entry(WatchCompileEntry(seq: 3, kind: "thinking", text: "c")))
        XCTAssertEqual(events[2], .queue(1))
        XCTAssertEqual(events[3], .queue(nil))
        XCTAssertEqual(events[4], .done(WatchCompileDone(outcome: "compiled", watchStatus: "active")))
    }

    func testTranscriptUpsertReplacesSortsAndBounds() {
        var transcript = WatchCompileTranscript()
        transcript.upsert(WatchCompileEntry(seq: 1, kind: "request", text: "asked"))
        transcript.upsert(WatchCompileEntry(seq: 3, kind: "reply", text: "dra"))
        transcript.upsert(WatchCompileEntry(seq: 2, kind: "thinking", text: "hmm"))
        transcript.upsert(WatchCompileEntry(seq: 3, kind: "reply", text: "drafted"))
        XCTAssertEqual(transcript.entries.map(\.seq), [1, 2, 3])
        XCTAssertEqual(transcript.entries.last?.text, "drafted")
        XCTAssertFalse(transcript.truncated)

        for seq in 4 ... (WatchCompileTranscript.maxEntries + 2) {
            transcript.upsert(WatchCompileEntry(seq: seq, kind: "reply", text: "step"))
        }
        XCTAssertEqual(transcript.entries.count, WatchCompileTranscript.maxEntries)
        XCTAssertEqual(transcript.entries.first?.seq, 1)
        XCTAssertEqual(transcript.entries[1].seq, 4)
        XCTAssertTrue(transcript.truncated)
    }
}
