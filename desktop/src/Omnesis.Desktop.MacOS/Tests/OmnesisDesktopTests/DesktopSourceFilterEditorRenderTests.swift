// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopSourceFilterEditorRenderTests: XCTestCase {
    private let source = AccessSourceInstance(id: "archive-a", name: "Example Archive")
    private let field = FilterEditorField(
        field: "labels", capability: "membership", noun: .init(one: "label", many: "labels"), picker: "list"
    )
    private let ref = ScopeRef.membership(field: "labels", id: "reading")
    private let size = CGSize(width: DesktopDesignTokens.Layout.formWidth, height: 520)

    func testAccountNeedsResync() async throws {
        let (api, close) = try SourceRenderFixtures.library()
        defer { close() }
        var pending = field
        pending.state = .needsResync(cost: nil, text: "Resync this account to choose labels.")
        let view = DesktopSourceFilterEditor(
            source: source, levelId: "new", capability: "answer", initialPolicy: nil, authoringEnabled: true,
            client: DesktopFilterClient(context: DesktopAPIContext(api: api, id: 1)), resync: {},
            editor: .init(sourceId: source.id, sourceType: "archive", fields: [pending])
        ) { _ in }
        try await DesktopSnapshotRenderer.render(view, name: "source-filter-resync", size: size) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Resync Account", in: $0))
        }
    }

    func testReviewSelectedLabelsAndHiddenRecords() async throws {
        let (api, close) = try SourceRenderFixtures.library()
        defer { close() }
        var policy = ScopePolicy.empty(sourceId: source.id, levelId: "new", capability: "answer")
        policy.rules[0].match = [ref]
        let view = DesktopSourceFilterEditor(
            source: source, levelId: "new", capability: "answer", initialPolicy: ScopeFilterMode.only.applying(to: policy),
            authoringEnabled: true, client: DesktopFilterClient(context: DesktopAPIContext(api: api, id: 1)), resync: {},
            editor: .init(sourceId: source.id, sourceType: "archive", fields: [field]),
            preview: ScopePreview(
                sourceId: source.id, total: 42, visible: 12, hidden: 30, tooOld: 1, unmatched: 2,
                items: [.init(ref: ref, label: "Reading room", count: 12)]
            )
        ) { _ in }
        try await DesktopSnapshotRenderer.render(view, name: "source-filter-review", size: size) {
            for text in ["Reading room", "12 shared", "Inspect Hidden Items"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: $0), text)
            }
        }
    }

    func testChoosePeopleByAddress() async throws {
        let people = FilterEditorField(
            field: FilterEditorField.peopleField, capability: "person", noun: .init(one: "person", many: "people"),
            picker: "list", identifiers: ["email"]
        )
        let person = ScopeRef.person(label: "Maya Reeves", identifiers: [.init(type: "email", value: "maya@example.com")])
        let options = ScopeOptions(sourceId: source.id, field: people.field, items: [
            .init(ref: person, label: "Maya Reeves", count: 12),
            .init(ref: .person(label: "Jamie Lopez", identifiers: [.init(type: "email", value: "jamie@example.org")]),
                  label: "Jamie Lopez", count: 9)
        ])
        let json = String(decoding: try JSONEncoder().encode(options), as: UTF8.self)
        let (api, close) = try SourceRenderFixtures.library(routes: ["/admin/access/source-filters/archive-a/options": json])
        defer { close() }
        var policy = ScopePolicy.empty(sourceId: source.id, levelId: "new", capability: "direct")
        policy.rules[0].match = [person]
        let view = DesktopSourceFilterEditor(
            source: source, levelId: "new", capability: "direct", initialPolicy: policy, authoringEnabled: true,
            client: DesktopFilterClient(context: DesktopAPIContext(api: api, id: 1)), resync: {},
            editor: .init(sourceId: source.id, sourceType: "archive", fields: [people, field]), options: options
        ) { _ in }
        try await DesktopSnapshotRenderer.render(view, name: "source-filter-picker", size: size) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Maya Reeves", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Review Filter", in: $0))
        }
    }

    func testFilteredAccountShowsCountsWithoutReopeningTheEditor() async throws {
        let (api, close) = try SourceRenderFixtures.library(routes: [
            "/admin/access/source-filters/archive-a/preview": """
            {"status":"ready","sourceId":"archive-a","total":42,"visible":12,"hidden":30,"tooOld":1,"unmatched":2,"items":[]}
            """
        ])
        defer { close() }
        let context = DesktopAPIContext(api: api, id: 1)
        var draft = ScopePolicy.empty(sourceId: source.id, levelId: "new", capability: "answer")
        draft.rules[0].match = [ref]
        let policy = ScopeFilterMode.only.applying(to: draft)
        let picker = DesktopAccessSourcePicker(
            sources: [source], isAllowed: { _ in true }, setAllowed: { _, _ in },
            allowsFuture: false, setFuture: { _ in }, allowAll: {}, blockAll: {},
            filters: .init(context: context, levelId: "new", capability: "answer", enabled: true, policy: { _ in policy }, change: { _, _ in })
        )
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        try await DesktopSnapshotRenderer.render(picker.padding().environment(store), name: "source-filter-overview", size: size) {
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("12 shared", in: $0))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("30 hidden", in: $0))
        }
    }

    private let audit = """
    {"documentId":"entry","title":"Reading list","sourceId":"archive-a","sourceName":"Example Archive","sourceVersion":3,
     "notes":{"answer":"Answers follow your sharing rules.","owner":"Only you can see this check."},
     "levels":[{"id":"reading","name":"Book club","agents":[{"id":"guest","name":"Reading assistant","kind":"connection","app":"Codex"}],
       "answer":{"readable":true,"code":"allowed","text":"This entry matches the shared label."},
       "direct":{"readable":false,"code":"permission-not-granted","text":"This level cannot read original documents."}}]}
    """

    func testInspectorOpensOwnerAuditAndDistinguishesAnswersFromOriginals() async throws {
        let (api, close) = try SourceRenderFixtures.library(routes: ["/admin/documents/entry/access": audit])
        defer { close() }
        let context = DesktopAPIContext(api: api, id: 1)
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let record = try JSONDecoder().decode(DesktopDocumentRecord.self, from: Data("""
        {"id":"entry","provider_id":"archive","source_id":"archive-a","external_id":"entry","title":"Reading list",
         "content":"A reading list.","content_hash":"h","metadata":"{}","source_created_at":"2026-01-01T00:00:00Z"}
        """.utf8))
        let decoded = try JSONDecoder().decode(DocumentAccessAudit.self, from: Data(audit.utf8))
        XCTAssertEqual(DesktopAssistantKind.reported(decoded.levels.first?.agents.first?.app), .codex)
        let inspector = DesktopDocumentInspector(content: DesktopDocumentContent(document: record.document), context: context) { _ in }
        let host = NSHostingView(rootView: NavigationStack { inspector }.environment(store))
        host.frame = NSRect(x: 0, y: 0, width: 720, height: 540)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await waitForText("Who Can Read This?", in: host)
        let server = try XCTUnwrap(api.connection.url.host)
        XCTAssertFalse(SourceRenderLibrary.received(server).contains { $0.path == "/admin/documents/entry/access" })
        try DesktopAccessibilityDriver.press("document-access", in: host)
        try await waitForText("Reading assistant", in: host)
        try await waitForText("This level cannot read original documents.", in: host)
        let requests = SourceRenderLibrary.received(server)
        XCTAssertTrue(requests.contains { $0.path == "/admin/documents/entry/access" && $0.authorization == "Bearer invented-token" })
        XCTAssertFalse(requests.contains { $0.path == "/admin/documents/entry/filter-details" })
        let page = DesktopDocumentAccessPage(client: DesktopFilterClient(context: context), documentId: "entry", sourceId: source.id)
        try await DesktopSnapshotRenderer.render(page.environment(store), name: "document-access", size: CGSize(width: 720, height: 720)) {
            for value in ["Book club", "ANSWER", "DIRECT", "Use for answers · Allowed", "Read the original · Blocked", "Filter details"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(value, in: $0), value)
            }
        }
    }

    private func waitForText(_ text: String, in view: NSView) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while try !DesktopAccessibilityDriver.contains(text, in: view) {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(25))
        }
    }

    func testAuditRejectsAResponseForAnotherDocumentOrAccount() async throws {
        let (api, close) = try SourceRenderFixtures.library(routes: [
            "/admin/documents/other/access": audit,
            "/admin/documents/entry/access": audit,
        ])
        defer { close() }
        let client = DesktopFilterClient(context: DesktopAPIContext(api: api, id: 1))
        for (id, account) in [("other", source.id), ("entry", "archive-b")] {
            do {
                _ = try await client.documentAccess(id, expectedSourceId: account)
                XCTFail("A mismatched access decision cannot be displayed.")
            } catch GatewayClient.Error.invalidResponse {}
        }
    }

    func testALongTitleOfAHiddenItemTakesTwoLines() {
        func height(_ title: String) -> CGFloat {
            NSHostingView(rootView: DesktopFilterHiddenItemRow(title: title, reason: "Missing details").frame(width: 400)).fittingSize.height
        }
        let two = height("First line\nSecond line")
        XCTAssertGreaterThan(two, height("Example workshop notes"))
        XCTAssertEqual(height(String(repeating: "A subject that never ends ", count: 40)), two, accuracy: 1)
    }
}
