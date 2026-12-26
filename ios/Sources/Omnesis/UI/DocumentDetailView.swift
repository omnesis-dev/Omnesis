// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Inspection consumes body links locally; ordinary detail keeps its inherited handler unchanged.
func documentInspectionURLAction(readOnly: Bool, original: OpenURLAction) -> OpenURLAction {
    readOnly ? OpenURLAction { _ in .discarded } : original
}

/// The anchors of the item rows a document screen currently shows.
final class DocumentRowsOnScreen {
    var anchors: Set<String> = []
}

/// Single-document view shown when the user taps a search result or a
/// recent-document row. Loads the full doc + people + attachments via
/// the SearchClient, renders the body, and offers tap-through to the
/// child attachment docs.
///
/// Showing a `presetTitle` while the body is loading avoids the screen
/// flashing a generic "Loading…" header right after the user tapped a
/// row that already displayed the title.
@available(iOS 17.0, *)
struct DocumentDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    let documentId: String
    var presetTitle: String?
    /// Called after a successful privacy delete so a parent list can drop
    /// the row in place. Optional — most call sites just pop back.
    var onDeleted: ((String) -> Void)?
    /// Filter inspection reads a record without offering mutations or leaving that inspection.
    var readOnly = false
    /// The item to scroll to and highlight once the document is on screen.
    var focusItemId: String?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.timeZone) private var timeZone
    /// The item row VoiceOver stands on, by anchor.
    @AccessibilityFocusState private var focusedAnchor: String?
    /// The item rows on screen. Kept outside the view's state so a row
    /// scrolling into view redraws nothing.
    @State private var rowsOnScreen = DocumentRowsOnScreen()

    @State private var doc: DocumentDetail?
    /// The body cut along the document's items; nil renders the body whole.
    @State private var bodyLayout: DocumentBodyLayout?
    /// The row to bring on screen; the count makes a repeated request a new one.
    @State private var reveal: (anchor: String, count: Int)?
    @State private var highlightedAnchor: String?
    @State private var pushedDocument: DocumentRoute?
    @State private var pushedPerson: DocumentPersonRoute?
    @State private var people: [PersonMention] = []
    @State private var attachments: [DocumentAttachment] = []
    @State private var refs: DocumentRefs?
    @State private var nearDupes: DocumentNearDupes?
    @State private var outboundRefsPaging = CursorPagingState()
    @State private var inboundRefsPaging = CursorPagingState()
    @State private var nearDupesPaging = CursorPagingState()
    /// Cross-store `same-entity` doc↔row neighbours — the
    /// bound DuckDB analytics rows from the graph walker. Surfaced as the
    /// inspector's "Same entity" section.
    @State private var boundRows: [GraphVertex] = []
    /// The agent's durable LLM annotations grounded on this document (the
    /// "Enriched by Omnesis" panel). Available on every gateway.
    @State private var annotations: [Annotation] = []
    @State private var annotationsPaging = CursorPagingState()
    @State private var loading = true
    @State private var loadError: Error?
    @State private var showInspector = false
    @State private var showDeleteConfirm = false
    @State private var deleting = false
    @State private var deleteError: Error?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                pageStack {
                    if loading, doc == nil {
                        loadingHeader
                    } else if let loadError, doc == nil {
                        GatewayErrorView(
                            context: "load this document",
                            error: loadError,
                            onRetry: { Task { await load() } }
                        )
                        .frame(minHeight: GatewayErrorView.minScrollHeight)
                    } else if let doc {
                        if let preview = doc.preview {
                            DocumentPreviewBanner(
                                preview: preview,
                                title: doc.title,
                                subject: DocumentPreviewSubject(documentType: doc.documentType)
                            )
                        }
                        header(doc: doc)
                        quickFacts(doc: doc)
                        if !attachments.isEmpty {
                            DocumentAttachmentStrip(attachments: attachments).disabled(readOnly)
                        }
                        if let caption = doc.caption {
                            FlatSection(PictureCopy.descriptionTitle) { ImageDescriptionNote(caption: caption) }
                        }
                        if let bodyLayout {
                            itemizedBody(doc: doc, layout: bodyLayout)
                        } else if !doc.content.isEmpty {
                            continuationBar(doc: doc)
                            bodySection(doc: doc)
                        }
                        if shouldShowPagedContent(
                            itemCount: annotations.count,
                            paging: annotationsPaging
                        ) {
                            AnnotationsSection(
                                title: "Enriched by Omnesis",
                                annotations: annotations,
                                paging: annotationsPaging,
                                onLoadMore: { Task { await loadMoreAnnotations() } }
                            )
                        }
                    }
                }
                .padding(Theme.Spacing.lg)
            }
            .onChange(of: reveal?.count) {
                guard let anchor = reveal?.anchor else { return }
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                    // A row the reader can already see stays where it is.
                    if !rowsOnScreen.anchors.contains(anchor) { proxy.scrollTo(anchor, anchor: .center) }
                    highlightedAnchor = anchor
                }
            }
        }
        .task(id: reveal?.count) {
            guard let anchor = reveal?.anchor else { return }
            // VoiceOver can stand on the row only once the scroll has built it.
            try? await Task.sleep(for: .milliseconds(450))
            guard !Task.isCancelled else { return }
            focusedAnchor = anchor
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.5)) { highlightedAnchor = nil }
        }
        .navigationDestination(item: $pushedDocument) { route in
            DocumentDetailView(documentId: route.documentId, presetTitle: route.title, focusItemId: route.itemId)
        }
        .navigationDestination(item: $pushedPerson) { person in
            PersonDetailView(personId: person.id, presetName: person.name)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(navigationTitle)
        .devTarget(.document(documentId, label: doc?.title ?? navigationTitle))
        .toolbar { if !readOnly { toolbarContent } }
        .sheet(isPresented: $showInspector) {
            if let doc {
                DocumentInspectorSheet(
                    doc: doc,
                    people: people,
                    refs: refs,
                    attachments: attachments,
                    nearDupes: nearDupes,
                    boundRows: boundRows,
                    outboundPaging: outboundRefsPaging,
                    inboundPaging: inboundRefsPaging,
                    nearDupesPaging: nearDupesPaging,
                    onLoadMoreOutbound: { Task { await loadMoreOutboundRefs() } },
                    onLoadMoreInbound: { Task { await loadMoreInboundRefs() } },
                    onLoadMoreNearDupes: { Task { await loadMoreNearDupes() } }
                )
            }
        }
        .confirmationDialog("Delete this document?", isPresented: $showDeleteConfirm, titleVisibility: .visible) {
            // Only reachable for mutable sources: generated Notes documents
            // offer Manage notes from the toolbar instead.
            Button("Delete for good", role: .destructive) { Task { await performDelete(keepCopy: false) } }
            Button("Delete this copy", role: .destructive) { Task { await performDelete(keepCopy: true) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(documentDeleteExplanation)
        }
        .alert(
            GatewayErrorView.classify(deleteError).title,
            isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })
        ) {
            Button("OK", role: .cancel) { deleteError = nil }
        } message: {
            Text(GatewayErrorView.classify(deleteError).detail(for: "delete this document"))
        }
        .task { await load() }
        .omnesisColorScheme()
        .environment(\.openURL, documentInspectionURLAction(readOnly: readOnly, original: openURL))
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        // Info button is the primary affordance for "show me everything
        // about this doc without scrolling" — opens a half-sheet with
        // metadata, all people, and the link graph. Always visible
        // (even before doc loads — it'll just be disabled).
        ToolbarItem(placement: .primaryAction) {
            Button {
                showInspector = true
            } label: {
                Image(systemName: "info.circle")
            }
            .tint(Theme.accent)
            .disabled(doc == nil)
        }
        let openURLs = docOpenURLs(appUrl: doc?.appUrl, sourceUrl: doc?.sourceUrl)
        if !openURLs.isEmpty {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    openURL.openFirst(openURLs[...])
                } label: {
                    Image(systemName: "arrow.up.right.square")
                }
                .tint(Theme.accent)
                .accessibilityLabel("Open in source")
            }
        }
        // Destructive single-document privacy delete lives in an
        // overflow menu so it can't be hit by accident next to the info /
        // open-in-source icons. Generated Notes documents are read-only
        // projections — they offer Manage notes instead, and the gateway
        // refuses their deletion as a backstop.
        if doc?.isInternal == true, let link = manageNotesLink() {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    openURL(link)
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .tint(Theme.accent)
                .accessibilityLabel("Manage notes")
            }
        } else if doc?.isInternal != true {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(role: .destructive) {
                        showDeleteConfirm = true
                    } label: {
                        Label("Delete document", systemImage: "trash")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .tint(Theme.accent)
                .disabled(doc == nil || deleting)
            }
        }
    }

    /// Tell Omnesis URL seeded at this daily document's day, when the
    /// device is paired. Nil keeps the caller from offering the action —
    /// including for non-Notes sources, whose day-seeded Tell Omnesis
    /// destination would be the wrong surface.
    private func manageNotesLink() -> URL? {
        guard let doc, doc.isInternal, doc.sourceId == notesSourceId, let pairing = store.pairing else { return nil }
        let day = notesDayForDocument(externalId: doc.externalId, sourceCreatedAt: doc.sourceCreatedAt)
        return manageNotesURL(baseURL: pairing.url, token: pairing.token, day: day)
    }

    private func performDelete(keepCopy: Bool) async {
        guard !readOnly, let doc, let client = store.search else { return }
        deleting = true
        deleteError = nil
        do {
            try await client.deleteDocument(id: doc.id, keepCopy: keepCopy)
            onDeleted?(doc.id)
            dismiss()
        } catch {
            deleteError = error
        }
        deleting = false
    }

    /// Compact strip directly under the header card showing counts the
    /// user would otherwise have to scroll to find — people, refs in,
    /// refs out, attachments. Lives between the title and body so the
    /// reader sees "this email has 4 people, 2 inbound refs" in the
    /// first viewport without needing to open the inspector.
    @ViewBuilder
    private func quickFacts(doc: DocumentDetail) -> some View {
        let attachmentCount = attachments.count
        let peopleCount = people.count
        let outboundCount = refs?.outbound.count ?? 0
        let inboundCount = refs?.inbound.count ?? 0
        let hasAny = attachmentCount > 0 || peopleCount > 0 || outboundCount > 0 || inboundCount > 0
        if hasAny {
            HStack(spacing: 8) {
                if peopleCount > 0 {
                    quickFact(icon: "person.2", count: peopleCount, label: peopleCount == 1 ? "person" : "people")
                }
                if attachmentCount > 0 {
                    quickFact(icon: "paperclip", count: attachmentCount, label: attachmentCount == 1 ? "attachment" : "attachments")
                }
                if outboundCount > 0 {
                    quickFact(icon: "arrow.up.right", count: outboundCount, label: "out")
                }
                if inboundCount > 0 {
                    quickFact(icon: "arrow.down.left", count: inboundCount, label: "in")
                }
                Spacer()
            }
        }
    }

    private func quickFact(icon: String, count: Int, label: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.system(size: 9))
                .foregroundStyle(Theme.accent)
            Text("\(count)")
                .scaledFont(size: 11, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
    }

    private var navigationTitle: String {
        if let doc {
            return doc.title.isEmpty ? "Document" : doc.title
        }
        return presetTitle ?? "Document"
    }

    // MARK: - Sections

    private var loadingHeader: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let presetTitle {
                Text(presetTitle)
                    .font(.title2.bold())
                    .foregroundStyle(Theme.textPrimary)
            }
            LoadingSkeleton(style: .detail, count: 8, label: "Loading document…")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func header(doc: DocumentDetail) -> some View {
        HStack(alignment: .top, spacing: 10) {
            SourceIconView(sourceId: doc.sourceId, store: store, size: 32)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(doc.title.isEmpty ? "(untitled)" : doc.title)
                    .font(.title3.bold())
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                metaLine(doc: doc)
            }
        }
        .padding(.leading, 13)
        .padding(.vertical, 4)
        .overlay(alignment: .leading) {
            Theme.docTypeAccent(doc.documentType)
                .frame(width: 3)
                .clipShape(RoundedRectangle(cornerRadius: 1.5))
        }
    }

    @ViewBuilder
    private func metaLine(doc: DocumentDetail) -> some View {
        let text = metaParts(doc: doc).joined(separator: " · ")
        if isFileLike(doc.documentType) {
            // For file-like docs (Drive PDFs / attachments shown as their
            // own document) mirror the portal: file-type pill instead of
            // a generic "Document" label, so the user reads format at a
            // glance.
            HStack(spacing: 6) {
                FileTypePill(mimeType: doc.metadataString("mimeType"), filename: doc.title)
                Text(textExcludingDocLabel(doc: doc))
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
            }
        } else {
            Text(text)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
        }
    }

    private func metaParts(doc: DocumentDetail) -> [String] {
        var parts: [String] = [store.sourceDisplayName(forType: sourceTypeFromId(doc.sourceId))]
        if let label = docTypeLabel(doc.documentType) { parts.append(label) }
        if let when = formatTimeAgo(doc.sourceCreatedAt) { parts.append(when) }
        return parts
    }

    /// Same as `metaParts`, minus the doc-type label — used when the pill
    /// already carries the format.
    private func textExcludingDocLabel(doc: DocumentDetail) -> String {
        var parts: [String] = [store.sourceDisplayName(forType: sourceTypeFromId(doc.sourceId))]
        if let when = formatTimeAgo(doc.sourceCreatedAt) { parts.append(when) }
        return parts.joined(separator: " · ")
    }

    private func isFileLike(_ documentType: String?) -> Bool {
        guard let documentType else { return false }
        return documentType == "attachment" || documentType == "file"
    }

    private func bodySection(doc: DocumentDetail) -> some View {
        FlatSection("Content") {
            // Markdown rendering matches the portal's `marked.js` —
            // headings, lists, bold/italic, inline code, fenced
            // code, and blockquotes. Text stays selectable for
            // copy-out.
            MarkdownView(text: doc.content)
        }
    }
}

