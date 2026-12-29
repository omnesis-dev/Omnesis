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
        .onChange(of: trimmedQuery) {
            if trimmedQuery.isEmpty {
                searchAttempt = nil
                searchTask?.cancel()
                searching = false
                results = []
                completedQuery = nil
                imageMatches = nil
                imagesOnly = false
                diagnostics = nil
                error = nil
            }
        }
        .onChange(of: store.imageUnderstanding) {
            // The library finds pictures, or stops finding them, by what they show.
            if completedQuery != nil || searching, !trimmedQuery.isEmpty { submit() }
        }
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
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if !sourceTypes.isEmpty || !selectedTypes.isEmpty { sourceFilters }
                Spacer(minLength: 0)
                Toggle("Show search diagnostics", isOn: $verbose)
                    .toggleStyle(.checkbox).font(DesktopDesignTokens.Typography.metadata)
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
                    Button("Clear all") { select([]) }.buttonStyle(.link)
                        .accessibilityLabel("Clear all source filters")
                }
            }
        }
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
                if let diagnostics, verbose {
                    ScrollView {
                        VStack(spacing: DesktopDesignTokens.Space.section) {
                            DesktopSearchDiagnosticsView(diagnostics: diagnostics)
                            nothingFound(completedQuery)
                        }
                        .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth)
                        .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                        .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
                        .frame(maxWidth: .infinity)
                    }
                } else {
                    nothingFound(completedQuery)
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
                DesktopSearchGuide(source: store.sources.first) { example in
                    query = example
                    searchFocused = true
                    submit()
                }
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    if let diagnostics, verbose {
                        DesktopSearchDiagnosticsView(diagnostics: diagnostics).padding(.bottom, DesktopDesignTokens.Space.medium)
                    }
                    Text(results.count == 1 ? "1 result" : "\(results.count) results")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .padding(.leading, DesktopDesignTokens.Space.xSmall)
                    pictureMatches
                    DesktopRowList(items: results) { result in
                        DesktopSearchResultRow(result: result, terms: completedTerms, source: store.sourceIdentity(result.sourceId), context: context,
                                               scores: verbose ? DesktopSearchDiagnostics.scores(result.scoreBreakdown) : "") {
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
                }
                .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
                .frame(maxWidth: .infinity)
            }
            .opacity(searching ? 0.6 : 1)
        }
    }

    private func nothingFound(_ query: String) -> some View {
        DesktopEmptyState(
            symbol: "text.magnifyingglass",
            title: "No results for “\(query)”",
            message: selectedTypes.isEmpty
                ? "Try fewer or different words, or a person’s name."
                : "Try fewer words, or search every source."
        ) {
            if !selectedTypes.isEmpty {
                Button("Search every source") {
                    select([])
                }.buttonStyle(DesktopButtonStyle())
            }
        }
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
        // A search already shown or still running is repeated with the new choice of sources.
        if completedQuery != nil || searching, !trimmedQuery.isEmpty { submit(imagesOnly: imagesOnly) }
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
        ([query] + types.sorted().map { "source:\($0)" }).joined(separator: " ")
    }

    private func search(imagesOnly: Bool) async {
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
            let detailed = verbose
            var body: [String: Any] = ["text": text, "limit": imagesOnly ? 50 : 30, "verbose": detailed]
            if imagesOnly { body["imagesOnly"] = true }
            let answer: DesktopSearchAnswer = try await context.request("POST", "search", body: body)
            let response = answer.response
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            diagnostics = detailed ? DesktopSearchDiagnostics(response) : nil
            results = response.results
            imageMatches = answer.imageMatches
            self.imagesOnly = imagesOnly
            completedQuery = searched
            completedTerms = DesktopHighlight.terms(searched)
        } catch {
            guard searchAttempt == attempt, !Task.isCancelled, context.isCurrent else { return }
            results = []
            self.error = DesktopPlainFailure.message(error, fallback: "Search could not finish. Try again.")
        }
    }
}

/// A search's answer, with how many items a picture matched.
struct DesktopSearchAnswer: Decodable {
    let response: SearchResponse
    let imageMatches: Int?

    private enum CodingKeys: String, CodingKey { case imageMatches }

    init(from decoder: Decoder) throws {
        response = try SearchResponse(from: decoder)
        imageMatches = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent(Int.self, forKey: .imageMatches)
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
    @State private var expanded = false

    var body: some View {
        ScrollView {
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
                Button { expanded.toggle() } label: {
                    Label("Search filters and syntax", systemImage: expanded ? "chevron.down" : "chevron.right")
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("search-guide-toggle")
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded { filters }
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(DesktopDesignTokens.Layout.pageMargin)
            .frame(maxWidth: .infinity)
        }
    }

    private var filters: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            example("from:Maya", "Match part of a sender’s name, ignoring case.")
            example("from:maya@example.com", "Match an exact email address, phone number or the word me.")
            example("to:me", "Find messages sent to you and events you were invited to.")
            example(#"with:"Maya Reeves""#, "Match any role, including mentions. Quote names with spaces.")
            example("from:Maya to:Jamie", "Find messages Maya sent to Jamie.")
            example("type:email", "Try event, note, conversation, file, attachment, task, contact, bookmark, webpage, " +
                "browsing-history, activity, document, reminder or project.")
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
