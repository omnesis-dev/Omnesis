// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopSourceFilterSelection: View {
    let ref: ScopeRef
    let fields: [FilterEditorField]
    let hint: ScopeItemHint?
    let item: ScopePreview.Item?
    let showCounts: Bool
    let removable: Bool
    let remove: () -> Void

    private var label: String { scopeDisplayLabel(ref, hint: hint) }

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(label).font(DesktopDesignTokens.Typography.body)
                if let noun = hint?.noun ?? scopeFieldNoun(ref, fields: fields) {
                    Text(noun).foregroundStyle(DesktopTheme.secondary)
                }
                if let ids = ref.identifiers?.map(\.value), !ids.isEmpty, ids != [label] {
                    Text(ids.joined(separator: ", ")).foregroundStyle(DesktopTheme.secondary)
                }
                if let note = scopeItemNote(ref, hint: hint) {
                    Text(note).foregroundStyle(DesktopTheme.warning)
                }
                if let invalid = item?.unreadableIdentifiers, !invalid.isEmpty {
                    Text("Couldn’t check \(invalid.joined(separator: ", ")).").foregroundStyle(DesktopTheme.danger)
                }
            }
            .font(DesktopDesignTokens.Typography.secondary)
            Spacer()
            if showCounts, let item, item.missing != true {
                Text(item.count.formatted()).monospacedDigit().foregroundStyle(DesktopTheme.secondary)
                    .accessibilityLabel("\(item.count.formatted()) matching records")
            }
            if removable {
                Button("Remove", action: remove).buttonStyle(DesktopButtonStyle())
                    .accessibilityLabel("Remove \(label)")
            }
        }
    }
}

/// Show the draft's effect beside its account without reopening the editor. The parent
/// keys this view by library and policy so edits discard both counts and in-flight reads.
struct DesktopFilterImpact: View {
    let client: DesktopFilterClient
    let policy: ScopePolicy
    @State private var preview: ScopePreview?
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        Group {
            if let preview {
                DesktopSourceFilterResult(client: client, policy: policy, preview: preview, compact: true)
            } else if let failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { attempt += 1 }
            } else {
                DesktopActivityIndicator("Counting records…").foregroundStyle(DesktopTheme.secondary)
            }
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .task(id: attempt) {
            failure = nil
            preview = nil
            do {
                let value = try await client.scopePreview(policy)
                guard !Task.isCancelled, client.isCurrent else { return }
                guard value.sourceId == policy.sourceId else {
                    failure = "Counts could not be verified for this account."
                    return
                }
                preview = value
            } catch {
                guard !Task.isCancelled, client.isCurrent else { return }
                failure = "Couldn’t count records for this filter."
            }
        }
    }
}

/// Inspection is read-only, scoped to the same draft used for these counts.
struct DesktopSourceFilterResult: View {
    let client: DesktopFilterClient
    let policy: ScopePolicy
    let preview: ScopePreview
    var compact = false
    @State private var inspecting = false

