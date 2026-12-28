// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Full-corpus hybrid search. Mirrors the portal's search view: a single
/// query field, results below, tap-through to detail.
///
/// The query box uses iOS 17's `.searchable` modifier so the system
/// renders a native search bar in the navigation chrome — pulls down on
/// scroll, gets the keyboard suggestion bar, etc. Submission triggers a
/// fresh `POST /search` call against the gateway via the SearchClient
/// the AppStore exposes after pairing.
@available(iOS 17.0, *)
struct SearchView: View {
    @Environment(AppStore.self) private var store
    @Binding var menuOpen: Bool
    @State private var query: String = ""
    @State private var results: [SearchResultItem] = []
    @State private var lastResponse: SearchResponse?
    @State private var loading = false
    @State private var loadError: Error?
    /// Track whether the user has run at least one search this session
    /// — drives the "type a query to start" empty state vs. the
    /// "no results found" empty state.
    @State private var hasSearched = false
    @State private var lastQuery: String = ""
    /// The results are narrowed to pictures.
    @State private var imagesOnly = false
    /// The people on each result, by document; extra to the results, so they show without it.
    @State private var people: [String: DocumentPeople] = [:]
    @State private var indexer: IndexerReadiness?
    /// Goes up with each search made while a notice shows, so a gateway that
    /// has since been set up stops saying otherwise.
    @State private var indexerRound = 0

    private struct IndexerWatch: Equatable {
        let client: ObjectIdentifier?
        let round: Int
    }

    /// The contact the help's examples name; nil until read.
    @State private var anchorPerson: PersonDetail?

    /// `initialQuery` seeds the field without running a search (previews
    /// and snapshots use it to show chips already selected).
    init(menuOpen: Binding<Bool>, initialQuery: String = "") {
        self._menuOpen = menuOpen
        self._query = State(initialValue: initialQuery)
    }

