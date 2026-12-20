// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// Search: one large field, source chips with their icons, and result rows that open the reader.
struct DesktopSearchView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var moreFiltersBelow = true
    private static let filterHeight: CGFloat = 112
    @State private var query = ""
    @State private var results: [SearchResultItem] = []
    @State private var searching = false
    @State private var searchTask: Task<Void, Never>?
    @State private var searchAttempt: UUID?
    @State private var error: String?
    @State private var completedQuery: String?
    @State private var completedTerms: [String] = []
    @State private var selectedTypes: Set<String> = []
    @FocusState private var searchFocused: Bool

    init(
        initialQuery: String = "",
        initialCompletedQuery: String? = nil,
        initialResults: [SearchResultItem] = [],
        context: DesktopAPIContext? = nil
    ) {
        self.context = context
        _query = State(initialValue: initialQuery)
        _completedQuery = State(initialValue: initialCompletedQuery)
        _results = State(initialValue: initialResults)
        _completedTerms = State(initialValue: DesktopHighlight.terms(initialCompletedQuery ?? ""))
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Source families the library holds, by name.
    private var sourceTypes: [DesktopSourceIdentity] {
        var seen = Set<String>()
        return store.sources.compactMap { source in
            guard seen.insert(source.type).inserted else { return nil }
            return store.sourceIdentity(type: source.type)
        }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.top, DesktopDesignTokens.Space.section)
                .padding(.bottom, DesktopDesignTokens.Space.regular)
                .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth + 2 * DesktopDesignTokens.Layout.wideMargin, alignment: .leading)
                .frame(maxWidth: .infinity)
            // A window probes the minimum at zero width. The empty message can wrap to
            // a character per line there and push the entire split view above the window.
            content.frame(maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle("Search")
        .onAppear { searchFocused = true }
        .toolbar {
            Button("Focus search", systemImage: "magnifyingglass") { searchFocused = true }.keyboardShortcut("f").help("Focus search")
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Search").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopSearchField(
                    prompt: "Search your library",
                    text: $query,
                    focused: $searchFocused,
                    identifier: "library-search-input",
                    onSubmit: submit
                )
                Button("Search", action: submit)
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(searching || trimmedQuery.isEmpty)
                    .accessibilityIdentifier("library-search-submit")
            }
            if !sourceTypes.isEmpty {
                // Keep the field and results reachable when many source families wrap.
                ViewThatFits(in: .vertical) {
                    sourceFilters.fixedSize(horizontal: false, vertical: true)
                    ScrollView {
                        sourceFilters
                            .onGeometryChange(for: Bool.self) { geometry in
                                geometry.frame(in: .scrollView).maxY > Self.filterHeight + 1
                            } action: { moreFiltersBelow = $0 }
                    }
                    .frame(height: Self.filterHeight)
                    .mask {
                        VStack(spacing: 0) {
                            Color.black
                            if moreFiltersBelow && !reduceTransparency {
                                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                                    .frame(height: 18)
                            }
                        }
                    }
                    .accessibilityIdentifier("library-search-filters-scroll")
                }
                .frame(maxHeight: Self.filterHeight, alignment: .top)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var sourceFilters: some View {
        DesktopFlowLayout(spacing: 6) {
            ForEach(sourceTypes, id: \.type) { source in
                DesktopFilterChip(title: source.name, art: source.art, selected: selectedTypes.contains(source.type)) {
                    toggle(source.type)
                }
            }
        }.accessibilityElement(children: .contain).accessibilityLabel("Only search in")
    }

    @ViewBuilder
    private var content: some View {
        if let error {
            // The error replaces the results area and scrolls on its own, so a long message never
            // pushes the query field or the Search button out of the window.
            ScrollView {
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                    Image(systemName: DesktopStatusKind.failed.symbol).foregroundStyle(DesktopTheme.danger)
                        .font(.system(size: 18, weight: .semibold)).accessibilityHidden(true)
                    Text(error).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .accessibilityIdentifier("library-search-error")
                    Spacer(minLength: 0)
                }
                .padding(DesktopDesignTokens.Space.regular)
                .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.danger.opacity(0.4)))
                .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.bottom, DesktopDesignTokens.Layout.pageMargin)
                .frame(maxWidth: .infinity)
            }.accessibilityIdentifier("library-search-error-scroll")
        } else if searching {
            DesktopLoadingRows(count: 5)
                .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .frame(maxWidth: .infinity)
                .accessibilityLabel("Searching")
        } else if results.isEmpty {
            if let completedQuery {
                DesktopEmptyState(
                    symbol: "text.magnifyingglass",
                    title: "No results for “\(completedQuery)”",
                    message: selectedTypes.isEmpty
                        ? "Try fewer or different words, or a person’s name."
                        : "Try fewer words, or search every source."
                ) {
                    if !selectedTypes.isEmpty {
                        Button("Search every source") {
                            selectedTypes = []
                            submit()
                        }.buttonStyle(DesktopButtonStyle())
                    }
                }
            } else if store.sourcesLoaded, store.sources.isEmpty {
                DesktopEmptyState(
                    symbol: "magnifyingglass",
                    title: "Search your mail, notes and files",
                    message: store.state.usesLibraryOnly
                        ? DesktopSourceSetupAction.useOnlyMessage
                        : "Choose a source to make it searchable. Your originals stay where they are."
                ) {
                    DesktopSourceSetupAction()
                }
            } else {
                DesktopEmptyState(
                    symbol: "magnifyingglass",
                    title: "Find anything in your library",
                    message: sourceTypes.isEmpty
                        ? "Type a few words, a name or a date, then press Return."
                        : "Type a few words, a name or a date, then press Return. Choose a source above to search only there."
                )
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    Text(results.count == 1 ? "1 result" : "\(results.count) results")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .padding(.leading, DesktopDesignTokens.Space.xSmall)
                    DesktopRowList(items: results) { result in
                        DesktopSearchResultRow(result: result, terms: completedTerms, source: store.sourceIdentity(result.sourceId), context: context) {
                            navigator?.open(.document(DesktopDocumentSelection(
                                id: result.documentId,
                                title: result.title,
                                originalURL: (result.sourceUrl ?? result.appUrl).flatMap(URL.init(string:))
                            )))
                        }
                    }
                }
                .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
                .frame(maxWidth: .infinity)
            }
            .opacity(searching ? 0.6 : 1)
        }
    }

    private func toggle(_ type: String) {
        if selectedTypes.contains(type) { selectedTypes.remove(type) } else { selectedTypes.insert(type) }
        // A search already shown or still running is repeated with the new choice of sources.
        if completedQuery != nil || searching, !trimmedQuery.isEmpty { submit() }
    }

    /// Starts a search, replacing one still running.
    private func submit() {
        searchTask?.cancel()
        searchTask = context?.run { _ in await search() }
    }

    /// The query as typed, plus one `source:` token per chosen chip; several tokens OR together.
    static func request(query: String, types: Set<String>) -> String {
        ([query] + types.sorted().map { "source:\($0)" }).joined(separator: " ")
    }

    private func search() async {
        guard !Task.isCancelled, let context, context.isCurrent else { return }
        let searched = trimmedQuery
        guard !searched.isEmpty else { return }
        let attempt = UUID()
        searchAttempt = attempt
        searching = true
        error = nil
        defer { if searchAttempt == attempt { searching = false } }
        do {
            let text = Self.request(query: searched, types: selectedTypes)
            let response = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                return try await client.search(text: text, limit: 30, verbose: false)
            }
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            results = response.results
            completedQuery = searched
            completedTerms = DesktopHighlight.terms(searched)
        } catch {
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            results = []
            self.error = DesktopPlainFailure.message(error, fallback: "Search could not finish. Try again.")
        }
    }
}

