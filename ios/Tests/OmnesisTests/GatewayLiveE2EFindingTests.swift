// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Finding documents, people, notes and past conversations, against a live gateway.
final class GatewayLiveE2EFindingTests: GatewayLiveE2ECase {
    /// The app has no list of these, so the test asks the gateway's own read-only SQL.
    private func documentsNamingADate() async throws -> [String] {
        struct Answer: Decodable { let rows: [[String]] }
        var request = URLRequest(url: baseURL.appendingPathComponent("sql"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token ?? "")", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(
            #"{"sql":"SELECT DISTINCT document_id FROM document_extracted_dates ORDER BY document_id LIMIT 30"}"#.utf8
        )
        let (data, _) = try await session.data(for: request)
        return try JSONDecoder().decode(Answer.self, from: data).rows.compactMap(\.first)
    }

    func testADocumentNamesItsPeopleAndDates() async throws {
        let readiness = try await search.indexerReadiness()
        // "disabled" is a host without the embedding model, where search answers by keyword.
        XCTAssertTrue(["ready", "disabled"].contains(readiness?.status), readiness?.status ?? "no status")
        let jane = try await required(search.listPeople(query: "Jane Doe", limit: 1).first)
        let documents = try await search.getPersonDocuments(id: jane.id).map(\.id)
        let named = try await search.documentPeople(ids: documents)
        XCTAssertTrue(named.values.contains { entry in
            entry.people.contains { $0.personId == jane.id && $0.canonicalName == "Jane Doe" }
        })
        // The gateway leaves out the mentions it judged to be noise, so the first few may name none.
        let mentioned = try await documentsNamingADate()
        var dated = false
        for id in mentioned where !dated {
            dated = try await search.documentDates(id: id).contains { $0.text?.isEmpty == false && $0.resolvedStart != nil }
        }
        XCTAssertTrue(dated, "none of \(mentioned.count) documents names a date")
        // The corpus holds no Brain annotation and no judged merge.
        let dependents = try await refusal { try await search.annotationDependents(store: "doc", id: "missing") }
        XCTAssertEqual(dependents.status, 404)
        let decision = try await refusal { try await search.mergeDecision(id: "missing") }
        XCTAssertEqual(decision.status, 404)
    }

    func testAMergeRuleJoinsAnAddressUntilItIsDeleted() async throws {
        let jane = try await required(search.listPeople(query: "Jane Doe", limit: 1).first)
        let email = try await required(search.getPerson(id: jane.id).aliases.first { $0.aliasType == "email" }).alias
        let before = try await Set(search.listMergeRules().map(\.id))
        try await search.createMergeRule(NewMergeRule(
            sideA: MergeRuleSide(aliasType: "email", alias: email),
            sideB: MergeRuleSide(aliasType: "email", alias: "jane@example.org"),
            winnerSide: "a",
            reason: "The same person"
        ))
        let rule = try await required(search.listMergeRules().first { !before.contains($0.id) })
        XCTAssertEqual(rule.kind, "user")
        XCTAssertEqual(rule.reason, "The same person")
        XCTAssertEqual(rule.sideB.alias, "jane@example.org")
        let ofJane = try await search.personMergeRules(id: jane.id, limit: 25)
        XCTAssertTrue(ofJane.rules.contains { $0.id == rule.id })
        let groups = try await search.listMergeRuleGroups(limit: 25)
        XCTAssertTrue(groups.items.contains { group in
            group.ruleIds.contains(rule.id) && group.sources.contains { $0.ruleId == rule.id }
        })
        try await search.deleteMergeRule(id: rule.id)
        let after = try await search.listMergeRules()
        XCTAssertFalse(after.contains { $0.id == rule.id })
    }

    func testPeopleMergedTogetherAreSeparatedTogether() async throws {
        let people = try await search.listPeople(limit: 50).filter { !$0.isSelf }.suffix(2)
        let merged = try await search.mergeCluster(personIds: people.map(\.id), reason: "Fictional duplicate")
        XCTAssertGreaterThanOrEqual(merged.rulesCreated, 1)
        let group = try XCTUnwrap(merged.groupId)
        let joined = try await search.listMergeRules()
        XCTAssertTrue(joined.contains { $0.groupId == group })
        try await search.deleteMergeRuleGroup(id: group)
        let after = try await search.listMergeRules()
        XCTAssertFalse(after.contains { $0.groupId == group })
    }

    func testTheOwnerSaysWhichPersonTheyAre() async throws {
        try await search.setSelf(email: "john.smith@example.com")
        let people = try await search.listPeople(query: "john.smith@example.com", limit: 5)
        XCTAssertTrue(people.contains(where: \.isSelf))
        // Once somebody is, there is nobody to propose.
        let candidate = try await search.selfCandidate()
        XCTAssertNil(candidate)
    }

    func testANoteIsFoundOnItsDay() async throws {
        let notes = NotesClient(baseURL: baseURL, token: token, session: session)
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let note = try await notes.createNote(
            id: UUID().uuidString.lowercased(),
            text: "Book the fictional pottery class for 14 March 2027.",
            capturedAt: Date(),
            capturedTimeZoneId: "UTC",
            capturedUtcOffsetSeconds: 0
        )
        let written = try await notes.dayEntries(day: note.day)
        XCTAssertTrue(written.contains { $0.id == note.id })
        let history = try await notes.history()
        XCTAssertTrue(history.entries.contains { $0.id == note.id })
        let references = try await eventually("the day's document") {
            try await notes.references(day: note.day, timeZone: utc)
        } until: { $0.documentId != nil }
        XCTAssertTrue(references.mentions.allSatisfy { !$0.id.isEmpty && !$0.label.isEmpty })
        try await notes.deleteNote(id: note.id)
        let after = try await notes.dayEntries(day: note.day)
        XCTAssertFalse(after.contains { $0.id == note.id })
    }

    func testAPastConversationIsFoundByItsWords() async throws {
        let agent = AgentClient(baseURL: baseURL, token: token, session: session)
        let found = try await agent.listConversationPage(query: "pottery").conversations
            .first { $0.sessionId == fixture.conversationId }
        XCTAssertEqual(found?.title.contains("pottery"), true)
        XCTAssertGreaterThanOrEqual(found?.messageCount ?? 0, 2)
        let nothing = try await agent.listConversationPage(query: "zeppelin").conversations
        XCTAssertTrue(nothing.isEmpty)
    }
}