    @FocusState private var queryFocused: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                logoHeader
                searchField
                sourceChips
                if let notice = IndexerNotice(indexer) {
                    IndexerNoticeCard(notice: notice)
                        .padding(.horizontal, Theme.Spacing.lg)
                        .padding(.bottom, Theme.Spacing.sm)
                }
                content
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    MenuToolbarButton(isOpen: $menuOpen)
                }
            }
        }
        .task(id: store.search.map { ObjectIdentifier($0) }) {
            if let client = store.search { await loadAnchorPerson(client) }
        }
        .onChange(of: store.imageUnderstandingEnabled) { _, on in
            // Results found by their pictures no longer stand once the feature is off.
            guard !on, store.statusSnapshot != nil, imagesOnly || results.contains(where: \.imageMatch) else { return }
            query = lastQuery
            Task { await runSearch() }
        }
        .task(id: results.map(\.documentId)) {
            if let found = try? await store.search?.documentPeople(ids: results.map(\.documentId)) { people = found }
        }
        .task(id: IndexerWatch(client: store.search.map { ObjectIdentifier($0) }, round: indexerRound)) {
            guard let client = store.search else { return }
            await watchIndexer(read: { try await client.indexerReadiness() }, update: { indexer = $0 })
        }
        .omnesisColorScheme()
        #if DEBUG
            .task(id: store.search.map { ObjectIdentifier($0) }) {
                guard store.search != nil, !hasSearched,
                      let demoQuery = ProcessInfo.processInfo.environment["DEMO_SEARCH_QUERY"],
                      !demoQuery.isEmpty else { return }
                query = demoQuery
                await runSearch()
            }
        #endif
    }

    /// Omnesis logo above the "Search" heading — Google-homepage feel.
    /// Placed in content (not the nav bar) so it has room to breathe.
    private var logoHeader: some View {
        VStack(spacing: 6) {
            Image("OmnesisLogo")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(height: 64)
                .foregroundStyle(AppBuild.isDemo ? Theme.brandLogoDemo : Theme.brandLogo)
            Text("Search")
                .scaledFont(size: 22, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Theme.Spacing.md)
        .padding(.bottom, Theme.Spacing.sm)
        .background(Theme.bgPrimary)
    }

    /// In-content search field. We don't use `.searchable` because that
    /// pins the input to the nav-bar drawer, which sits ABOVE the logo.
    /// Putting the field in the content area gets the logo → title →
    /// input order the user asked for.
    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(Theme.textMuted)
            TextField("Search your data", text: $query)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
                .submitLabel(.search)
                .focused($queryFocused)
                .onSubmit {
                    // Other words are a new search, which starts from every kind of result.
                    let sameWords = query.trimmingCharacters(in: .whitespacesAndNewlines) == lastQuery
                    Task { await runSearch(imagesOnly: imagesOnly && sameWords) }
                }
                .foregroundStyle(Theme.textPrimary)
                .accessibilityIdentifier("search.field")
            if !query.isEmpty {
                Button {
                    query = ""
                    queryFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.textMuted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Theme.bgSecondary)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, Theme.Spacing.lg)
        .padding(.bottom, Theme.Spacing.sm)
    }

    /// One chip per source type the user has. A chip is a view of the
    /// query: it reads as selected while the text holds its `source:`
    /// token, and tapping it adds or removes that token.
    @ViewBuilder
    private var sourceChips: some View {
        let chips = store.searchSourceChips
        if !chips.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(chips) { chip in
                        SourceFilterChip(
                            chip: chip,
                            selected: SourceFilterQuery.contains(chip.type, in: query),
                            store: store
                        ) { toggleSource(chip.type) }
                    }
                }
                .padding(.horizontal, Theme.Spacing.lg)
            }
            .padding(.bottom, Theme.Spacing.sm)
            .accessibilityIdentifier("search.sourceChips")
        }
    }

    /// Edit the query's `source:` token. With text already there, re-run
    /// the search; on an empty query only set the token and focus the field,
    /// so the user types what to look for (as the portal does).
    private func toggleSource(_ type: String) {
        let hadText = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        query = SourceFilterQuery.toggling(type, in: query)
        if hadText {
            Task { await runSearch(imagesOnly: imagesOnly) }
        } else {
            queryFocused = true
        }
    }

    private func showEmptyState() {
        results = []
        hasSearched = false
        imagesOnly = false
        loadError = nil
    }

    @ViewBuilder
    private var content: some View {
        if loading {
            LoadingSkeleton(style: .list, label: "Searching…").page
        } else if let loadError {
            GatewayErrorView(
                context: "run the search",
                error: loadError,
                onRetry: { Task { await runSearch(imagesOnly: imagesOnly) } }
            )
        } else if !hasSearched {
            SearchHelp(anchors: store.searchAnchors(person: anchorPerson)) { text in
                query = text
                Task { await runSearch() }
            }
        } else {
            ImageMatchBar(matches: lastResponse?.imageMatchesToOffer, imagesOnly: imagesOnly) { only in
                Task { await runSearch(imagesOnly: only) }
            }
            if results.isEmpty {
                emptyResultsState
            } else {
                resultsList
            }
        }
    }

    // MARK: - States

    private var emptyResultsState: some View {
        VStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 36))
                .foregroundStyle(Theme.textMuted)
            Text("No results")
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text("Nothing matched “\(lastQuery)”.")
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }

    private var resultsList: some View {
        let panels = SearchBreadcrumbFormatter.visiblePanels(results)
        return ScrollView {
            VStack(spacing: Theme.Spacing.md) {
                SearchFacetRows(facets: SearchFacets(results), store: store) { key, value in
                    query = SearchFacets.narrowed(query, key: key, value: value)
                    Task { await runSearch(imagesOnly: imagesOnly) }
                }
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
                if let response = lastResponse {
                    SearchPipelineFooter(response: response)
                }
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
        }
    }

    // MARK: - Network

    /// The owner's busiest contact, for the help's examples. The help stands without one.
    private func loadAnchorPerson(_ client: SearchClient) async {
        guard anchorPerson == nil,
              let busiest = try? await client.listPeoplePage(limit: 5).items.first(where: { !$0.isSelf }) else { return }
        anchorPerson = try? await client.getPerson(id: busiest.id)
    }

    private func runSearch(imagesOnly: Bool = false) async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            showEmptyState()
            return
        }
        guard let client = store.search else {
            loadError = URLError(.cannotConnectToHost)
            return
        }
        if IndexerNotice(indexer) != nil { indexerRound += 1 }
        loading = true
        loadError = nil
        lastQuery = trimmed
        self.imagesOnly = imagesOnly
        hasSearched = true
        defer { loading = false }
        do {
            let response = try await client.search(
                text: trimmed,
                limit: imagesOnly ? SearchClient.mostImageMatches : 30,
                graphContext: true,
                imagesOnly: imagesOnly
            )
            results = response.results
            lastResponse = response
        } catch {
            loadError = error
        }
    }
}

