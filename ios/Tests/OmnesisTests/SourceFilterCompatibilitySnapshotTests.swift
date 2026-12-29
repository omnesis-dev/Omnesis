// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

extension PreviewSnapshotTests {
    func testFilterGroupWithAnOlderPartialSelection() {
        let primary = ScopeRef.membership(field: "extra.chatJid", id: "fictional-workshop")
        let related = ScopeRef.membership(field: "extra.chatJid", id: "fictional-workshop-alias")
        let options = ScopeOptions(
            sourceId: PreviewMocks.accessWhatsApp.id,
            field: "extra.chatJid",
            items: [.init(ref: primary, label: "Workshop planning", count: 7, relatedRefs: [related])]
        )
        snapshot(
            SourceFilterPickerView(
                source: PreviewMocks.accessWhatsApp,
                editor: PreviewMocks.accessWhatsAppEditor,
                options: options,
                selectedRefs: [primary]
            ) { _ in }
                .environment(AppStore.preview(sourceIconByType: PreviewMocks.accessGalleryIcons)),
            name: "filter-group-partial-selection",
            size: CGSize(width: 393, height: 852),
            ignoresSafeArea: true,
            standardRange: true
        )
    }

    func testUncheckedFilterInspectorAndRepairExplanation() {
        let policy = ScopePolicy.empty(sourceId: "ledger:fictional", levelId: "example", capability: "direct")
        let preview = ScopePreview(
            sourceId: policy.sourceId,
            total: 9,
            visible: 0,
            hidden: 9,
            tooOld: 2,
            unmatched: 7,
            tooOldText: "2 older items were not refreshed and stay hidden.",
            unmatchedText: "7 items lack the details required by this filter and stay hidden.",
            rereadLimit: "The configured period is included.",
            needsRepair: true,
            items: []
        )
        snapshot(
            SourceFilterUncheckedSummary(policy: policy, preview: preview)
                .padding(24)
                .background(Theme.bgPrimary)
                .environment(AppStore.preview()),
            name: "filter-unchecked-repair-summary",
            size: CGSize(width: 393, height: 600),
            standardRange: true
        )
    }

    func testSavedInvalidFilterCanBeReadAndRepaired() {
        let invalid = ScopeRef.person(label: "Example person", identifiers: [.init(type: "email", value: "%20invalid@example.org")])
        var saved = ScopePolicy.empty(sourceId: PreviewMocks.accessWhatsApp.id, levelId: "example", capability: "direct")
        saved.rules[0].match = [invalid]
        let repair = ScopePreview(
            sourceId: saved.sourceId,
            total: 9,
            visible: 0,
            hidden: 9,
            unmatched: 9,
            needsRepair: true,
            items: [.init(ref: invalid, label: "Example person", count: 0, unreadableIdentifiers: ["%20invalid@example.org"])]
        )
        snapshot(
            SourceFilterEditorView(
                source: PreviewMocks.accessWhatsApp,
                levelId: "example",
                capability: "direct",
                initialPolicy: saved,
                authoringEnabled: true,
                editor: PreviewMocks.accessWhatsAppEditor,
                preview: repair,
                previewStep: .review
            ) { _ in }
                .environment(AppStore.preview(sourceIconByType: PreviewMocks.accessGalleryIcons)),
            name: "filter-legacy-identifier-repair",
            size: CGSize(width: 393, height: 1100),
            ignoresSafeArea: true,
            standardRange: true
        )
    }

    func testUncheckedInspectorLoadedAndEmpty() {
        let policy = ScopePolicy.empty(sourceId: "ledger:fictional", levelId: "example", capability: "direct")
        let records = ScopeUncheckedRecords(
            sourceId: policy.sourceId,
            items: [
                .init(id: "fictional-older", title: "Example project outline", reason: "older"),
                .init(id: "fictional-unknown", title: "Example workshop notes", reason: "unknown"),
                .init(id: "fictional-long", title: String(repeating: "A subject that never ends ", count: 40), reason: "unknown"),
            ],
            nextCursor: "fictional-page-two"
        )
        for (name, page) in [
            ("filter-unchecked-inspector", records),
            ("filter-unchecked-empty", ScopeUncheckedRecords(sourceId: policy.sourceId, items: [])),
        ] {
            snapshot(
                NavigationStack {
                    SourceFilterUncheckedView(policy: policy, client: nil, preview: page)
                }.environment(AppStore.preview()),
                name: name,
                size: CGSize(width: 393, height: 852),
                ignoresSafeArea: true,
                standardRange: true
            )
        }
    }

    func testFilterInspectorDocumentAfterPairingChanged() throws {
        let client = try AccessClient(baseURL: XCTUnwrap(URL(string: "https://previous.example.org")), token: "fictional-old-owner")
        snapshot(
            NavigationStack {
                SourceFilterUncheckedDocument(
                    item: .init(id: "fictional-older", title: "Previous pairing document", reason: "older"),
                    client: client
                )
            }.environment(AppStore.preview()),
            name: "filter-unchecked-document-pairing-changed",
            size: CGSize(width: 393, height: 852),
            ignoresSafeArea: true,
            standardRange: true
        )
    }
}

extension PreviewSnapshotTests {
    private func inspectionDocument() throws -> DocumentDetail {
        let json = #"""
        {
          "id": "fictional-inspection",
          "provider_id": "ledger",
          "source_id": "ledger:fictional",
          "external_id": "outline",
          "title": "Example project outline",
          "content": "# Workshop plan\n\nA fictional outline remains readable during filter inspection.\n\n[Reference](https://example.org/reference)",
          "content_hash": "fictional-hash",
          "metadata": {
            "sourceUrl": "https://example.org/outline"
          },
          "source_created_at": "2026-01-01T12:00:00Z"
        }
        """#
        return try JSONDecoder().decode(DocumentDetail.self, from: Data(json.utf8))
    }

    func testFilterInspectionKeepsLoadedBodyAndHidesDocumentActions() throws {
        let document = try inspectionDocument()
        for readOnly in [false, true] {
            snapshot(
                NavigationStack {
                    DocumentDetailView(previewDocument: document, readOnly: readOnly)
                }.environment(AppStore.preview()),
                name: readOnly ? "filter-inspection-document-readonly" : "filter-inspection-document-normal-controls",
                size: CGSize(width: 393, height: 852),
                ignoresSafeArea: true,
                standardRange: true
            )
        }
    }
}

@MainActor
final class FilterInspectionURLTests: XCTestCase {
    func testFilterInspectionNeverOpensBodyURLsAndOrdinaryDetailsKeepTheirHandler() throws {
        let url = try XCTUnwrap(URL(string: "https://example.org/reference"))
        var opened: [URL] = []
        let original = OpenURLAction { value in
            opened.append(value)
            return .handled
        }
        let rejected = expectation(description: "Inspection discards the body URL")
        documentInspectionURLAction(readOnly: true, original: original)(url) { accepted in
            XCTAssertFalse(accepted)
            rejected.fulfill()
        }
        wait(for: [rejected], timeout: 1)
        XCTAssertTrue(opened.isEmpty)
        let allowed = expectation(description: "Ordinary detail preserves its inherited URL handler")
        documentInspectionURLAction(readOnly: false, original: original)(url) { accepted in
            XCTAssertTrue(accepted)
            allowed.fulfill()
        }
        wait(for: [allowed], timeout: 1)
        XCTAssertEqual(opened, [url])
    }
}
