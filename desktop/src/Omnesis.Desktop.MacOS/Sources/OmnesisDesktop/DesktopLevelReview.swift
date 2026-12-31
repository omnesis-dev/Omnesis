// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// What differs, for someone who uses an access level, between its saved permissions and the edited ones.
struct DesktopLevelChanges {
    struct Pair: Equatable, Identifiable {
        let id: String
        let title: String
        let before: String
        let after: String
    }

    struct Source: Equatable, Identifiable {
        let id: String
        let change: String
    }

    /// The changed accounts of one capability.
    struct Accounts: Equatable, Identifiable {
        let id: String
        let title: String
        let sources: [Source]
    }

    let name: Pair?
    let permissions: Pair?
    let accounts: [Accounts]
    let rest: [Pair]

    init(
        name: (before: String, after: String), before: DesktopGrantDraft, after: DesktopGrantDraft, sources: [String],
        policies: [AccessPolicyFamilySummary]
    ) {
        func pair(_ id: String, _ title: String, _ was: String, _ will: String) -> Pair? {
            was == will ? nil : Pair(id: id, title: title, before: was, after: will)
        }
        self.name = pair("name", "Name", name.before, name.after)
        permissions = pair("permissions", "Permissions", Self.permissions(before), Self.permissions(after))
        accounts = [
            Self.accounts(
                "answer-data",
                "Sources for asking questions",
                before.reading(answer: true),
                after.reading(answer: true),
                sources
            ),
            Self.accounts(
                "direct-data",
                "Sources for reading documents",
                before.reading(answer: false),
                after.reading(answer: false),
                sources
            ),
        ].compactMap { $0 }
        let bothAnswer = before.answer != nil && after.answer != nil
        rest = [
            pair("future", "New sources", Self.future(before), Self.future(after)),
            pair("release", "Privacy review", Self.release(before, policies), Self.release(after, policies)),
            pair("watches", "Watches", Self.watches(before), Self.watches(after)),
            bothAnswer ? pair("approvals", "Approving from the assistant’s own app", Self.approvals(before), Self.approvals(after)) : nil,
        ].compactMap { $0 }
    }

    private static func permissions(_ draft: DesktopGrantDraft) -> String {
        let held = [
            draft.answer == nil ? nil : "Ask questions", draft.direct == nil ? nil : "Read original documents",
            draft.notes ? "Add notes" : nil,
        ].compactMap { $0 }
        return held.isEmpty ? "None" : held.joined(separator: ", ")
    }

    private static func future(_ draft: DesktopGrantDraft) -> String {
        func term(_ boundary: AccessSourceBoundary) -> String {
            boundary.allowsFutureSources ? "automatic" : "blocked"
        }
        let terms = [draft.answer.map { "Asking questions: \(term($0.sources))" }, draft.direct.map { "Reading documents: \(term($0))" }]
        let known = terms.compactMap { $0 }
        return known.isEmpty ? "Blocked" : known.joined(separator: " · ")
    }

    private static func release(_ draft: DesktopGrantDraft, _ policies: [AccessPolicyFamilySummary]) -> String {
        guard let answer = draft.answer else { return "Blocked" }
        guard answer.reviewed else { return "No privacy review" }
        return "Reviewed under \(policies.first { $0.id == answer.policyFamilyId }?.name ?? "Unnamed policy")"
    }

    private static func watches(_ draft: DesktopGrantDraft) -> String {
        draft.answer?.watches.term ?? "No watches"
    }

    private static func approvals(_ draft: DesktopGrantDraft) -> String {
        let choice = draft.answer?.agentAppApprovals ?? AccessAgentAppApprovals()
        let place = switch (choice.cards, choice.terminal) {
        case (false, false): "Only in Omnesis"
        case (true, false): "Cards in chat apps"
        case (true, true): "Cards in chat apps and questions in the terminal"
        case (false, true): "Questions in the terminal"
        }
        return choice.show == .link && (choice.cards || choice.terminal) ? "\(place), with a link" : place
    }

    /// Only the accounts whose content changes. What stays shared with another choice of items says so.
    private static func accounts(
        _ id: String, _ title: String, _ before: DesktopGrantDraft.Reading?, _ after: DesktopGrantDraft.Reading?, _ sources: [String]
    )
        -> Accounts? {
        let changed = sources.compactMap { source -> Source? in
            let (was, will) = (term(before, source), term(after, source))
            if was != will { return Source(id: source, change: "\(was) → \(will)") }
            guard let before, let after, after.sources.allows(source),
                  !before.filter(source).matches(after.filter(source)) else { return nil }
            return Source(id: source, change: "\(will) · different items")
        }
        return changed.isEmpty ? nil : Accounts(id: id, title: title, sources: changed)
    }

    private static func term(_ reading: DesktopGrantDraft.Reading?, _ source: String) -> String {
        guard let reading else { return "Blocked" }
        return reading.sources.allows(source) ? accessBoundaryStatus(reading.filters.policy(sourceId: source)) : "Not shared"
    }
}

extension DesktopGrantDraft {
    /// The sources and filters of one of the two capabilities that read.
    struct Reading {
        let sources: AccessSourceBoundary
        let filters: Filters

        func filter(_ source: String) -> Filters {
            Filters(policies: filters.policy(sourceId: source).map { [$0] } ?? [])
        }
    }

    func reading(answer asking: Bool) -> Reading? {
        asking ? answer.map { Reading(sources: $0.sources, filters: $0.filters) } : direct
            .map { Reading(sources: $0, filters: directFilters) }
    }
}