/// One search result row — title, source/type/date meta, a chunk-text
/// snippet, and the document's preview thumbnail when it has one. Mirrors
/// the portal's `result-card.js`.
@available(iOS 17.0, *)
struct SearchResultRow: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let item: SearchResultItem
    let store: AppStore

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            SourceIconView(sourceId: item.sourceId, store: store)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(displayTitle)
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                metaRow
                if item.imageMatch { ImageMatchBadge() }
                if stacksPicture { picture }
                if !item.chunkText.isEmpty {
                    Text(snippet)
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(3)
                }
                if let breakdown = item.scoreBreakdown, Self.showsScoreBreakdown {
                    ScoreBreakdownStrip(breakdown: breakdown)
                        .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !stacksPicture { picture }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
    }

    /// At accessibility text sizes a large picture beside the words would
    /// leave them too little room.
    private var stacksPicture: Bool {
        item.imageMatch && dynamicTypeSize.isAccessibilitySize
    }

    @ViewBuilder
    private var picture: some View {
        if let preview = item.preview {
            DocumentPreviewThumbnail(
                preview: preview,
                subject: DocumentPreviewSubject(documentType: item.documentType),
                size: item.imageMatch ? .match : .row
            )
            .padding(.top, 2)
        }
    }

    private var displayTitle: String {
        item.title.isEmpty ? "(untitled)" : item.title
    }

    /// "Gmail · Email · 3h ago · Alex Smith" — drop pieces that aren't
    /// available so we never show an empty separator. For file-like
    /// document types ("attachment" / "file") the doc-type label is
    /// replaced by a coloured file-type pill ("PDF", "DOCX", "ICS", …)
    /// to match the portal's `result-card.js`.
    @ViewBuilder
    private var metaRow: some View {
        if isFileLike {
            HStack(spacing: 6) {
                FileTypePill(mimeType: nil, filename: item.title)
                let parts = metaPartsExcludingDocLabel
                if !parts.isEmpty {
                    Text(parts.joined(separator: " · "))
                        .scaledFont(size: 11)
                        .foregroundStyle(Theme.textMuted)
                        .lineLimit(1)
                }
            }
        } else {
            let parts = metaParts
            if !parts.isEmpty {
                Text(parts.joined(separator: " · "))
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(1)
            }
        }
    }

    private var isFileLike: Bool {
        item.documentType == "attachment" || item.documentType == "file"
    }

    private var metaParts: [String] {
        var parts: [String] = []
        let type = sourceTypeFromId(item.sourceId)
        parts.append(store.sourceDisplayName(forType: type))
        if let label = docTypeLabel(item.documentType) { parts.append(label) }
        if let when = formatTimeAgo(item.sourceCreatedAt) { parts.append(when) }
        if let author = item.author, !author.isEmpty { parts.append(author) }
        return parts
    }

    /// Same as `metaParts`, minus the doc-type label — used when the
    /// file-type pill already carries the format.
    private var metaPartsExcludingDocLabel: [String] {
        var parts: [String] = []
        let type = sourceTypeFromId(item.sourceId)
        parts.append(store.sourceDisplayName(forType: type))
        if let when = formatTimeAgo(item.sourceCreatedAt) { parts.append(when) }
        if let author = item.author, !author.isEmpty { parts.append(author) }
        return parts
    }

    /// Trim runs of whitespace and cap length — chunk text is the raw
    /// indexed content with newlines, not pre-formatted prose.
    private var snippet: String {
        let collapsed = item.chunkText
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        if collapsed.count <= 240 { return collapsed }
        return String(collapsed.prefix(240)) + "…"
    }

    private static var showsScoreBreakdown: Bool {
        #if DEBUG
        ProcessInfo.processInfo.environment["DEMO_HIDE_SEARCH_DIAGNOSTICS"] != "1"
        #else
        true
        #endif
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Search — empty (tips)") {
    @Previewable @State var menuOpen = false
    return SearchView(menuOpen: $menuOpen)
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Search — source chips, one selected") {
    @Previewable @State var menuOpen = false
    return SearchView(menuOpen: $menuOpen, initialQuery: "invoice source:gmail")
        .environment(AppStore.preview(
            sources: PreviewMocks.searchChipSources,
            statusSnapshot: PreviewMocks.searchChipStatusSnapshot,
            sourceLabelByType: PreviewMocks.searchChipLabelByType
        ))
}

