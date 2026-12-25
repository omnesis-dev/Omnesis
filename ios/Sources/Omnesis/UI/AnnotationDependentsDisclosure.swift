// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What an annotation is about, as the gateway names its two stores.
enum AnnotationSubject: String {
    case document = "doc"
    case person
}

/// The observations and loops the agent built on one annotation, read when opened.
@available(iOS 17.0, *)
struct AnnotationDependentsDisclosure: View {
    @Environment(AppStore.self) private var store
    let annotationId: String
    let count: Int
    let subject: AnnotationSubject
    @State private var open = false
    @State private var dependents: [AnnotationDependent] = []
    @State private var loaded = false
    @State private var paging = CursorPagingState()
    @State private var loadError: Error?

    private var title: String {
        count == 1 ? String(localized: "1 dependent output") : String(localized: "\(count) dependent outputs")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Button { open.toggle() } label: {
                HStack(spacing: Theme.Spacing.xs) {
                    Text(title)
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 10, weight: .semibold))
                }
                .scaledFont(size: 12, weight: .medium)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                content.task { if !loaded { await load() } }
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let loadError {
            Text(GatewayErrorView.classify(loadError).title)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.danger)
        } else if !loaded {
            ProgressView().controlSize(.small)
        } else if dependents.isEmpty, !paging.hasPagingBoundary {
            Text(String(localized: "No dependent outputs."))
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
        } else {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                ForEach(dependents, id: \.self) { AnnotationDependentRow(dependent: $0) }
                ListPagingFooter(
                    state: paging,
                    label: String(localized: "Load more outputs"),
                    retry: { Task { await loadMore() } }
                )
            }
        }
    }

    private func load() async {
        guard let client = store.search else { return }
        let request = paging.beginRefresh()
        loadError = nil
        do {
            let page = try await client.annotationDependents(store: subject.rawValue, id: annotationId)
            guard paging.owns(request) else { return }
            dependents = page.items
            loaded = true
            paging.finishRefresh(request, nextCursor: page.pageInfo.nextCursor)
        } catch {
            guard paging.owns(request) else { return }
            paging.failRefresh(request)
            // Closed before the answer: opening again asks again.
            if !Task.isCancelled { loadError = error }
        }
    }

    private func loadMore() async {
        guard let client = store.search, let request = paging.beginLoadMore() else { return }
        do {
            let page = try await client.annotationDependents(
                store: subject.rawValue,
                id: annotationId,
                cursor: request.cursor
            )
            guard paging.owns(request) else { return }
            let fresh = appendUnique(page.items, to: &dependents, id: \.self)
            paging.finishLoadMore(request, nextCursor: page.pageInfo.nextCursor, madeProgress: !fresh.isEmpty)
        } catch {
            paging.failLoadMore(request, error: error)
        }
    }
}

@available(iOS 17.0, *)
struct AnnotationDependentRow: View {
    let dependent: AnnotationDependent

    var body: some View {
        Text([dependent.kind.uppercased(), dependent.title?.nilIfBlank ?? dependent.id].joined(separator: " · "))
            .scaledFont(size: 11)
            .foregroundStyle(Theme.textSecondary)
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.sm)
            .padding(.vertical, Theme.Spacing.xs)
            .background(Theme.bgTertiary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
    }
}
#endif