// MARK: - Items

@available(iOS 17.0, *)
extension DocumentDetailView {
    /// The page's sections. An itemized body puts one row per item straight
    /// into a lazy stack, so a day of thousands of items builds only the rows
    /// on screen; every other page keeps the eager stack.
    @ViewBuilder
    private func pageStack(@ViewBuilder content: () -> some View) -> some View {
        if bodyLayout != nil {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.md, content: content)
        } else {
            VStack(alignment: .leading, spacing: Theme.Spacing.md, content: content)
        }
    }

    @ViewBuilder
    private func itemizedBody(doc: DocumentDetail, layout: DocumentBodyLayout) -> some View {
        continuationBar(doc: doc)
        FlatSectionHeader(title: "Content")
        DocumentItemRows(
            layout: layout,
            noun: doc.itemNoun,
            highlighted: highlightedAnchor,
            focus: $focusedAnchor,
            leavesDocument: !readOnly,
            onOpenPerson: { pushedPerson = $0 },
            onOpenReply: openReply,
            onVisibility: { [rowsOnScreen] anchor, visible in
                if visible { rowsOnScreen.anchors.insert(anchor) } else { rowsOnScreen.anchors.remove(anchor) }
            }
        )
        continuationBar(doc: doc)
    }

    @ViewBuilder
    private func continuationBar(doc: DocumentDetail) -> some View {
        if let continuation = doc.continuation, continuation.parts > 1 {
            DocumentContinuationBar(continuation: continuation, leavesDocument: !readOnly) { part in
                pushedDocument = DocumentRoute(documentId: part.id, title: doc.title)
            }
        }
    }

    private func openReply(_ reply: DocumentBodyLayout.Reply) {
        switch reply {
        case .here(let anchor, _, _, _): revealRow(anchor)
        case .elsewhere(let route, _): if !readOnly { pushedDocument = route }
        case .unavailable: break
        }
    }

    private func revealRow(_ anchor: String) {
        reveal = (anchor, (reveal?.count ?? 0) + 1)
    }

    /// The calendar that says which day an item falls on: the reader's own, in `timeZone`.
    private func itemCalendar(in timeZone: TimeZone) -> Calendar {
        var calendar = Calendar.current
        calendar.timeZone = timeZone
        return calendar
    }
}

