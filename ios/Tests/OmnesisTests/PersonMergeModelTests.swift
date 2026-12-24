// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

@MainActor
final class PersonMergeModelTests: XCTestCase {
    /// A people graph that changes when the test says so.
    private final class Graph: @unchecked Sendable {
        private let lock = NSLock()
        private var people: [String: PersonDetail]
        private var log: [String] = []
        private var made: [NewMergeRule] = []
        private var failure: Error?

        init(_ people: PersonDetail...) {
            self.people = Dictionary(uniqueKeysWithValues: people.map { ($0.id, $0) })
        }

        var calls: [String] {
            lock.withLock { log }
        }

        var created: [NewMergeRule] {
            lock.withLock { made }
        }

        func put(_ person: PersonDetail) {
            lock.withLock { people[person.id] = person }
        }

        func fail(with error: Error?) {
            lock.withLock { failure = error }
        }

        private func record(_ call: String) throws {
            try lock.withLock {
                log.append(call)
                if let failure { throw failure }
            }
        }

        func gateway(rules: [MergeRule] = [], found: [PersonSummary] = []) -> PersonMergeGateway {
            PersonMergeGateway(
                person: { id in
                    try self.record("person \(id)")
                    return try self.lock.withLock { try XCTUnwrap(self.people[id]) }
                },
                rules: { _ in rules },
                search: { text in
                    try self.record("search \(text)")
                    return found
                },
                create: { rule in
                    try self.record("create")
                    self.lock.withLock { self.made.append(rule) }
                },
                deleteRule: { try self.record("delete \($0)") }
            )
        }
    }

    private func person(_ id: String, _ name: String, aliases: [(String, String)] = [], mergedInto: String? = nil) -> PersonDetail {
        PersonDetail(
            id: id,
            canonicalName: name,
            source: "extracted",
            isSelf: false,
            firstSeen: nil,
            lastSeen: nil,
            aliases: aliases.enumerated().map {
                PersonAlias(id: "\(id)-\($0.offset)", aliasType: $0.element.0, alias: $0.element.1, sourceId: nil)
            },
            aliasesOwn: nil,
            inboundCount: nil,
            outboundCount: nil,
            interactionScore: nil,
            interactionScoreRecent: nil,
            inboundScoreRecent: nil,
            outboundScoreRecent: nil,
            mergedInto: mergedInto,
            mergedIntoCanonicalName: nil,
            mergedFrom: []
        )
    }

    private func summary(_ id: String, _ name: String) throws -> PersonSummary {
        try JSONDecoder().decode(PersonSummary.self, from: Data("""
        {"id":"\(id)","canonicalName":"\(name)","source":"extracted","isSelf":false,"aliasCount":1,"documentCount":1}
        """.utf8))
    }

    private var maya: PersonDetail {
        person("p1", "Maya Reeves", aliases: [("name", "Maya R."), ("email", "maya.reeves@example.com")])
    }

    private var mobile: PersonDetail {
        person("p2", "Maya (mobile)", aliases: [("phone", "+1 (555) 010-0143")])
    }

    private func chosen(_ graph: Graph, sleep: @escaping @Sendable (Duration) async throws -> Void) async throws -> PersonMergeModel {
        let model = PersonMergeModel(personId: "p1", sleep: sleep)
        model.openPicker()
        try await model.select(summary("p2", "Maya (mobile)"), gateway: graph.gateway()).value
        XCTAssertEqual(model.picker?.target?.id, "p2")
        return model
    }

    func testTheStrongestAliasKeysARule() {
        XCTAssertEqual(bestMergeAlias(maya), MergeRuleSide(aliasType: "email", alias: "maya.reeves@example.com"))
        let handle = person("p3", "Jamie Lopez", aliases: [("handle", "jamie")])
        XCTAssertEqual(bestMergeAlias(handle), MergeRuleSide(aliasType: "name", alias: "Jamie Lopez"))
        XCTAssertTrue(isFallbackAlias(handle, MergeRuleSide(aliasType: "name", alias: "Jamie Lopez")))
        let named = person("p4", "Jamie Lopez", aliases: [("name", "Jamie")])
        XCTAssertFalse(isFallbackAlias(named, MergeRuleSide(aliasType: "name", alias: "Jamie")))
        XCTAssertNil(bestMergeAlias(person("p5", "")))
    }

