// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a search found: how many, the ways to narrow it, the results, and more
/// of them on reaching the end.
@available(iOS 17.0, *)
struct SearchResultsList: View {
    let results: [SearchResultItem]
    let response: SearchResponse?
    var people: [String: DocumentPeople] = [:]
    let paging: SearchPaging?
    let store: AppStore
    var onNarrow: (_ key: String, _ value: String) -> Void = { _, _ in }
    var onLoadMore: () -> Void = {}

    var body: some View {
        let panels = SearchBreadcrumbFormatter.visiblePanels(results)
        return ScrollView {
            VStack(spacing: Theme.Spacing.md) {
                Text(SearchPaging.title(count: results.count, complete: paging?.complete ?? true))
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("search.count")
                // Only the lines the first results had: one that came with more
                // results would push down the result being read.
                SearchFacetRows(
                    facets: SearchFacets(results).keepingLines(of: SearchFacets(response?.results ?? results)),
                    store: store,
                    onNarrow: onNarrow
                )
                LazyVStack(spacing: 0) {
                    ForEach(Array(results.enumerated()), id: \.element.id) { idx, item in
                        VStack(alignment: .leading, spacing: 0) {
                            SearchResultLink(item: item, store: store) {
                                SearchResultRow(item: item, store: store)
                                    .padding(.horizontal, Theme.Spacing.md)
                                    .padding(.vertical, 10)
                            }
                            .accessibilityIdentifier("search.result")
                            if let people = people[item.documentId] {
                                DocumentPeopleStrip(people: people)
                                    // Lines the first avatar up with the text above, past its tap area.
                                    .padding(.leading, Theme.Spacing.md + 26)
                            }
                            if let provenance = item.provenance,
                               panels.contains(item.documentId) {
                                SearchBreadcrumbsView(
                                    provenance: provenance, documentId: item.documentId, store: store
                                )
                                .padding(.leading, Theme.Spacing.md + 32)
                                .padding(.trailing, Theme.Spacing.md)
                                .padding(.bottom, 10)
                            }
                        }
                        if idx < results.count - 1 {
                            Divider().background(Theme.borderLight).padding(.leading, 44).padding(.trailing, Theme.Spacing.md)
                        }
                    }
                }
                if let paging, !paging.complete {
                    ListPagingFooter(
                        loadKey: PagingLoadKey(generation: paging.round, cursor: String(results.count)),
                        label: String(localized: "Load more results"),
                        loadingLabel: String(localized: "Loading more results…"),
                        isLoading: paging.more == .loading,
                        failure: paging.more == .failed ? String(localized: "More results could not be loaded.") : nil,
                        retryTitle: String(localized: "Try again"),
                        retry: onLoadMore
                    )
                }
                if let response {
                    SearchPipelineFooter(response: response)
                }
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
        }
    }
}

/// A search that found nothing, and why when the gateway says.
@available(iOS 17.0, *)
struct SearchNothingFound: View {
    let query: String
    /// The gateway does not know which person `me` is.
    let ownerUnknown: Bool

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 36))
                .foregroundStyle(Theme.textMuted)
            Text(String(localized: "No results"))
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text(ownerUnknown
                ? String(localized: "Omnesis doesn’t know which person is you yet. Tell it in People.")
                : String(localized: "Nothing matched “\(query)”."))
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct SearchResultsPreview: View {
    let more: SearchPaging.More

    var body: some View {
        SearchResultsList(
            results: PreviewMocks.searchResults,
            response: nil,
            paging: SearchPaging.preview(more: more),
            store: AppStore.preview()
        )
        .background(Theme.bgPrimary)
        .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Search — there may be more results") { SearchResultsPreview(more: .idle) }

@available(iOS 17.0, *)
#Preview("Search — loading more results") { SearchResultsPreview(more: .loading) }

@available(iOS 17.0, *)
#Preview("Search — more results failed") { SearchResultsPreview(more: .failed) }

@available(iOS 17.0, *)
#Preview("Search — nothing found") { SearchNothingFound(query: "zebra", ownerUnknown: false) }

@available(iOS 17.0, *)
#Preview("Search — owner unknown") { SearchNothingFound(query: "from:me", ownerUnknown: true) }
#endif
#endif