@available(iOS 17.0, *)
#Preview("Search — load error") {
    GatewayErrorView(
        context: "run the search",
        error: URLError(.cannotConnectToHost),
        onRetry: {}
    )
    .environment(AppStore.preview())
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Search — results") {
    NavigationStack {
        ScrollView {
            VStack(spacing: Theme.Spacing.md) {
                LazyVStack(spacing: 0) {
                    ForEach(Array(PreviewMocks.searchResults.enumerated()), id: \.element.id) { idx, item in
                        SearchResultRow(item: item, store: AppStore.preview())
                            .padding(.horizontal, Theme.Spacing.md)
                            .padding(.vertical, 10)
                        if idx < PreviewMocks.searchResults.count - 1 {
                            Divider().background(Theme.borderLight).padding(.leading, 44).padding(.trailing, Theme.Spacing.md)
                        }
                    }
                }
                SearchPipelineFooter(response: PreviewMocks.searchResponseVerbose)
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Search")
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Search — result from a source the gateway names") {
    NavigationStack {
        ScrollView {
            SearchResultRow(
                item: PreviewMocks.searchResultFromGatewayNamedSource,
                store: AppStore.preview(sourceLabelByType: PreviewMocks.gatewayNamedSourceLabels)
            )
            .padding(.horizontal, Theme.Spacing.md)
            .padding(.vertical, 10)
            .padding(.horizontal, Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Search")
    }
    .environment(AppStore.preview(sourceLabelByType: PreviewMocks.gatewayNamedSourceLabels))
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Search — results with previews") {
    NavigationStack {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(PreviewMocks.searchResultsWithPreviews) { item in
                    SearchResultRow(item: item, store: AppStore.preview())
                        .padding(.horizontal, Theme.Spacing.md)
                        .padding(.vertical, 10)
                    Divider().background(Theme.borderLight).padding(.leading, 44).padding(.trailing, Theme.Spacing.md)
                }
            }
            .padding(.horizontal, Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Search")
    }
    .environment(AppStore.preview())
    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Search — pipeline footer only") {
    ScrollView {
        SearchPipelineFooter(response: PreviewMocks.searchResponseVerbose)
            .padding()
    }
    .background(Theme.bgPrimary.ignoresSafeArea())
    .preferredColorScheme(.dark)
}
#endif
#endif
