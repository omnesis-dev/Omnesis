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
    @State private var choosingSources = false
    @State private var query = ""
    @State private var results: [SearchResultItem] = []
    @State private var searching = false
    @State private var verbose = false
    @State private var diagnostics: DesktopSearchDiagnostics?
    @State private var searchTask: Task<Void, Never>?
    @State private var searchAttempt: UUID?
    @State private var error: String?
    @State private var completedQuery: String?
    /// How many items a picture matched; nil from a library that does not count them.
    @State private var imageMatches: Int?
    /// The results shown are only those a picture matched.
    @State private var imagesOnly = false
    /// Where the shown results end, and whether there are more.
    @State private var paging: DesktopSearchPaging?
    /// What the library could not read in the search, such as a date.
    @State private var notices: [DesktopSearchAnswer.Notice] = []
    @State private var readiness: DesktopSearchReadiness?
    @State private var completedTerms: [String] = []
    @State private var selectedTypes: Set<String> = []
    @FocusState private var searchFocused: Bool

    init(
        initialQuery: String = "",
        initialCompletedQuery: String? = nil,
        initialResults: [SearchResultItem] = [],
        initialDiagnostics: DesktopSearchDiagnostics? = nil,
        initialImageMatches: Int? = nil,
        context: DesktopAPIContext? = nil
    ) {
        self.context = context
        _query = State(initialValue: initialQuery)
        _completedQuery = State(initialValue: initialCompletedQuery)
        _results = State(initialValue: initialResults)
        _diagnostics = State(initialValue: initialDiagnostics)
        _verbose = State(initialValue: initialDiagnostics != nil)
        _imageMatches = State(initialValue: initialImageMatches)
        _completedTerms = State(initialValue: DesktopHighlight.terms(initialCompletedQuery ?? ""))
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The person's words with a filter for each chosen source. A source alone lists what it holds.
    private var request: String {
        Self.request(query: trimmedQuery, types: selectedTypes)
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
        .onChange(of: store.deletedDocuments) { results.removeAll { store.deletedDocuments.contains($0.documentId) } }
        .onChange(of: trimmedQuery) {
            if trimmedQuery.isEmpty { reset() }
        }
        .onChange(of: store.imageUnderstanding) {
            // The library finds pictures, or stops finding them, by what they show.
            if completedQuery != nil || searching, !request.isEmpty { submit() }
        }
        .task(id: context?.id) {
            readiness = nil
            if let context { await DesktopSearchReadiness.follow(context) { readiness = $0 } }
        }
        .toolbar {
            Button("Focus Search", systemImage: "magnifyingglass") { searchFocused = true }.keyboardShortcut("f").help("Focus Search")
                .buttonStyle(.automatic)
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
                    .disabled(searching || request.isEmpty)
                    .accessibilityIdentifier("library-search-submit")
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if !sourceTypes.isEmpty || !selectedTypes.isEmpty { sourceFilters }
                Spacer(minLength: 0)
                Toggle("Show search diagnostics", isOn: $verbose)
                    .toggleStyle(.desktopCheckbox).font(DesktopDesignTokens.Typography.metadata)
                    .accessibilityIdentifier("library-search-diagnostics")
                    .onChange(of: verbose) {
                        diagnostics = nil
                        if completedQuery == trimmedQuery || searching { submit(imagesOnly: imagesOnly) }
                    }
            }
        }
    }

    private var sourceFilters: some View {
        HStack(spacing: 8) {
            Button("Sources", systemImage: "line.3.horizontal.decrease") { choosingSources = true }
                .buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("library-search-sources")
                .popover(isPresented: $choosingSources, arrowEdge: .bottom) {
                    DesktopSearchSourcePicker(sources: sourceTypes, selected: selectedTypes, toggle: toggle)
                }
            if !selectedTypes.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(selectedTypes.sorted(), id: \.self) { type in
                            let source = store.sourceIdentity(type: type)
                            DesktopFilterChip(title: source.name, art: source.art, selected: true, removable: true) {
                                toggle(type)
                            }.accessibilityLabel("Remove \(source.name)")
                        }
                    }
                }.frame(height: 32)
                if selectedTypes.count > 1 {
                    Button("Clear All") { select([]) }.buttonStyle(DesktopButtonStyle())
                        .accessibilityLabel("Clear all source filters")
                }
            }
        }
    }

    /// Everything below the header scrolls, so a long message never pushes the query field or the Search button out of
    /// the window. Each search starts from the top.
    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                if let readiness { DesktopSearchReadinessCard(readiness: readiness) }
                state
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth, alignment: .leading)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
            .frame(maxWidth: .infinity)
        }
        .id(searchAttempt)
    }

    @ViewBuilder
    private var state: some View {
        if let error {
            failure(error)
        } else if searching {
            DesktopLoadingRows(count: 5).accessibilityLabel("Searching")
        } else if !results.isEmpty {
            found
        } else if let completedQuery {
            if let diagnostics, verbose { DesktopSearchDiagnosticsView(diagnostics: diagnostics) }
            nothingFound(completedQuery)
            if notices.contains(where: \.isError) { DesktopSearchSyntax(source: store.sources.first, search: tryExample) }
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
            DesktopSearchGuide(source: store.sources.first, search: tryExample)
        }
    }

    private func failure(_ message: String) -> some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: DesktopStatusKind.failed.symbol).foregroundStyle(DesktopTheme.danger)
                .font(.system(size: 18, weight: .semibold)).accessibilityHidden(true)
            Text(message).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .accessibilityIdentifier("library-search-error")
            Spacer(minLength: 0)
            Button("Try Again") { submit(imagesOnly: imagesOnly) }
                .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("search-retry")
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.danger.opacity(0.4)))
    }

    private var found: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let diagnostics, verbose {
                DesktopSearchDiagnosticsView(diagnostics: diagnostics).padding(.bottom, DesktopDesignTokens.Space.medium)
            }
            Text(DesktopSearchPaging.title(count: results.count, complete: paging?.complete ?? true))
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .padding(.leading, DesktopDesignTokens.Space.xSmall)
                .accessibilityIdentifier("search-count")
            pictureMatches
            DesktopRowList(items: results) { result in
                DesktopSearchResultRow(
                    result: result,
                    terms: completedTerms,
                    source: store.sourceIdentity(result.sourceId),
                    context: context,
                    scores: verbose ? DesktopSearchDiagnostics.scores(result.scoreBreakdown) : ""
                ) {
                    navigator?.open(.document(DesktopDocumentSelection(
                        id: result.documentId,
                        title: result.title,
                        originalURL: (result.sourceUrl ?? result.appUrl).flatMap(URL.init(string:))
                    )))
                }
            }
            .documentPictures(known: DocumentPictures(previews: Dictionary(
                results.compactMap { result in result.preview.map { (result.documentId, $0) } }, uniquingKeysWith: { first, _ in first }
            )))
            if let paging, !paging.complete {
                DesktopSearchMore(more: paging.more) { searchTask = context?.run { _ in await loadMore() } }
                    .padding(.top, DesktopDesignTokens.Space.small)
            }
        }
    }

    private func tryExample(_ example: String) {
        query = example
        searchFocused = true
        submit()
    }

    @ViewBuilder private func nothingFound(_ query: String) -> some View {
        let onlyPictures = store.imageUnderstanding && !imagesOnly && (imageMatches ?? 0) > 0
        pictureMatches
        DesktopEmptyState(
            symbol: "text.magnifyingglass",
            title: query.isEmpty ? "Nothing in these sources yet" : onlyPictures ? "Only pictures match “\(query)”" : "No results for “\(query)”",
            message: Self.nothingAdvice(notices, filtered: !selectedTypes.isEmpty)
        ) {
            if !selectedTypes.isEmpty, !query.isEmpty {
                Button("Search Every Source") {
                    select([])
                }.buttonStyle(DesktopButtonStyle())
            }
        }
    }

    static func nothingAdvice(_ notices: [DesktopSearchAnswer.Notice], filtered: Bool) -> String {
        if notices.contains(where: \.ownerUnknown) {
            return "Omnesis doesn’t know which person is you yet. Tell it in People."
        }
        return filtered ? "Try fewer words, or search every source." : "Try fewer or different words, or a person’s name."
    }

    /// Pictures the top of the results leaves out, and the way to see only those, then everything again.
    @ViewBuilder
    private var pictureMatches: some View {
        if store.imageUnderstanding, let line = Self.pictureLine(matches: imageMatches, results: results, only: imagesOnly) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Label(line, systemImage: "photo").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .accessibilityIdentifier("search-pictures")
                Button(imagesOnly ? "Show All Results" : "Show Only Pictures") { submit(imagesOnly: !imagesOnly) }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("search-pictures-toggle")
            }
            .padding(.leading, DesktopDesignTokens.Space.xSmall)
        }
    }

    static func pictureLine(matches: Int?, results: [SearchResultItem], only: Bool) -> String? {
        if only { return "Showing only pictures" }
        guard let matches, matches > results.prefix(10).filter(\.imageMatch).count else { return nil }
        return matches == 1 ? "1 picture matches" : "\(matches.formatted()) pictures match"
    }

    private func toggle(_ type: String) {
        select(selectedTypes.symmetricDifference([type]))
    }

    private func select(_ types: Set<String>) {
        selectedTypes = types
        // A search already shown or still running is repeated with the new choice of sources. Without words, the
        // sources are the search.
        if request.isEmpty { reset() }
        else if completedQuery != nil || searching || error != nil || trimmedQuery.isEmpty { submit(imagesOnly: imagesOnly) }
    }

    private func reset() {
        searchAttempt = nil
        searchTask?.cancel()
        searching = false
        results = []
        completedQuery = nil
        paging = nil
        notices = []
        imageMatches = nil
        imagesOnly = false
        diagnostics = nil
        error = nil
    }

    /// Starts a search, replacing one still running.
    private func submit() {
        submit(imagesOnly: false)
    }

    private func submit(imagesOnly: Bool) {
        searchTask?.cancel()
        searchTask = context?.run { _ in await search(imagesOnly: imagesOnly) }
    }

    /// The query as typed, plus one `source:` token per chosen chip; several tokens OR together.
    static func request(query: String, types: Set<String>) -> String {
        ([query] + types.sorted().map { "source:\($0)" }).filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func search(imagesOnly: Bool) async {
        guard !Task.isCancelled, let context, context.isCurrent else { return }
        let searched = trimmedQuery
        let text = request
        guard !text.isEmpty else { return }
        let attempt = UUID()
        searchAttempt = attempt
        searching = true
        error = nil
        defer { if searchAttempt == attempt { searching = false } }
        do {
            let detailed = verbose
            let answer = try await ask(text, limit: DesktopSearchPaging.page, imagesOnly: imagesOnly, detailed: detailed, context: context)
            let response = answer.response
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            diagnostics = detailed ? DesktopSearchDiagnostics(response) : nil
            results = response.results
            paging = DesktopSearchPaging(text: text, imagesOnly: imagesOnly, found: response.results.count)
            notices = answer.notices
            imageMatches = answer.imageMatches
            self.imagesOnly = imagesOnly
            completedQuery = searched
            completedTerms = DesktopHighlight.terms(searched)
            AccessibilityNotification.Announcement(DesktopSearchPaging.title(count: results.count, complete: true)).post()
        } catch {
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            results = []
            paging = nil
            let message = DesktopPlainFailure.message(error, fallback: "Search could not finish. Try again.")
            self.error = message
            AccessibilityNotification.Announcement(message).post()
        }
    }

    private func ask(
        _ text: String, limit: Int, imagesOnly: Bool, detailed: Bool, context: DesktopAPIContext
    ) async throws
        -> DesktopSearchAnswer {
        let body = Self.requestBody(text, limit: limit, imagesOnly: imagesOnly, detailed: detailed)
        return try await context.request("POST", "search", body: body)
    }

    /// The Mac's time zone goes along, so "last week" means the days its owner
    /// sees even when the library is on another computer.
    static func requestBody(
        _ text: String, limit: Int, imagesOnly: Bool, detailed: Bool, timeZone: TimeZone = .current
    )
        -> [String: Any] {
        var body: [String: Any] = ["text": text, "limit": limit, "verbose": detailed]
        if imagesOnly { body["imagesOnly"] = true }
        if let zone = SearchClient.searchTimeZone(timeZone) { body["timeZone"] = zone }
        return body
    }

    private func loadMore() async {
        guard !Task.isCancelled, let context, context.isCurrent, !searching, let shown = paging, !shown.complete,
              shown.more != .loading else { return }
        let attempt = searchAttempt
        let limit = results.count + DesktopSearchPaging.page
        paging?.more = .loading
        do {
            let answer = try await ask(shown.text, limit: limit, imagesOnly: shown.imagesOnly, detailed: verbose, context: context)
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent, var paging else { return }
            results = paging.adding(answer.response.results, to: results, limit: limit)
            self.paging = paging
        } catch {
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            paging?.more = .failed
        }
    }
}