// MARK: - Network

@available(iOS 17.0, *)
extension DocumentDetailView {
    private func load() async {
        guard let client = store.search else {
            loadError = URLError(.cannotConnectToHost)
            loading = false
            return
        }
        loading = true
        loadError = nil
        do {
            // Doc body first, then secondary panels concurrently. If
            // any secondary call fails we still show the body — the
            // refs/people/attachments rows just don't render.
            let fetchedDoc = try await client.getDocument(id: documentId)
            let calendar = itemCalendar(in: timeZone)
            let layout = await Task.detached {
                DocumentBodyLayout.make(content: fetchedDoc.content, items: fetchedDoc.items, calendar: calendar)
            }.value
            bodyLayout = layout
            doc = fetchedDoc
            if let focusItemId, reveal == nil, let anchor = layout?.anchor(forItem: focusItemId) {
                // A row can be scrolled to only once the update that puts the
                // rows on screen has been laid out.
                try? await Task.sleep(for: .milliseconds(80))
                revealRow(anchor)
            }
            let outboundRequest = outboundRefsPaging.beginRefresh()
            let inboundRequest = inboundRefsPaging.beginRefresh()
            let nearDupesRequest = nearDupesPaging.beginRefresh()
            let annotationsRequest = annotationsPaging.beginRefresh()
            async let peopleTask = client.getDocumentPeople(id: documentId)
            async let attachmentsTask = client.getDocumentAttachments(id: documentId)
            async let refsTask = client.getDocumentRefs(id: documentId)
            async let nearDupesTask = client.getDocumentNearDupes(id: documentId)
            // Also surface the cross-store `same-entity` doc↔row edge
            // here, as the portal graph panel does. It comes from the
            // graph walker (`GET /documents/:id/graph`, kind == "analytics-row"),
            // not these reference endpoints, so it needs a separate fetch + row.
            // One shallow hop is enough: the bound analytics row is a direct
            // neighbour. Failure degrades silently — the section just hides.
            async let graphTask = client.getDocumentGraph(id: documentId)
            people = await (try? peopleTask) ?? []
            attachments = await (try? attachmentsTask) ?? []
            if let loadedRefs = try? await refsTask {
                refs = loadedRefs
                outboundRefsPaging.finishRefresh(
                    outboundRequest,
                    nextCursor: loadedRefs.outboundPageInfo.nextCursor
                )
                inboundRefsPaging.finishRefresh(
                    inboundRequest,
                    nextCursor: loadedRefs.inboundPageInfo.nextCursor
                )
            } else {
                outboundRefsPaging.failRefresh(outboundRequest)
                inboundRefsPaging.failRefresh(inboundRequest)
            }
            if let loadedNearDupes = try? await nearDupesTask {
                nearDupes = loadedNearDupes
                nearDupesPaging.finishRefresh(
                    nearDupesRequest,
                    nextCursor: loadedNearDupes.nextCursor
                )
            } else {
                nearDupesPaging.failRefresh(nearDupesRequest)
            }
            boundRows = await (try? graphTask)?.boundRows ?? []
            if let page = try? await client.getDocumentAnnotations(id: documentId) {
                annotations = page.annotations
                annotationsPaging.finishRefresh(
                    annotationsRequest,
                    nextCursor: page.pageInfo.nextCursor
                )
            } else {
                annotationsPaging.failRefresh(annotationsRequest)
            }
            loading = false
        } catch {
            loadError = error
            loading = false
        }
    }

