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

/// Inspection is read-only, scoped to the same draft used for these counts.
struct DesktopSourceFilterResult: View {
    let client: DesktopFilterClient
    let policy: ScopePolicy
    let preview: ScopePreview
    @State private var inspecting = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if preview.needsRepair == true {
                Text("Remove or replace invalid identifiers. Everything in this account stays hidden until the filter is repaired.")
                    .foregroundStyle(DesktopTheme.danger)
            }
            if preview.connected {
                Text("\(preview.visible.formatted()) shared · \(preview.hidden.formatted()) hidden")
                    .font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    .accessibilityIdentifier("source-filter-counts")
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
            } else {
                Text("This account is no longer connected.")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.medium)
        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .sheet(isPresented: $inspecting) {
            DesktopFilterHiddenItems(client: client, policy: policy)
        }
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
                        ProgressView().controlSize(.small)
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
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text(title(item)).foregroundStyle(DesktopTheme.accent)
                    Text(item.reasonLabel).foregroundStyle(DesktopTheme.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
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
