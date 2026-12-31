// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

// swiftlint:disable multiline_arguments

/// Renders narrowing a search, searching conversations, a document's dates and
/// the notes history by day.
extension PreviewSnapshotTests {
    private static var searchStore: AppStore {
        AppStore.preview(
            sources: PreviewMocks.searchChipSources,
            statusSnapshot: PreviewMocks.searchChipStatusSnapshot,
            sourceLabelByType: PreviewMocks.searchChipLabelByType
        )
    }

    private func panel(@ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.lg) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(Theme.Spacing.lg)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
        .environment(AppStore.preview())
    }

    func testSearchHelpWithSyntax() {
        let store = Self.searchStore
        let help = SearchHelp(anchors: store.searchAnchors(person: PreviewMocks.personDetail), onPick: { _ in }, showsSyntax: true)
            .background(Theme.bgPrimary.ignoresSafeArea())
        snapshot(help, name: "10h-search-help-syntax", size: CGSize(width: 393, height: 1500))
        snapshot(
            SearchHelp(anchors: store.searchAnchors(person: PreviewMocks.personDetail), onPick: { _ in })
                .background(Theme.bgPrimary.ignoresSafeArea())
                .environment(\.dynamicTypeSize, .accessibility2),
            name: "10k-search-help-large-text"
        )
        let bare = SearchHelp(anchors: SearchAnchors(), onPick: { _ in }, showsSyntax: true)
            .background(Theme.bgPrimary.ignoresSafeArea())
        snapshot(bare, name: "10i-search-help-no-anchors", size: CGSize(width: 393, height: 1200))
    }

    func testSearchFacets() {
        let store = AppStore.preview()
        snapshot(panel {
            SearchFacetRows(facets: SearchFacets(PreviewMocks.searchResults), store: store, onNarrow: { _, _ in })
        }, name: "11f-search-facets", size: CGSize(width: 393, height: 300))
    }

    func testSearchHasMoreResults() {
        let store = AppStore.preview()
        let states: [(SearchPaging.More, String)] = [(.idle, "idle"), (.loading, "loading"), (.failed, "failed")]
        for (more, name) in states {
            let list = SearchResultsList(
                results: Array(PreviewMocks.searchResults.prefix(3)),
                response: nil,
                paging: .preview(more: more),
                store: store
            )
            .background(Theme.bgPrimary.ignoresSafeArea())
            .environment(store)
            snapshot(list, name: "11m-search-more-\(name)", size: CGSize(width: 393, height: 700))
        }
    }

    func testSearchFindsNothing() {
        for unknown in [false, true] {
            let page = SearchNothingFound(query: "from:me", ownerUnknown: unknown).background(Theme.bgPrimary.ignoresSafeArea())
            let size = CGSize(width: 393, height: 400)
            snapshot(page, name: unknown ? "11n-search-owner-unknown" : "11n-search-nothing", size: size)
        }
    }

    func testSearchIndexerNotices() {
        snapshot(
            panel {
                IndexerNoticeCard(notice: .warming(percent: 42, stage: "loading-model", message: nil))
                IndexerNoticeCard(notice: .warming(percent: 42, stage: "loading-model", message: nil), isOpen: true)
                IndexerNoticeCard(notice: .needsModel(keywordOnly: true, diagnostic: "Model not found: example"), isOpen: true)
                IndexerNoticeCard(notice: .failed(reason: "database is locked"), isOpen: true)
                IndexerNoticeCard(notice: .disabled(reason: nil))
            }
            .environment(\.openModelSettings) {},
            name: "10j-search-indexer",
            size: CGSize(width: 393, height: 800)
        )
    }

    func testConversationSearch() {
        func result(_ id: String, _ title: String, _ snippet: String?, pinned: Bool = false) -> ConversationSummary {
            ConversationSummary(
                sessionId: id, title: title, model: "m", backend: "b", createdAt: "2026-05-01T09:30:00Z",
                updatedAt: "2026-05-01T09:30:00Z", messageCount: 4, pinned: pinned, matchSnippet: snippet
            )
        }
        let hits = [
            result("c1", "Q4 budget review", "…the Riverside Estate deposit is the largest line in the budget, then travel…", pinned: true),
            result("c2", "Budget for the marathon weekend", nil),
        ]
        func list(_ model: ConversationSearchModel) -> some View {
            ScrollView { AgentConversationsList(onSelect: { _ in }, search: model) }
                .background(Theme.bgPrimary.ignoresSafeArea())
                .environment(AppStore.preview(agentPreview: PreviewMocks.agentConversationsRich))
        }
        snapshot(list(ConversationSearchModel(query: "budget", results: hits)), name: "74s-conversation-search")
        snapshot(list(ConversationSearchModel(query: "violin")), name: "74t-conversation-search-none")
        snapshot(
            list(ConversationSearchModel(query: "budget", results: hits)).environment(\.dynamicTypeSize, .accessibility2),
            name: "74u-conversation-search-large-text"
        )
    }

    func testDocumentFoundDates() {
        snapshot(
            panel {
                DocumentFoundDatesSection(dates: [
                    DocumentFoundDate(kind: "date", resolvedStart: "2026-08-04", text: "next Tuesday"),
                    DocumentFoundDate(
                        kind: "range",
                        resolvedStart: "2026-08-04",
                        resolvedEnd: "2026-08-06",
                        text: "from the 4th to the 6th"
                    ),
                    DocumentFoundDate(kind: "range", resolvedEnd: "2026-09", mod: "before", text: "before September"),
                ])
                CopyDocumentIdButton(documentId: "doc-1")
            }
            .environment(\.locale, Locale(identifier: "en_US")),
            name: "31s-document-dates",
            size: CGSize(width: 393, height: 420)
        )
    }

    func testAnnotationDependents() {
        snapshot(panel {
            AnnotationDependentsDisclosure(annotationId: "a1", count: 2, subject: .document)
            AnnotationDependentRow(dependent: AnnotationDependent(kind: "loop", id: "l1", title: "Send the marathon entry form"))
            AnnotationDependentRow(dependent: AnnotationDependent(kind: "observation", id: "o1", title: nil))
        }, name: "31t-annotation-dependents", size: CGSize(width: 393, height: 260))
    }

    func testNotesByDayWithReferences() {
        let references = NoteDayReferences(
            documentId: "doc-1",
            mentions: [
                .init(id: "m1", kind: "event", label: "Design workshop", start: "2026-06-19T12:00:00Z"),
                .init(
                    id: "m2",
                    kind: "deadline",
                    label: "Send the marathon entry form before the early price ends",
                    start: "2026-06-20T12:00:00Z"
                ),
            ],
            loops: [.init(id: "l1", title: "Reserve a room", status: "open")]
        )
        let model = NotesHistoryModel(client: nil, entries: PreviewMocks.noteHistory, references: ["2026-06-12": references])
        snapshot(NotesHistoryScreen(model: model, menuOpen: .constant(false)), name: "notes-history-days")
        snapshot(panel {
            NoteDayReferencesDisclosure(references: references, showsBrain: true, refresh: {}, open: true)
        }, name: "notes-day-references", size: CGSize(width: 393, height: 320))
    }

    func testSearchResultPeople() {
        func people(_ names: [String], total: Int) -> DocumentPeople {
            DocumentPeople(people: names.map { .init(personId: $0, canonicalName: $0, isSelf: $0 == "Maya Reeves") }, total: total)
        }
        let store = AppStore.preview()
        snapshot(panel {
            SearchResultRow(item: PreviewMocks.searchResults[0], store: store)
            DocumentPeopleStrip(people: people(["Maya Reeves", "Jamie Lopez", "David Lin", "Sarah Mendez"], total: 7))
                .padding(.leading, 26)
            DocumentPeopleStrip(people: people(["Maya Reeves", "Jamie Lopez"], total: 2))
                .padding(.leading, 26)
        }, name: "11g-search-result-people", size: CGSize(width: 393, height: 320))
    }
}

// swiftlint:enable multiline_arguments
