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
}
