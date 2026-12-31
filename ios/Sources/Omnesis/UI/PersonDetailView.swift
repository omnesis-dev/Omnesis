// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Single-person detail view — header (avatar + name + self badge),
/// aliases panel, interaction stats panel, latest documents list.
/// Tap a doc row to push `DocumentDetailView`. A person merged into another says
/// so and links there; a person others were merged into lists them on a sheet.
/// "Merge with…" joins this person with another, and a merge can be undone here.
@available(iOS 17.0, *)
struct PersonDetailView: View {
    @Environment(AppStore.self) private var store

    let personId: String
    var presetName: String?

    @State private var person: PersonDetail?
    @State private var docs: [PersonDocumentEntry] = []
    @State private var missingPreviews = Set<String>()
    @State private var docPreviews: [String: DocumentDetail] = [:]
    /// The agent's durable, evidence-grounded annotations about this person.
    @State private var annotations: [Annotation] = []
    @State private var annotationsPaging = CursorPagingState()
    @State private var loading = true
    @State private var loadError: Error?
    @State private var docsPaging = CursorPagingState()
    @State private var loadGeneration = 0
    @State private var showMergeSheet = false
    @State private var merge: PersonMergeModel
    @State private var ruleToDelete: MergeRule?
    private let pageSize = 30

    init(personId: String, presetName: String? = nil) {
        self.personId = personId
        self.presetName = presetName
        _merge = State(initialValue: PersonMergeModel(personId: personId))
    }

