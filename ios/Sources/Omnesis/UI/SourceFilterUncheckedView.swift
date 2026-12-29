// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One explanation and read-only inspector for the exact filter shown by an editor or review.
@available(iOS 17.0, *)
struct SourceFilterUncheckedSummary: View {
    @Environment(AppStore.self) private var store
    let policy: ScopePolicy
    let preview: ScopePreview
    @State private var inspecting = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if preview.needsRepair == true {
                Text(
                    String(
                        localized: """
                        This saved filter can no longer be checked. Remove or replace its invalid identifiers. \
                        All content in this account stays hidden until it is repaired.
                        """
                    )
                )
                .accessText(.rowSecondary, color: Theme.danger)
            }
            if let count = preview.combinedReasonCount {
                Text(scopeUncheckedCountText(count))
                    .accessText(.rowTitle).fontWeight(.semibold)
            }
            AccessUndecidedLines(lines: preview.undecidedLines)
            if let coverage = preview.syncCoverage {
                DisclosureGroup {
                    Text(coverage)
                        .accessText(.rowSecondary, color: AccessUI.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    Text(String(localized: "What does this sync cover?")).accessText(.rowSecondary)
                }
            }
            if preview.tooOld > 0 || preview.unmatched > 0 {
                Button(String(localized: "Inspect hidden items")) { inspecting = true }
                    .buttonStyle(AccessSecondaryButtonStyle())
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .sheet(isPresented: $inspecting) {
            NavigationStack { SourceFilterUncheckedView(policy: policy, client: store.access) }
        }
    }
}

/// Pagination belongs to one immutable draft and opening credential. Closing never changes that draft.
@available(iOS 17.0, *)
struct SourceFilterUncheckedView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let policy: ScopePolicy
    @State private var openedClient: AccessClient?
    @State private var items: [ScopeUncheckedRecords.Item]
    @State private var next: String?
    @State private var after: String?
    @State private var loading = false
    @State private var error: Error?
    @State private var attempt = 0
    private let staged: Bool

    init(policy: ScopePolicy, client: AccessClient?, preview: ScopeUncheckedRecords? = nil) {
        self.policy = policy
        _openedClient = State(initialValue: client)
        _items = State(initialValue: preview?.items ?? [])
        _next = State(initialValue: preview?.nextCursor)
        staged = preview != nil
    }

    var body: some View {
        AccessFrame {
            AccessTopBar(title: String(localized: "Hidden items")) {
                AccessBarButton(String(localized: "Close")) { dismiss() }
            }
        } content: {
            AccessScroll {
                Text(String(localized: "These items stay hidden under this filter. Opening an item does not change access."))
                    .accessText(.rowSecondary, color: AccessUI.secondary)
                if let openedClient, !openedClient.isCurrent(store.access) {
                    GatewayErrorView(context: "inspect hidden items", error: GatewayClient.Error.unauthorized, onRetry: {})
                } else {
                    records.documentPictures(for: items.map(\.id))
                }
            }
        } footer: { EmptyView() }
            .task(id: Request(
                policy: policy,
                after: after,
                attempt: attempt,
                credential: store.access?.token,
                endpoint: store.access?.baseURL.absoluteString
            )) {
                if !staged { await load() }
            }
    }

    @ViewBuilder private var records: some View {
        ForEach(items) { item in
            NavigationLink {
                SourceFilterUncheckedDocument(item: item, client: openedClient)
            } label: {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title.isEmpty ? String(localized: "Untitled item") : item.title).accessText(.rowTitle).lineLimit(2)
                        Text(item.reasonLabel).accessText(.rowSecondary, color: AccessUI.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    TrailingDocumentPicture(documentId: item.id, side: 44)
                }
                .padding(.vertical, 10)
            }
            .buttonStyle(.plain)
        }
        if loading {
            SourceFilterLoadingLine(text: String(localized: "Loading hidden items…"))
        } else if let error {
            GatewayErrorView(context: "inspect hidden items", error: error, onRetry: { attempt += 1 })
        } else if items.isEmpty {
            Text(String(localized: "No items need inspection for this filter.")).accessText(.rowSecondary, color: AccessUI.secondary)
        } else if let next {
            Button(String(localized: "Load more")) { after = next }.buttonStyle(AccessSecondaryButtonStyle())
        }
    }

    private struct Request: Hashable {
        let policy: ScopePolicy
        let after: String?
        let attempt: Int
        let credential: String?
        let endpoint: String?
    }

    private func load() async {
        loading = true
        error = nil
        defer { if !Task.isCancelled { loading = false } }
        do {
            guard let client = try openedClient?.authorized(for: store.access) else { throw GatewayClient.Error.unauthorized }
            let page = try await client.scopeUnchecked(policy, after: after)
            try Task.checkCancellation()
            guard client.isCurrent(store.access), page.sourceId == policy.sourceId else { throw GatewayClient.Error.invalidResponse }
            items = try scopeAppendingUnchecked(page, to: after == nil ? nil : .init(sourceId: policy.sourceId, items: items)).items
            next = page.nextCursor
        } catch is CancellationError {} catch {
            if !Task.isCancelled {
                if openedClient?.isCurrent(store.access) == false { items = []
                    next = nil
                }
                self.error = error
            }
        }
    }
}

/// A pushed document belongs to the inspector's opening gateway, including while already mounted.
@available(iOS 17.0, *)
struct SourceFilterUncheckedDocument: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let item: ScopeUncheckedRecords.Item
    let client: AccessClient?

    var body: some View {
        Group {
            if let client, client.isCurrent(store.access) {
                DocumentDetailView(documentId: item.id, presetTitle: item.title, readOnly: true)
            } else {
                GatewayErrorView(context: "inspect hidden items", error: GatewayClient.Error.unauthorized, onRetry: {})
            }
        }
        .onChange(of: store.access?.baseURL.absoluteString) { _, _ in dismiss() }
        .onChange(of: store.access?.token) { _, _ in dismiss() }
    }
}

#if DEBUG
#Preview("Sync coverage") {
    SourceFilterUncheckedSummary(policy: PreviewMocks.accessDrivePolicy, preview: PreviewMocks.accessDrivePreview)
        .padding(24).environment(AppStore.preview())
}

#Preview("Saved filter repair") {
    SourceFilterUncheckedSummary(
        policy: .empty(sourceId: "ledger:fictional", levelId: "new", capability: "direct"),
        preview: .init(sourceId: "ledger:fictional", total: 4, visible: 0, hidden: 4, unmatched: 4, needsRepair: true, items: [])
    ).padding(24).environment(AppStore.preview())
}

#Preview("Unchecked filter records") {
    NavigationStack {
        SourceFilterUncheckedView(
            policy: .empty(sourceId: "ledger:fictional", levelId: "new", capability: "direct"),
            client: nil,
            preview: .init(sourceId: "ledger:fictional", items: [
                .init(id: "fictional-older", title: "Example project outline", reason: "older"),
                .init(id: "fictional-unknown", title: "Example workshop notes", reason: "unknown"),
            ])
        )
    }.environment(AppStore.preview())
}
#endif
#endif