/// Each change before and after, and everyone it reaches, before an access level is saved.
struct DesktopLevelReviewView: View {
    let model: DesktopAssistantPermissions
    let level: AccessLevelSummary
    let name: String
    let context: DesktopAPIContext?
    /// The access levels and connections as they are now; the editor's own until they are read.
    @Binding var latest: AccessOverview?
    /// Leaves the editor, and this page with it.
    let finished: () async -> Void
    @Environment(DesktopStore.self) private var store
    @State private var failure: String?
    @State private var saving = false

    private var overview: AccessOverview? {
        latest ?? model.overview
    }

    /// Someone saved the level since the owner began: what the page compares with is no longer so.
    private var moved: Bool {
        guard !saving, let latest else { return false }
        return latest.levels.first { $0.id == level.id }?.revision != level.revision
    }

    private var changes: DesktopLevelChanges {
        DesktopLevelChanges(
            name: (level.name, name), before: model.original, after: model.draft, sources: model.knownSourceIds,
            policies: overview?.policyFamilies ?? []
        )
    }

    var body: some View {
        let changes = changes
        DesktopPage(title: "Review changes", subtitle: level.name, width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure {
                DesktopInlineFailure(message: failure).accessibilityIdentifier("access-level-save-failure")
            } else if moved {
                DesktopStatusCard(
                    kind: .attention, title: "This access level changed elsewhere",
                    message: "Go back to see the latest version."
                ).accessibilityIdentifier("access-level-review-moved")
            }
            ForEach([changes.name, changes.permissions].compactMap { $0 }) { pair($0) }
            ForEach(changes.accounts) { data in
                DesktopSection(title: data.title) {
                    DesktopRowList(items: data.sources) { source in row(source) }
                }.accessibilityIdentifier("access-level-change-\(data.id)")
            }
            ForEach(changes.rest) { pair($0) }
            affected
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { actions }
        .task(id: context?.id) {
            if let context { latest = await Self.read(context) ?? latest }
        }
    }

    /// The access levels and connections as they are now, or nil when they could not be read.
    static func read(_ context: DesktopAPIContext) async -> AccessOverview? {
        guard let read: DesktopAccessEnvelope = try? await context.request("GET", "admin/access"),
              context.isCurrent, !Task.isCancelled else { return nil }
        return read.overview
    }

    private func pair(_ change: DesktopLevelChanges.Pair) -> some View {
        DesktopSection(title: change.title) {
            DesktopRowGroup {
                line("Before", change.before)
                DesktopRowSeparator()
                line("After", change.after)
            }
        }.accessibilityIdentifier("access-level-change-\(change.id)")
    }

    private func line(_ title: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
            Text(title).foregroundStyle(DesktopTheme.secondary).frame(width: 56, alignment: .leading)
            Text(value).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(DesktopDesignTokens.Typography.body)
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private func row(_ source: DesktopLevelChanges.Source) -> some View {
        let known = model.sources.first { $0.id == source.id }
        let name = known?.name ?? source.id
        return DesktopListRow(
            title: known?.available == false ? "\(name) · Disconnected" : name, detail: source.change,
            art: store.sourceIdentity(source.id).art
        )
    }

    private struct User: Identifiable {
        let id: String
        let name: String
        let kind: String
        let art: DesktopIdentityArt
    }

    private var users: [User] {
        let connections = overview.map { DesktopAssistantEntry.entries($0) } ?? []
        let devices = (overview?.levels.first { $0.id == level.id } ?? level).devices ?? []
        return connections.filter { $0.levelId == level.id }.map {
            User(id: $0.id, name: $0.name, kind: "Assistant", art: DesktopAssistantBrand.art(for: $0.clientName))
        } + devices.map {
            User(id: "device/" + $0.id, name: $0.name, kind: "Integration", art: DesktopAssistantBrand.art(for: $0.name))
        }
    }

    private var affected: some View {
        let users = users
        return DesktopSection(
            title: "Who this changes",
            footnote: users.isEmpty ? nil : "They receive the new permissions by themselves. Nobody has to connect again."
        ) {
            if users.isEmpty {
                Text("Nothing uses this access level yet.").font(DesktopDesignTokens.Typography.body)
                    .foregroundStyle(DesktopTheme.secondary)
            } else {
                DesktopRowList(items: users) { DesktopListRow(title: $0.name, detail: $0.kind, art: $0.art) }
            }
        }.accessibilityIdentifier("access-level-affected")
    }

    private var actions: some View {
        HStack {
            Spacer()
            DesktopActionButton(
                title: "Save Access Level", workingTitle: "Saving…", doneTitle: "Saved",
                primary: true, showsFailure: false, identifier: "access-level-save"
            ) { try await save() }
                .disabled(moved || saving)
        }
        .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth)
        .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
        .padding(.vertical, DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity)
        .background(DesktopTheme.canvas)
        .overlay(alignment: .top) { Divider() }
    }

    private func save() async throws {
        failure = nil
        saving = true
        defer { saving = false }
        do {
            guard let context else { throw DesktopAPIError.message("Your library isn’t connected.") }
            try await model.saveLevel(name: name, context: context)
        } catch {
            if !(error is CancellationError) { failure = error.localizedDescription }
            // The editor behind this page offers the latest version when that is why it was refused.
            if let context { latest = await Self.read(context) ?? latest }
            throw error
        }
        await finished()
    }
}