    private var counts: some View {
        Text("\(preview.visible.formatted()) shared · \(preview.hidden.formatted()) hidden")
            .monospacedDigit()
            .accessibilityIdentifier("source-filter-counts")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if preview.needsRepair == true {
                Text("Remove or replace invalid identifiers. Everything in this account stays hidden until the filter is repaired.")
                    .foregroundStyle(DesktopTheme.danger)
            }
            if preview.connected {
                if !compact {
                    counts.font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    reasons
                } else if preview.undecidedLines.isEmpty {
                    counts
                } else {
                    DisclosureGroup {
                        reasons
                    } label: {
                        counts
                    }
                }
            } else {
                Text("This account is no longer connected.")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 0 : DesktopDesignTokens.Space.medium)
        .background(compact ? Color.clear : DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .sheet(isPresented: $inspecting) {
            DesktopFilterHiddenItems(client: client, policy: policy)
        }
    }

    @ViewBuilder private var reasons: some View {
        if let count = preview.combinedReasonCount { Text(scopeUncheckedCountText(count)) }
        ForEach(preview.undecidedLines, id: \.self) { Text($0) }
        if let coverage = preview.syncCoverage {
            DisclosureGroup("What does this sync cover?") {
                Text(coverage).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        if preview.tooOld > 0 || preview.unmatched > 0 {
            Button("Inspect Hidden Items") { inspecting = true }
                .buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("source-filter-inspect")
        }
    }
}

/// One hidden item. Its title may be as long as a message, so the list shows its beginning.
struct DesktopFilterHiddenItemRow: View {
    let title: String
    let reason: String

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            Text(title).foregroundStyle(DesktopTheme.accent).lineLimit(2)
            Text(reason).foregroundStyle(DesktopTheme.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

private struct DesktopFilterHiddenItems: View {
    let client: DesktopFilterClient
    let policy: ScopePolicy
    @Environment(\.dismiss) private var dismiss
    @State private var records: ScopeUncheckedRecords?
    @State private var selected: ScopeUncheckedRecords.Item?
    @State private var detail: String?
    @State private var failure: String?
    @State private var loading = true
    @State private var attempt = 0

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text(selected.map { title($0) } ?? "Hidden items")
                .font(DesktopDesignTokens.Typography.section).lineLimit(2)
            Text(selected?.reasonLabel ?? "These items can’t be checked. Opening them doesn’t change access.")
                .foregroundStyle(DesktopTheme.secondary)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                    if selected == nil {
                        rows
                    } else if let detail {
                        Text(detail.isEmpty ? "This item has no readable text." : detail)
                            .textSelection(.enabled)
                    }
                    if loading {
                        DesktopLoadingRows(count: 3, style: selected == nil ? .compact : .detail)
                    } else if let failure {
                        DesktopInlineFailure(message: failure, retryTitle: "Try Again") { request() }
                    } else if selected == nil, records?.nextCursor != nil {
                        Button("Load More") { request() }.buttonStyle(DesktopButtonStyle())
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .id(selected?.id)
            HStack {
                if selected != nil {
                    Button("Back") {
                        selected = nil
                        detail = nil
                        failure = nil
                        loading = false
                        attempt += 1
                    }.buttonStyle(DesktopButtonStyle())
                }
                Spacer()
                Button("Close") { dismiss() }.buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
            }
        }
        .padding(DesktopDesignTokens.Space.large)
        .frame(width: DesktopDesignTokens.Layout.compactWidth, height: 420)
        .background(DesktopTheme.canvas)
        .task(id: attempt) { if loading { await load() } }
    }

    @ViewBuilder private var rows: some View {
        if records?.items.isEmpty == true, records?.nextCursor == nil {
            Text("No items need inspection for this filter.")
        }
        ForEach(records?.items ?? []) { item in
            Button {
                selected = item
                request()
            } label: {
                DesktopFilterHiddenItemRow(title: title(item), reason: item.reasonLabel)
            }
            .buttonStyle(.plain)
            .disabled(loading)
        }
    }

    private func title(_ item: ScopeUncheckedRecords.Item) -> String {
        item.title.isEmpty ? "Untitled item" : item.title
    }

    private func request() {
        loading = true
        failure = nil
        attempt += 1
    }

    private func load() async {
        defer { if !Task.isCancelled { loading = false } }
        do {
            if let selected {
                let value = try await client.documentBody(selected.id, expectedSourceId: policy.sourceId)
                guard !Task.isCancelled, client.isCurrent, self.selected == selected else { return }
                detail = value
            } else {
                let page = try await client.scopeUnchecked(policy, after: records?.nextCursor)
                guard !Task.isCancelled, client.isCurrent else { return }
                guard page.sourceId == policy.sourceId else { throw GatewayClient.Error.invalidResponse }
                records = try scopeAppendingUnchecked(page, to: records)
            }
        } catch {
            guard !Task.isCancelled, client.isCurrent else { return }
            failure = DesktopPlainFailure.message(error, fallback: "Couldn’t open hidden items.")
        }
    }
}