    func testSearchLeavesThisPersonOutAndAnEmptyFieldAsksNothing() async throws {
        let graph = Graph(maya)
        let gateway = try graph.gateway(found: [summary("p1", "Maya Reeves"), summary("p2", "Maya (mobile)")])
        let model = PersonMergeModel(personId: "p1", sleep: { _ in })
        model.openPicker()
        await model.search(" maya ", gateway: gateway)?.value
        XCTAssertEqual(graph.calls, ["search maya"])
        XCTAssertEqual(model.picker?.results.map(\.id), ["p2"])
        XCTAssertNil(model.search("  ", gateway: gateway))
        XCTAssertEqual(model.picker?.results.isEmpty, true)
        XCTAssertEqual(model.picker?.searching, false)
    }

    func testAMergeWaitsUntilTheIdentitiesJoinAndThenReloads() async throws {
        let graph = Graph(maya, mobile)
        let merged = person("p1", "Maya Reeves", mergedInto: "p2")
        let model = try await chosen(graph) { _ in graph.put(merged) }
        model.picker?.keepTarget = true
        model.picker?.reason = "  Work and mobile "
        await model.create(from: maya, gateway: graph.gateway())
        XCTAssertEqual(graph.created, [NewMergeRule(
            sideA: MergeRuleSide(aliasType: "email", alias: "maya.reeves@example.com"),
            sideB: MergeRuleSide(aliasType: "phone", alias: "+1 (555) 010-0143"),
            winnerSide: "b",
            reason: "Work and mobile"
        )])
        XCTAssertNil(model.picker)
        XCTAssertNil(model.progress)
        XCTAssertNil(model.notice)
        XCTAssertEqual(model.revision, 1)
    }

    func testAMergeThatDoesNotShowInTimeIsReportedAsRecorded() async throws {
        let graph = Graph(maya, mobile)
        let model = try await chosen(graph) { _ in }
        await model.create(from: maya, gateway: graph.gateway())
        guard case .stillApplying? = model.notice else { return XCTFail("\(String(describing: model.notice))") }
        XCTAssertEqual(graph.calls.count { $0 == "person p1" }, 15)
        XCTAssertEqual(model.revision, 1)
    }

    func testARefusedMergeStaysInThePicker() async throws {
        let graph = Graph(maya, mobile)
        let model = try await chosen(graph) { _ in }
        graph.fail(with: GatewayClient.Error.forbidden)
        await model.create(from: maya, gateway: graph.gateway())
        XCTAssertNotNil(model.picker?.error)
        XCTAssertEqual(model.picker?.creating, false)
        XCTAssertNil(model.progress)
        XCTAssertEqual(model.revision, 0)
    }

    func testAPersonWhoCannotBeReadIsNotChosen() async throws {
        let graph = Graph(maya)
        graph.fail(with: GatewayClient.Error.notFound)
        let model = PersonMergeModel(personId: "p1", sleep: { _ in })
        model.openPicker()
        try await model.select(summary("p2", "Maya (mobile)"), gateway: graph.gateway()).value
        XCTAssertNil(model.picker?.selected)
        XCTAssertNotNil(model.picker?.error)
    }

    func testRemovingARuleWaitsForTheSplit() async {
        let merged = person("p2", "Maya (mobile)", mergedInto: "p1")
        let graph = Graph(maya, merged)
        let split = mobile
        let model = PersonMergeModel(personId: "p2", sleep: { _ in graph.put(split) })
        await model.deleteRule("r1", person: merged, gateway: graph.gateway())
        XCTAssertEqual(graph.calls, ["delete r1", "person p2"])
        XCTAssertNil(model.progress)
        XCTAssertEqual(model.revision, 1)
    }

    func testARuleThatJoinedNobodyIsNotWaitedFor() async {
        let graph = Graph(maya)
        let model = PersonMergeModel(personId: "p1", sleep: { _ in XCTFail("Nothing to wait for") })
        await model.deleteRule("r1", person: maya, gateway: graph.gateway())
        XCTAssertEqual(graph.calls, ["delete r1"])
        XCTAssertEqual(model.revision, 1)
    }

    func testAFailedRemovalIsReportedAndChangesNothing() async {
        let graph = Graph(maya)
        graph.fail(with: GatewayClient.Error.forbidden)
        let model = PersonMergeModel(personId: "p1", sleep: { _ in })
        await model.deleteRule("r1", person: maya, gateway: graph.gateway())
        guard case .deleteFailed? = model.notice else { return XCTFail("\(String(describing: model.notice))") }
        XCTAssertEqual(model.revision, 0)
        XCTAssertNil(model.progress)
    }

    func testAGatewayThatCannotListRulesShowsNone() async {
        let graph = Graph(maya)
        var gateway = graph.gateway()
        gateway.rules = { _ in throw GatewayClient.Error.notFound }
        let model = PersonMergeModel(personId: "p1")
        await model.loadRules(gateway)
        XCTAssertTrue(model.rules.isEmpty)
        XCTAssertNil(model.notice)
    }
}
