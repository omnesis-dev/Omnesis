// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Which suggestions the page lists: those waiting for the owner, or those they dismissed. Merges already made are on
/// the Merged people page.
@available(iOS 17.0, *)
enum MergeCandidateStatus: String, CaseIterable, Identifiable {
    case pending, denied
    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .pending: String(localized: "To review")
        case .denied: String(localized: "Dismissed")
        }
    }
}

/// People Omnesis found who may be the same person, one group of rows per suggestion.
@available(iOS 17.0, *)
struct MergeCandidatesView: View {
    @Environment(AppStore.self) private var store

    @State private var page: MergeCandidatesPage?
    @State private var status: MergeCandidateStatus = .pending
    @State private var query = ""
    @State private var loading = true
    @State private var loadError: Error?
    @State private var paging = CursorPagingState()

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(String(localized: "Possible duplicates"))
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await load() }
            .task(id: "\(status.rawValue):\(query)") {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                await load()
            }
            .omnesisColorScheme()
    }

    @ViewBuilder
    private var content: some View {
        if loading, page == nil {
            LoadingSkeleton(style: .people).page
        } else if let loadError, page == nil {
            GatewayErrorView(
                context: "load possible duplicates",
                error: loadError,
                onRetry: { Task { await load() } }
            )
        } else if let page {
            MergeCandidatesList(
                page: page,
                status: $status,
                query: $query,
                paging: paging,
                onLoadMore: { Task { await loadMore() } },
                onMerge: { personIds in try await merge(personIds) },
                onDismiss: { candidateIds in try await dismiss(candidateIds) }
            )
        }
    }

    private func load() async {
        let request = paging.beginRefresh()
        guard let client = store.search else {
            loadError = URLError(.cannotConnectToHost)
            loading = false
            paging.failRefresh(request)
            return
        }
        loading = true
        do {
            let loaded = try await client.listMergeCandidates(
                status: status.rawValue,
                clusterLimit: 25,
                query: query
            )
            guard paging.owns(request) else { return }
            page = loaded
            loadError = nil
            loading = false
            paging.finishRefresh(request, nextCursor: loaded.pageInfo.nextCursor)
        } catch {
            guard paging.owns(request) else { return }
            loadError = error
            loading = false
            paging.failRefresh(request)
        }
    }

    private func loadMore() async {
        guard let client = store.search else { return }
        guard let request = paging.beginLoadMore() else { return }
        do {
            let loaded = try await client.listMergeCandidates(
                status: status.rawValue,
                clusterLimit: 25,
                cursor: request.cursor,
                query: query
            )
            guard paging.owns(request) else { return }
            let current = page?.items ?? []
            var items = current
            let fresh = appendUnique(loaded.items, to: &items, id: \.id)
            page = MergeCandidatesPage(
                items: items,
                counts: loaded.counts,
                pageInfo: loaded.pageInfo
            )
            paging.finishLoadMore(
                request,
                nextCursor: loaded.pageInfo.nextCursor,
                madeProgress: !fresh.isEmpty
            )
        } catch {
            paging.failLoadMore(request, error: error)
        }
    }

    private func merge(_ personIds: [String]) async throws {
        guard let client = store.search else { throw URLError(.cannotConnectToHost) }
        _ = try await client.mergeCluster(personIds: personIds)
        await load()
    }

    private func dismiss(_ candidateIds: [String]) async throws {
        guard let client = store.search else { throw URLError(.cannotConnectToHost) }
        for id in candidateIds {
            try await client.denyMergeCandidate(id: id)
        }
        await load()
    }
}

// MARK: - One suggestion

/// One suggestion: the people it would merge, each once, and the ids of the pairs behind it, which dismissing it needs.
/// Built from the flat list of pairs, in the gateway's order.
@available(iOS 17.0, *)
struct MergeCandidateCluster: Identifiable {
    let id: String
    let members: [MergeRulePerson]
    let candidateIds: [String]
    /// What the assistant and the merge judge said about the pairs, where they said anything.
    let opinions: [MergeOpinion]
    /// Whether everybody starts ticked, or nobody does because an opinion on some pair is not that they are the same.
    let startsTicked: Bool

    static func build(from candidates: [MergeCandidate], dropSingletons: Bool = true) -> [MergeCandidateCluster] {
        struct Acc {
            var memberOrder: [String] = []
            var members: [String: MergeRulePerson] = [:]
            var candidateIds: [String] = []
            var opinions: [MergeOpinion] = []
        }
        var order: [String] = []
        var byCluster: [String: Acc] = [:]
        for cand in candidates {
            let cid = cand.clusterId ?? cand.id
            if byCluster[cid] == nil {
                byCluster[cid] = Acc()
                order.append(cid)
            }
            byCluster[cid]?.candidateIds.append(cand.id)
            if let opinion = MergeOpinion(cand) { byCluster[cid]?.opinions.append(opinion) }
            for person in cand.resolvedSideA + cand.resolvedSideB where byCluster[cid]?.members[person.id] == nil {
                byCluster[cid]?.memberOrder.append(person.id)
                byCluster[cid]?.members[person.id] = person
            }
        }
        return order.compactMap { cid -> MergeCandidateCluster? in
            guard let acc = byCluster[cid] else { return nil }
            let members = acc.memberOrder.compactMap { acc.members[$0] }
            // In the pending queue, a single-identity cluster has nothing to
            // merge (both sides of its candidate pair resolved to the same
            // person, e.g. already merged) — drop it rather than render a dead
            // "Merge 1" button. The accepted/denied views are read-only audits,
            // so they keep the collapsed singletons.
            if dropSingletons, members.count < 2 { return nil }
            guard !members.isEmpty else { return nil }
            return MergeCandidateCluster(
                id: cid,
                members: members,
                candidateIds: acc.candidateIds,
                opinions: acc.opinions,
                startsTicked: MergeStance.startsTicked(acc.opinions.map(\.stance))
            )
        }
    }

    /// A name-like member's name for the card title; falls back to any member.
    var title: String {
        let named = members.first {
            $0.canonicalName.contains(" ") && !$0.canonicalName.contains("@")
        }
        return named?.canonicalName
            ?? members.first?.canonicalName.nilIfBlank
            ?? String(localized: "No name")
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Possible duplicates") {
    NavigationStack {
        MergeCandidatesList(
            page: PreviewMocks.mergeCandidates,
            status: .constant(.pending),
            query: .constant(""),
            paging: CursorPagingState(nextCursor: "next")
        )
        .navigationTitle(String(localized: "Possible duplicates"))
        .navigationBarTitleDisplayMode(.inline)
    }
    .environment(AppStore.preview())
}
#endif
#endif