/// A search's answer, with how many items a picture matched and what the library could not read in the search.
struct DesktopSearchAnswer: Decodable {
    struct Notice: Decodable, Equatable {
        let level: String?
        let message: String?
        var filter: String?
        var token: String?

        var isError: Bool {
            level == "error"
        }

        /// `from:me` and its kin found nobody, because the library does not know who its owner is.
        var ownerUnknown: Bool {
            isError && filter == "person" && token?.lowercased().hasSuffix(":me") == true
        }
    }

    let response: SearchResponse
    let imageMatches: Int?
    let notices: [Notice]

    private enum CodingKeys: String, CodingKey { case imageMatches, notices }

    init(from decoder: Decoder) throws {
        response = try SearchResponse(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        imageMatches = try container.decodeIfPresent(Int.self, forKey: .imageMatches)
        notices = try container.decodeIfPresent([Notice].self, forKey: .notices) ?? []
    }
}

/// One result: source icon, title, a two-line snippet with the matched words emphasised, then
/// source, date and author.
struct DesktopSearchResultRow: View {
    @Environment(DesktopStore.self) private var store: DesktopStore?
    let result: SearchResultItem
    let terms: [String]
    let source: DesktopSourceIdentity
    var context: DesktopAPIContext?
    /// The ranks and scores behind the result, while diagnostics are shown.
    var scores = ""
    let open: () -> Void
    @State private var hovered = false

