// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Possible duplicates: each group shows who may be the same person, what Omnesis thinks, a
/// tick per person to leave someone out, and two clear answers. Dismissed groups have their own list.
struct DesktopMergeCandidatesView: View {
    @Environment(DesktopStore.self) private var store
    var context: DesktopAPIContext?
    @State private var model: DesktopMergeCandidatesModel
    @State private var status = DesktopMergeStatus.pending
    @State private var query = ""
    @State private var showingRules = false
    @StateObject private var actions = DesktopActionRunner()
    @FocusState private var searchFocused: Bool

    @MainActor init(context: DesktopAPIContext? = nil, model: DesktopMergeCandidatesModel? = nil) {
        self.context = context
        _model = State(initialValue: model ?? DesktopMergeCandidatesModel())
    }

    private var request: DesktopPeopleRequest {
        DesktopPeopleRequest(contextID: context?.id, query: query, filter: status.rawValue)
    }

    var body: some View {
        DesktopPage(title: "Possible duplicates", subtitle: subtitle) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopSearchField(prompt: "Search names or addresses", text: $query, focused: $searchFocused,
                                   identifier: "merge-candidates-search") {}
                    .frame(maxWidth: 360)
                Picker("Show", selection: $status) {
                    ForEach(DesktopMergeStatus.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented).controlSize(.large).labelsHidden().fixedSize()
                .frame(height: DesktopDesignTokens.Control.height)
                .accessibilityIdentifier("merge-candidates-status")
                Spacer()
                Button("Merge Decisions…") { showingRules = true }
                    .accessibilityIdentifier("merge-candidates-rules")
            }
            if status == .pending {
                Text("Tick the people who are the same person and untick anyone who isn’t, then merge them.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            if let notice = model.notice {
                DesktopStatusCard(kind: .ready, title: notice).accessibilityIdentifier("merge-candidates-notice")
            }
            if !model.matches(request) {
                DesktopLoadingRows(count: 3, style: .people)
                    .accessibilityIdentifier("merge-clusters-loading")
            } else if let failure = model.failure, model.clusters.isEmpty {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(status: status, query: query, context: scope) }
                }
            } else if model.clusters.isEmpty, model.hasMore {
                DesktopLoadingRows(count: 3, style: .people)
            } else if model.clusters.isEmpty {
                empty
            } else {
                if let failure = model.failure { DesktopInlineFailure(message: failure) }
                LazyVStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                    ForEach(model.clusters) { cluster in clusterCard(cluster) }
                }
                if model.hasMore {
                    DesktopActionButton(title: "Load More", workingTitle: "Loading…") {
                        guard let context else { return }
                        try await model.loadMore(status: status, query: query, context: context)
                    }
                    .accessibilityIdentifier("merge-candidates-more")
                }
            }
        }
        .task(id: request) {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await model.load(status: status, query: query, context: context)
        }
        .desktopPage(isPresented: $showingRules) {
            DesktopMergeRulesView(context: context).environment(store)
        }
    }

    private var subtitle: String {
        guard let counts = model.counts else { return "Omnesis thinks these may be the same person. Your answer teaches it." }
        return "\(counts.pending.formatted()) to review · \(counts.denied.formatted()) marked not the same"
    }

    @ViewBuilder private var empty: some View {
        if !query.isEmpty {
            DesktopEmptyState(symbol: "magnifyingglass", title: "No group matches “\(query)”",
                              message: "Try part of a name, an email address or a phone number.")
        } else if status == .denied {
            DesktopEmptyState(symbol: "person.2.slash", title: "Nothing dismissed yet",
                              message: "Groups you mark as not the same are listed here and never suggested again.")
        } else {
            DesktopEmptyState(symbol: "checkmark.circle", title: "Nothing to review", message: "Everyone appears once.")
        }
    }

    private func clusterCard(_ cluster: DesktopMergeCluster) -> some View {
        let included = model.included(cluster)
        let key = cluster.id
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Text(cluster.title).font(DesktopDesignTokens.Typography.section)
                Text(status == .pending ? "\(included.count) of \(cluster.people.count) ticked" : "\(cluster.people.count) people")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                Spacer()
                if status == .pending {
                    Button(included.count == cluster.people.count ? "Untick All" : "Tick All") { model.toggleAll(cluster) }
                        .buttonStyle(.plain).foregroundStyle(DesktopTheme.accent)
                }
            }
            ForEach(cluster.people) { person in member(person, in: cluster, included: included.contains(person.id)) }
            ForEach(cluster.notes, id: \.candidate.id) { note in opinion(note, showsPair: cluster.notes.count > 1) }
            if status == .pending {
                HStack {
                    if case let .failed(message) = actions.phase(key) {
                        Text(message).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                    }
                    Spacer()
                    if actions.isWorking(key) { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
                    Button("Not the Same") { decide(cluster, same: false) }.buttonStyle(DesktopButtonStyle())
                        .help("These won’t be suggested as one person again.")
                        .accessibilityIdentifier("merge-candidate-dismiss-" + key)
                    Button(mergeTitle(included.count, of: cluster.people.count)) {
                        decide(cluster, same: true)
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(included.count < 2)
                    .accessibilityIdentifier("merge-candidate-merge-" + key)
                }
                .disabled(actions.isWorking(key))
            }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("merge-candidate-" + key)
    }

    private func mergeTitle(_ included: Int, of people: Int) -> String {
        included == people ? "Same Person" : included < 2 ? "Merge" : "Merge \(included)"
    }

    private func member(_ person: MergeRulePerson, in cluster: DesktopMergeCluster, included: Bool) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if status == .pending {
                Toggle(isOn: Binding(get: { included }, set: { _ in model.toggle(person.id, in: cluster) })) { EmptyView() }
                    .toggleStyle(.desktopCheckbox).labelsHidden()
                    .accessibilityLabel("Include \(person.canonicalName)")
            }
            DesktopAvatar(name: person.canonicalName, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(person.canonicalName).font(DesktopDesignTokens.Typography.body.weight(.medium))
                if let aliases = person.aliases, !aliases.isEmpty {
                    Text(aliases.prefix(4).map(\.alias).joined(separator: ", "))
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(2)
                        .textSelection(.enabled)
                }
            }
            Spacer()
            HStack(spacing: 4) {
                ForEach(sources(person), id: \.type) { source in
                    DesktopIdentityIcon(art: source.art, size: 16).help(source.name)
                }
            }
        }
    }

    @ViewBuilder private func opinion(_ note: DesktopMergeSuggestion, showsPair: Bool) -> some View {
        if let stance = note.stance {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "sparkles").foregroundStyle(DesktopTheme.secondary).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(stance.sentence).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        if showsPair {
                            Text(note.pair).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        }
                        if let reason = note.reason {
                            Text(reason).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("merge-candidate-opinion-" + note.candidate.id)
                if let judgement = note.judgement {
                    DesktopMergeTechnicalDetails(judgement: judgement)
                        .accessibilityIdentifier("merge-candidate-technical-" + note.candidate.id)
                }
            }
        }
    }

    private func sources(_ person: MergeRulePerson) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        return (person.sourceIds ?? []).map { store.sourceIdentity($0) }.filter { seen.insert($0.type).inserted }
    }

    private func decide(_ cluster: DesktopMergeCluster, same: Bool) {
        guard let context else { return }
        actions.run(cluster.id) { try await model.decide(cluster, same: same, status: status, query: query, context: context) }
    }
}

/// The check behind an opinion or a merge: its answer, scores and model, folded until asked for.
struct DesktopMergeTechnicalDetails: View {
    let judgement: DesktopMergeJudgement

    var body: some View {
        DisclosureGroup("Technical details") {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(judgement.technicalLines, id: \.self) { Text($0) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .foregroundStyle(DesktopTheme.secondary)
    }
}