/// One result: source icon, title, a two-line snippet with the matched words emphasised, then
/// source, date and author.
struct DesktopSearchResultRow: View {
    let result: SearchResultItem
    let terms: [String]
    let source: DesktopSourceIdentity
    var context: DesktopAPIContext?
    let open: () -> Void
    @State private var hovered = false

    private var metadata: String {
        [source.name, DesktopFriendlyDate.short(DesktopFriendlyDate.parse(result.sourceCreatedAt)), result.author]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        let snippet = DesktopHighlight.snippet(result.chunkText, terms: terms)
        Button(action: open) {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                DesktopIdentityIcon(art: source.art, size: 28).padding(.top, 2)
                VStack(alignment: .leading, spacing: 4) {
                    Text(result.title.isEmpty ? "Untitled" : result.title)
                        .font(DesktopDesignTokens.Typography.body.weight(.semibold)).foregroundStyle(DesktopTheme.ink)
                        .lineLimit(1)
                    if !snippet.isEmpty {
                        Text(DesktopHighlight.attributed(snippet, terms: terms))
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .lineLimit(2).multilineTextAlignment(.leading)
                    }
                    Text(metadata).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
                }
                Spacer(minLength: DesktopDesignTokens.Space.small)
                DesktopPreviewThumbnail(preview: result.preview, context: context) { EmptyView() }
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .padding(.top, 6).accessibilityHidden(true)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
            .background(hovered ? DesktopTheme.hover : .clear, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel("Read \(result.title)")
        .accessibilityValue([snippet, metadata].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityIdentifier("search-document-" + result.documentId)
    }
}

/// Lays children out left to right and wraps onto new lines, like words in a paragraph.
struct DesktopFlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