    private var mergeGateway: PersonMergeGateway? {
        store.search.map(PersonMergeGateway.init(client:))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if loading, person == nil {
                    headerLoading
                } else if let loadError, person == nil, let reason = PageUnavailable(readingPerson: loadError) {
                    PageUnavailableView(reason: reason)
                } else if let loadError, person == nil {
                    GatewayErrorView(
                        context: "load this person",
                        error: loadError,
                        onRetry: { Task { await load() } }
                    )
                    .frame(minHeight: GatewayErrorView.minScrollHeight)
                } else if let person {
                    header(person: person)
                    mergeControls(person)
                    if let target = person.mergedInto {
                        MergedIntoBanner(
                            target: target,
                            targetName: person.mergedIntoCanonicalName
                        )
                    }
                    // A merged-away person shows the rules that did it; a person nothing is
                    // merged with shows the rules waiting for someone to match.
                    if !merge.rules.isEmpty, person.mergedInto != nil || (person.mergedFrom ?? []).isEmpty {
                        PersonMergeRules(
                            rules: merge.rules,
                            dormant: person.mergedInto == nil,
                            enabled: merge.progress == nil,
                            onDelete: { ruleToDelete = $0 }
                        )
                    }
                    if let merged = person.mergedFrom, !merged.isEmpty {
                        MergedFromSummary(count: merged.count) {
                            showMergeSheet = true
                        }
                    }
                    if !person.aliases.isEmpty {
                        aliasesCard(aliases: person.aliases)
                    }
                    if !person.isSelf {
                        PersonInteractionCard(person: person)
                    }
                    if shouldShowPagedContent(
                        itemCount: annotations.count,
                        paging: annotationsPaging
                    ) {
                        AnnotationsSection(
                            title: annotationsTitle(person: person),
                            annotations: annotations,
                            paging: annotationsPaging,
                            onLoadMore: { Task { await loadMoreAnnotations() } },
                            subject: .person
                        )
                    }
                    PersonDocumentsSection(
                        docs: docs,
                        previews: docPreviews,
                        missingPreviews: missingPreviews,
                        paging: docsPaging,
                        loading: loading,
                        onLoadMore: { Task { await loadMoreDocuments() } }
                    )
                }
            }
            // Force the scroll content to span the full available width.
            // Without this, narrow content (the loading state in
            // particular) lets the ScrollView size to content and the
            // `.background(...)` below it only covers that narrower
            // region — exposing the navigation-stack's system-dark
            // wrapper as a column on either side.
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(navigationTitle)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: personId) {
            await load()
            if let mergeGateway { await merge.loadRules(mergeGateway) }
        }
        .onChange(of: merge.revision) { Task { await load(keepingContent: true) } }
        .sheet(isPresented: Binding(get: { merge.picker != nil }, set: { if !$0 { merge.closePicker() } })) {
            if let person { PersonMergePickerSheet(person: person, model: merge, gateway: mergeGateway) }
        }
        .alert(
            String(localized: "Undo merge?"),
            isPresented: Binding(get: { ruleToDelete != nil }, set: { if !$0 { ruleToDelete = nil } }),
            presenting: ruleToDelete
        ) { rule in
            Button(String(localized: "Undo"), role: .destructive) {
                guard let person, let mergeGateway else { return }
                Task { await merge.deleteRule(rule.id, person: person, gateway: mergeGateway) }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "They will show as separate people again within a few seconds."))
        }
        .sheet(isPresented: $showMergeSheet) {
            if let merged = person?.mergedFrom, !merged.isEmpty {
                MergedFromSheet(
                    merged: merged,
                    canonicalName: person?.canonicalName ?? ""
                )
                .presentationDetents([.medium, .large])
            }
        }
        .omnesisColorScheme()
    }

    private var navigationTitle: String {
        if let person { return person.canonicalName.isEmpty ? "Person" : person.canonicalName }
        return presetName ?? "Person"
    }

    /// Title for the LLM-annotations section: the self person's are the
    /// user's own "Profile"; anyone else's are framed as what Omnesis has
    /// learned about them.
    private func annotationsTitle(person: PersonDetail) -> String {
        if person.isSelf { return "Profile" }
        let name = person.canonicalName.isEmpty ? "this person" : person.canonicalName
        return "What Omnesis has learned about \(name)"
    }

    // MARK: - Header

    private var headerLoading: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            HStack(spacing: Theme.Spacing.md) {
                Circle().fill(Theme.bgSecondary).frame(width: 56, height: 56)
                if let presetName {
                    Text(presetName)
                        .font(.title3.bold())
                        .foregroundStyle(Theme.textPrimary)
                }
            }
            LoadingSkeleton(style: .detail, label: "Loading person…")
                .padding(.vertical, Theme.Spacing.sm)
        }
    }

    private func header(person: PersonDetail) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            PersonAvatar(name: person.canonicalName, isSelf: person.isSelf, size: 56)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(person.canonicalName.isEmpty ? String(localized: "No name") : person.canonicalName)
                        .font(.title3.bold())
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(2)
                    if person.isSelf {
                        Text(String(localized: "You"))
                            .scaledFont(size: 12, weight: .medium)
                            .foregroundStyle(Theme.success)
                    }
                }
                if let firstSeen = formatTimeAgo(person.firstSeen),
                   let lastSeen = formatTimeAgo(person.lastSeen) {
                    Text("first seen \(firstSeen) · last seen \(lastSeen)")
                        .scaledFont(size: 11)
                        .foregroundStyle(Theme.textMuted)
                }
            }
            Spacer()
        }
    }

    @ViewBuilder
    private func mergeControls(_ person: PersonDetail) -> some View {
        if merge.progress != nil || merge.notice != nil {
            PersonMergeStatus(model: merge)
        } else if person.mergedInto == nil {
            Button(action: merge.openPicker) {
                Label(String(localized: "Merge with..."), systemImage: "arrow.triangle.merge")
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: Theme.tapTarget)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("person.mergeWith")
        }
    }

    // MARK: - Aliases

    private func aliasesCard(aliases: [PersonAlias]) -> some View {
        FlatSection("Aliases") {
            FlowLayout(spacing: 6) {
                ForEach(Array(aliases.enumerated()), id: \.element.id) { _, alias in
                    aliasChip(alias)
                }
            }
        }
    }

    private func aliasChip(_ alias: PersonAlias) -> some View {
        HStack(spacing: 4) {
            Image(systemName: aliasIcon(alias.aliasType))
                .font(.system(size: 9))
                .foregroundStyle(Theme.textMuted)
            Text(alias.alias)
                .scaledFont(size: 11, design: .monospaced)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Theme.bgTertiary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private func aliasIcon(_ type: String) -> String {
        switch type {
        case "email": "envelope"
        case "phone": "phone"
        case "lid": "number"
        case "name": "person"
        default: "tag"
        }
    }

    // MARK: - Network

    /// `keepingContent` leaves the page up while the same person is read again.
    private func load(keepingContent: Bool = false) async {
        loadGeneration &+= 1
        let generation = loadGeneration
        loading = true
        loadError = nil
        if !keepingContent {
            person = nil
            docs = []
            missingPreviews = []
            docPreviews = [:]
        }
        let docsRequest = docsPaging.beginRefresh()
        guard let client = store.search else {
            docsPaging.failRefresh(docsRequest)
            loadError = URLError(.cannotConnectToHost)
            loading = false
            return
        }
        defer {
            if generation == loadGeneration {
                loading = false
            }
        }
        do {
            async let pendingPerson = client.getPerson(id: personId)
            async let pendingDocuments = client.getPersonDocumentsPage(id: personId, limit: pageSize)
            let (loadedPerson, loadedPage) = try await (pendingPerson, pendingDocuments)
            guard generation == loadGeneration, docsPaging.owns(docsRequest) else { return }
            person = loadedPerson
            docs = loadedPage.items
            docsPaging.finishRefresh(docsRequest, nextCursor: loadedPage.pageInfo.nextCursor)
            loadError = nil
            let request = annotationsPaging.beginRefresh()
            if let page = try? await client.getPersonAnnotations(id: personId) {
                annotations = page.annotations
                annotationsPaging.finishRefresh(
                    request,
                    nextCursor: page.pageInfo.nextCursor
                )
            } else {
                annotationsPaging.failRefresh(request)
            }
            await loadDocPreviews(
                client: client,
                ids: loadedPage.items.map(\.id),
                generation: generation
            )
        } catch {
            docsPaging.failRefresh(docsRequest)
            guard generation == loadGeneration else { return }
            loadError = error
        }
    }

    private func loadMoreDocuments() async {
        guard let client = store.search else { return }
        guard let request = docsPaging.beginLoadMore() else { return }
        let generation = loadGeneration
        do {
            let page = try await client.getPersonDocumentsPage(
                id: personId,
                limit: pageSize,
                cursor: request.cursor
            )
            guard docsPaging.owns(request) else { return }
            let fresh = appendUnique(page.items, to: &docs, id: \.id)
            docsPaging.finishLoadMore(
                request,
                nextCursor: page.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
            await loadDocPreviews(client: client, ids: fresh.map(\.id), generation: generation)
        } catch {
            docsPaging.failLoadMore(request, error: error)
        }
    }

    private func loadDocPreviews(
        client: SearchClient,
        ids: [String],
        generation: Int
    ) async {
        await withTaskGroup(of: (String, DocumentDetail?).self) { group in
            for id in ids {
                group.addTask {
                    let doc = try? await client.getDocument(id: id)
                    return (id, doc)
                }
            }
            for await (id, doc) in group {
                guard generation == loadGeneration else { return }
                if let doc {
                    docPreviews[id] = doc
                } else {
                    missingPreviews.insert(id)
                }
            }
        }
    }

    private func loadMoreAnnotations() async {
        guard let client = store.search else { return }
        guard let request = annotationsPaging.beginLoadMore() else { return }
        do {
            let page = try await client.getPersonAnnotations(
                id: personId,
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

// MARK: - Tiny flow-layout for alias chips

/// Wrap chips left-to-right, top-to-bottom. Stand-in for SwiftUI's
/// `AnyLayout` so we don't pin to iOS 17 specifics.
@available(iOS 17.0, *)
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        let layout = compute(maxWidth: maxWidth, subviews: subviews)
        return CGSize(width: maxWidth.isFinite ? maxWidth : layout.width, height: layout.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let layout = compute(maxWidth: bounds.width, subviews: subviews)
        for (subview, point) in zip(subviews, layout.positions) {
            subview.place(
                at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y),
                proposal: .unspecified
            )
        }
    }

    private func compute(maxWidth: CGFloat, subviews: Subviews) -> (width: CGFloat, height: CGFloat, positions: [CGPoint]) {
        var positions: [CGPoint] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        var maxX: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x + size.width > maxWidth, x > 0 {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            positions.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
            maxX = max(maxX, x)
        }
        return (maxX, y + lineHeight, positions)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Person — stable gateway with annotations") {
    NavigationStack {
        PersonDetailPreviewWrapper()
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Person — loading (preset name)") {
    NavigationStack {
        PersonDetailLoadingPreview(presetName: "Alice Liddell")
    }
}

@available(iOS 17.0, *)
#Preview("Person — loading (no preset name)") {
    NavigationStack {
        PersonDetailLoadingPreview(presetName: nil)
    }
}

@available(iOS 17.0, *)
#Preview("Person — load error") {
    NavigationStack {
        GatewayErrorView(
            context: "load this person",
            error: URLError(.cannotConnectToHost),
            onRetry: {}
        )
        .environment(AppStore.preview())
    }
    .preferredColorScheme(.dark)
}

/// Replays the exact view hierarchy `PersonDetailView` renders while
/// `loading == true && person == nil`. Lives outside the parent struct
/// so the preview / snapshot harness can mount it without driving the
/// `.task { await load() }` network fetch (which would flip the state
/// out of loading immediately when no gateway is paired).
@available(iOS 17.0, *)
struct PersonDetailLoadingPreview: View {
    let presetName: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                HStack(spacing: Theme.Spacing.md) {
                    Circle().fill(Theme.bgSecondary).frame(width: 56, height: 56)
                    if let presetName {
                        Text(presetName)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                    }
                }
                LoadingSkeleton(style: .detail, label: "Loading person…")
                    .padding(.vertical, Theme.Spacing.sm)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(presetName ?? "Person")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.dark)
    }
}

/// Render the static composition of `PersonDetailView` against fully
/// loaded mock data, skipping the on-appear network fetch.
@available(iOS 17.0, *)
struct PersonDetailPreviewWrapper: View {
    @Environment(AppStore.self) private var store

    private var person: PersonDetail {
        PreviewMocks.personDetail
    }

    private var docs: [PersonDocumentEntry] {
        PreviewMocks.personDocuments
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                HStack(spacing: Theme.Spacing.md) {
                    PersonAvatar(name: person.canonicalName, isSelf: person.isSelf, size: 56)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(person.canonicalName)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                        if let firstSeen = formatTimeAgo(person.firstSeen),
                           let lastSeen = formatTimeAgo(person.lastSeen) {
                            Text("first seen \(firstSeen) · last seen \(lastSeen)")
                                .scaledFont(size: 11)
                                .foregroundStyle(Theme.textMuted)
                        }
                    }
                    Spacer()
                }
                FlatSection("Aliases") {
                    FlowLayout(spacing: 6) {
                        ForEach(person.aliases, id: \.id) { alias in
                            HStack(spacing: 4) {
                                Image(systemName: aliasIcon(alias.aliasType))
                                    .font(.system(size: 9))
                                    .foregroundStyle(Theme.textMuted)
                                Text(alias.alias)
                                    .scaledFont(size: 11, design: .monospaced)
                                    .foregroundStyle(Theme.textSecondary)
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Theme.bgTertiary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
                        }
                    }
                }
                FlatSection("Interaction") {
                    HStack(spacing: Theme.Spacing.lg) {
                        stat("0.412", "Recent")
                        stat("0.412", "Lifetime")
                        stat("200 in / 212 out", "Exchanges")
                    }
                }
                AnnotationsSection(
                    title: "What Omnesis has learned about \(person.canonicalName)",
                    annotations: PreviewMocks.personAnnotations
                )
                FlatSectionHeader(title: "Latest documents")
                VStack(spacing: 0) {
                    ForEach(docs, id: \.id) { entry in
                        HStack(spacing: 10) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 14))
                                .foregroundStyle(Theme.textMuted)
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Document \(entry.id)")
                                    .scaledFont(size: 13, weight: .medium)
                                    .foregroundStyle(Theme.textPrimary)
                                Text(entry.roles.joined(separator: ", "))
                                    .scaledFont(size: 11)
                                    .foregroundStyle(Theme.textMuted)
                            }
                            Spacer()
                        }
                        .padding(Theme.Spacing.md)
                        Divider().background(Theme.borderLight)
                    }
                    ListPagingFooter(
                        state: CursorPagingState(nextCursor: "preview-next"),
                        label: "Load more documents",
                        retry: {}
                    )
                }
            }
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Alice Liddell")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.dark)
    }

    private func stat(_ value: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 10)
                .foregroundStyle(Theme.textMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func aliasIcon(_ type: String) -> String {
        switch type {
        case "email": "envelope"
        case "phone": "phone"
        case "lid": "number"
        case "name": "person"
        default: "tag"
        }
    }
}
#endif
#endif