    private func loadMoreOutboundRefs() async {
        guard let client = store.search else { return }
        guard let request = outboundRefsPaging.beginLoadMore() else { return }
        do {
            let page = try await client.getDocumentOutboundRefs(
                id: documentId,
                cursor: request.cursor
            )
            guard outboundRefsPaging.owns(request) else { return }
            var outbound = refs?.outbound ?? []
            let fresh = appendUnique(page.items, to: &outbound, id: \.id)
            refs = DocumentRefs(
                outbound: outbound,
                inbound: refs?.inbound ?? [],
                outboundPageInfo: page.pageInfo,
                inboundPageInfo: refs?.inboundPageInfo
            )
            outboundRefsPaging.finishLoadMore(
                request,
                nextCursor: page.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            outboundRefsPaging.failLoadMore(request, error: error)
        }
    }

    private func loadMoreInboundRefs() async {
        guard let client = store.search else { return }
        guard let request = inboundRefsPaging.beginLoadMore() else { return }
        do {
            let page = try await client.getDocumentInboundRefs(
                id: documentId,
                cursor: request.cursor
            )
            guard inboundRefsPaging.owns(request) else { return }
            var inbound = refs?.inbound ?? []
            let fresh = appendUnique(page.items, to: &inbound, id: \.id)
            refs = DocumentRefs(
                outbound: refs?.outbound ?? [],
                inbound: inbound,
                outboundPageInfo: refs?.outboundPageInfo,
                inboundPageInfo: page.pageInfo
            )
            inboundRefsPaging.finishLoadMore(
                request,
                nextCursor: page.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            inboundRefsPaging.failLoadMore(request, error: error)
        }
    }

    private func loadMoreNearDupes() async {
        guard let client = store.search else { return }
        guard let request = nearDupesPaging.beginLoadMore() else { return }
        do {
            let page = try await client.getDocumentNearDupes(
                id: documentId,
                cursor: request.cursor
            )
            guard nearDupesPaging.owns(request) else { return }
            var edges = nearDupes?.edges ?? []
            let fresh = appendUnique(page.edges, to: &edges, id: \.id)
            nearDupes = DocumentNearDupes(edges: edges, nextCursor: page.nextCursor)
            nearDupesPaging.finishLoadMore(
                request,
                nextCursor: page.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            nearDupesPaging.failLoadMore(request, error: error)
        }
    }

    private func loadMoreAnnotations() async {
        guard let client = store.search else { return }
        guard let request = annotationsPaging.beginLoadMore() else { return }
        do {
            let page = try await client.getDocumentAnnotations(
                id: documentId,
                cursor: request.cursor
            )
            guard annotationsPaging.owns(request) else { return }
            let fresh = appendUnique(page.annotations, to: &annotations, id: \.id)
            annotationsPaging.finishLoadMore(
                request,
                nextCursor: page.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            annotationsPaging.failLoadMore(request, error: error)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
extension DocumentDetailView {
    init(previewDocument: DocumentDetail, readOnly: Bool = false, highlightItemId: String? = nil, timeZone: TimeZone = .current) {
        self.init(documentId: previewDocument.id, presetTitle: previewDocument.title, readOnly: readOnly)
        var calendar = Calendar.current
        calendar.timeZone = timeZone
        let layout = DocumentBodyLayout.make(content: previewDocument.content, items: previewDocument.items, calendar: calendar)
        _doc = State(initialValue: previewDocument)
        _bodyLayout = State(initialValue: layout)
        _highlightedAnchor = State(initialValue: highlightItemId.flatMap { layout?.anchor(forItem: $0) })
        _loading = State(initialValue: false)
    }
}

@available(iOS 17.0, *)
#Preview("Read-only filter inspection") {
    NavigationStack {
        DocumentDetailView(previewDocument: PreviewMocks.documentDetail, readOnly: true)
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — stable gateway with annotations") {
    NavigationStack {
        DocumentDetailPreviewWrapper()
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — with preview") {
    NavigationStack {
        DocumentDetailPreviewWrapper(doc: PreviewMocks.documentDetailWithPreview, meta: "Web · Page · 5h ago", annotations: [])
            .environment(AppStore.preview())
            .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — attachments") {
    NavigationStack {
        DocumentDetailPreviewWrapper(
            doc: PreviewMocks.documentDetailWithAttachments,
            meta: "Chat · Conversation · 2h ago",
            annotations: [],
            attachments: PreviewMocks.attachmentsMixed
        )
        .environment(AppStore.preview())
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — attachments, Duo", traits: .fixedLayout(width: 669, height: 951)) {
    NavigationStack {
        DocumentDetailPreviewWrapper(
            doc: PreviewMocks.documentDetailWithAttachments,
            meta: "Chat · Conversation · 2h ago",
            annotations: [],
            attachments: PreviewMocks.attachmentsMixed
        )
        .environment(AppStore.preview())
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — load error") {
    NavigationStack {
        GatewayErrorView(
            context: "load this document",
            error: URLError(.cannotConnectToHost),
            onRetry: {}
        )
        .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}
#endif
#endif