    private var metadata: String {
        [source.name, DesktopFriendlyDate.short(DesktopFriendlyDate.parse(result.sourceCreatedAt)), result.author]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Whether the text says nothing the title does not: an item with no text of its own is kept as
    /// its title, after the name of its type.
    static func repeatsTitle(_ result: SearchResultItem) -> Bool {
        func words(_ text: String) -> String {
            text.lowercased().split { $0.isWhitespace || $0 == "#" }.joined(separator: " ")
        }
        guard !result.title.isEmpty else { return false }
        let rest = words(words(result.chunkText).replacingOccurrences(of: words(result.title), with: ""))
        return rest.isEmpty || rest == result.documentType.lowercased()
    }

    var body: some View {
        let understands = store?.imageUnderstanding == true
        let matched = understands && result.imageMatch
        let snippet = understands && Self.repeatsTitle(result) ? "" : DesktopHighlight.snippet(result.chunkText, terms: terms)
        Button(action: open) {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                DesktopDocumentIcon(documentId: result.documentId, context: context, size: 40, pictureSize: 40) {
                    DesktopIdentityIcon(art: source.art, size: 28)
                }.padding(.top, 2)
                VStack(alignment: .leading, spacing: 4) {
                    Text(result.title.isEmpty ? "Untitled" : result.title)
                        .font(DesktopDesignTokens.Typography.body.weight(.semibold)).foregroundStyle(DesktopTheme.ink)
                        .lineLimit(1)
                    if !snippet.isEmpty {
                        Text(DesktopHighlight.attributed(snippet, terms: terms))
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .lineLimit(2).multilineTextAlignment(.leading)
                    }
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if matched { DesktopImageMatchBadge() }
                        Text(metadata).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
                    }
                    if !scores.isEmpty {
                        Text(scores).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
                            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: DesktopDesignTokens.Space.small)
                // With Image Understanding the picture stands in for the icon instead.
                if !understands { DesktopPreviewThumbnail(preview: result.preview, context: context) { EmptyView() } }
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
        .accessibilityValue([snippet, matched ? DesktopImageMatchBadge.label : "", metadata, scores].filter { !$0.isEmpty }
            .joined(separator: ", "))
        .accessibilityIdentifier("search-document-" + result.documentId)
    }
}

/// Says a result was found by what its picture shows, not by its words.
struct DesktopImageMatchBadge: View {
    static let label = "Matched by picture"

    var body: some View {
        Label(Self.label, systemImage: "photo")
            .font(DesktopDesignTokens.Typography.caption.weight(.medium)).foregroundStyle(DesktopTheme.accent)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(DesktopTheme.accent.opacity(0.12), in: Capsule())
            .fixedSize()
    }
}

/// Lays children out left to right and wraps onto new lines, like words in a paragraph.
struct DesktopFlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for item in row.items {
                subviews[item.index].place(at: CGPoint(x: x, y: y), proposal: item.proposal)
                x += item.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var items: [(index: Int, proposal: ProposedViewSize, width: CGFloat)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            // A capped chip can report its single-line ideal height until it receives a concrete
            // width. Measure and place with the same width so wrapped labels reserve every line.
            let idealWidth = subviews[index].sizeThatFits(.unspecified).width
            let proposal = ProposedViewSize(width: min(width, idealWidth), height: nil)
            let size = subviews[index].sizeThatFits(proposal)
            if !current.items.isEmpty, current.width + spacing + size.width > width {
                rows.append(current)
                current = Row()
            }
            current.width += (current.items.isEmpty ? 0 : spacing) + size.width
            current.height = max(current.height, size.height)
            current.items.append((index, proposal, size.width))
        }
        if !current.items.isEmpty { rows.append(current) }
        return rows
    }
}

/// A query example runs through the same field, source chips and transport as a typed search.
private struct DesktopSearchGuide: View {
    let source: DesktopSource?
    let search: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text("Find something in your data").font(DesktopDesignTokens.Typography.pageTitle)
            Text("Start with a few words, a person or a date. Use filters to narrow the results.")
                .foregroundStyle(DesktopTheme.secondary)
            DesktopFlowLayout(spacing: 8) {
                Button("From last week") { search(#"after:"last week""#) }
                    .accessibilityIdentifier("search-example-week")
                Button("From me") { search("from:me") }
                Button("Your notes") { search("type:note") }
            }.buttonStyle(DesktopButtonStyle())
            Divider()
            DesktopSearchSyntax(source: source, search: search)
        }
        .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
        .padding(.vertical, DesktopDesignTokens.Layout.pageMargin)
        .frame(maxWidth: .infinity)
    }
}

/// The filters a search understands, folded away until they are asked for.
private struct DesktopSearchSyntax: View {
    let source: DesktopSource?
    let search: (String) -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Button { expanded.toggle() } label: {
                Label("Search Filters and Syntax", systemImage: expanded ? "chevron.down" : "chevron.right")
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(DesktopTheme.secondary)
            .accessibilityIdentifier("search-guide-toggle")
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded { filters }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var filters: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            example("from:Maya", "Match part of a sender’s name, ignoring case.")
            example("from:maya@example.com", "Match an exact email address, phone number or the word me.")
            example("to:me", "Find messages sent to you and events you were invited to.")
            example(#"with:"Maya Reeves""#, "Match any role, including mentions. Quote names with spaces.")
            example("from:Maya to:Jamie", "Find messages Maya sent to Jamie.")
            example(
                "type:email",
                "Try event, note, conversation, file, attachment, task, contact, bookmark, webpage, " +
                    "browsing-history, activity, document, reminder or project."
            )
            if let source {
                example("source:" + source.id, "Search one source by its exact ID.")
                example("source:" + source.type, "Search all accounts of this type. A provider name includes all its sources.")
            }
            example(#"after:"last week""#, "Also try today, yesterday, “last month” or “last year”.")
            example("before:2026-01-01", "Use a date in YYYY-MM-DD format without a time or time zone.")
            example("#work", "Match a tag. You can also write tag:work.")
            Text("Repeat a filter to match either value. Different filters must all match. Quote a phrase for an exact match. " +
                "The words AND, OR and NOT aren’t supported as operators.")
                .foregroundStyle(DesktopTheme.secondary)
        }
    }

    private func example(_ query: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Button { search(query) } label: { Text(verbatim: query).monospaced() }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.accent)
            Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }
    }
}
