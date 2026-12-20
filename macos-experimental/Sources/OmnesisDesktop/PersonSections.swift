// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Shown on a person merged into someone else: who they are now part of, and the decisions that
/// joined them, each of which can be removed to split them again.
struct DesktopPersonMergedIntoCard: View {
    let person: PersonDetail
    let rules: [MergeRule]
    let remove: @MainActor (MergeRule) async throws -> Void
    let open: (String, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            DesktopStatusCard(
                kind: .off,
                title: "Now part of \(person.mergedIntoCanonicalName ?? "another person")",
                message: "Everything about this identity shows on that person’s page."
            ) {
                if let target = person.mergedInto {
                    Button("Open \(person.mergedIntoCanonicalName ?? "Person")") {
                        open(target, person.mergedIntoCanonicalName ?? "")
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("person-merged-into-open")
                }
            }
            if !rules.isEmpty {
                DesktopSection(title: "Why they were merged") {
                    DesktopPersonRuleList(rules: rules, remove: remove)
                }
            }
        }
        .accessibilityIdentifier("person-merged-into")
    }
}

/// The identities merged into this person, each with its sources and when it was merged.
struct DesktopPersonMergedFromList: View {
    @Environment(DesktopStore.self) private var store
    let merged: [MergedFromPerson]
    let open: (String, String) -> Void

    var body: some View {
        DesktopSection(title: "Merged into this person",
                       footnote: "Each was a separate person before. Open one to see its own record.") {
            DesktopRowList(items: merged) { entry in
                DesktopListRow(
                    title: entry.canonicalName, detail: Self.detail(entry, source: store.sourceIdentity),
                    art: nil, action: { open(entry.id, entry.canonicalName) }
                ) {
                    HStack(spacing: 4) {
                        ForEach(Self.sources(entry, source: store.sourceIdentity), id: \.type) { source in
                            DesktopIdentityIcon(art: source.art, size: 16).help(source.name)
                        }
                    }
                }
                .accessibilityIdentifier("person-merged-from-" + entry.id)
            }
        }
        .accessibilityIdentifier("person-merged-from")
    }

    static func sources(_ entry: MergedFromPerson, source: (String) -> DesktopSourceIdentity) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        return entry.sourceIds.map(source).filter { seen.insert($0.type).inserted }
    }

    /// "maya@example.com, +1 555 010 0101 · merged 3 days ago".
    static func detail(_ entry: MergedFromPerson, source: (String) -> DesktopSourceIdentity) -> String {
        let aliases = entry.aliases.filter { $0.aliasType != "name" }.prefix(2).map(\.alias)
        let when = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(entry.appliedAt)).map { "merged \($0)" }
        return (Array(aliases) + [when].compactMap { $0 }).joined(separator: " · ")
    }
}

/// Merge decisions, each with the two identities it joins and who made it. Removing the owner's
/// decision, or vetoing Omnesis's own, splits the two again after a confirmation.
struct DesktopPersonRuleList: View {
    let rules: [MergeRule]
    let remove: @MainActor (MergeRule) async throws -> Void
    @StateObject private var actions = DesktopActionRunner()
    @State private var confirming: MergeRule?

    var body: some View {
        DesktopRowList(items: rules) { rule in
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: rule.kind == "system" ? "sparkles" : "person.crop.circle.badge.checkmark")
                    .foregroundStyle(DesktopTheme.secondary).frame(width: 20).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(DesktopMergeRuleText.sides(rule)).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .lineLimit(2).textSelection(.enabled)
                    Text(Self.detail(rule)).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if case let .failed(message) = actions.phase(rule.id) {
                        Text(message).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                    }
                }
                Spacer(minLength: DesktopDesignTokens.Space.medium)
                if actions.isWorking(rule.id) {
                    DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working")
                } else {
                    Button(DesktopMergeRuleText.action(rule)) { confirming = rule }
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("person-rule-remove-" + rule.id)
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(DesktopMergeRuleText.sides(rule))
            .accessibilityValue(Self.detail(rule))
            .accessibilityIdentifier("person-rule-" + rule.id)
        }
        .confirmationDialog(
            confirming.map { "\(DesktopMergeRuleText.action($0)) this merge?" } ?? "",
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            titleVisibility: .visible,
            presenting: confirming
        ) { rule in
            Button(DesktopMergeRuleText.action(rule), role: .destructive) {
                actions.run(rule.id) { try await remove(rule) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { rule in
            Text("\(rule.sideA.alias) and \(rule.sideB.alias) become separate people again within a few seconds.")
        }
    }

    /// "Merged by you · same email address · 12 Mar 2026".
    static func detail(_ rule: MergeRule) -> String {
        var parts = [DesktopMergeRuleText.origin(rule)]
        if let reason = rule.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty { parts.append(reason) }
        if let date = DesktopFriendlyDate.short(DesktopFriendlyDate.parse(rule.createdAt)) { parts.append(date) }
        return parts.joined(separator: " · ")
    }
}

/// How often the owner and this person write to each other, recently and over all time.
struct DesktopPersonInteractionSection: View {
    let interaction: DesktopInteraction

    var body: some View {
        DesktopSection(title: "Interaction",
                       footnote: "Scores weigh how much you exchange with each other. Recent weighs newer exchanges more: one a year old counts half.") {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                DesktopInspectorField(label: "Exchanges", value: Self.counts(interaction))
                if let recent = DesktopInteraction.line(interaction.recent) {
                    DesktopInspectorField(label: "Recent", value: recent)
                }
                if let lifetime = DesktopInteraction.line(interaction.lifetime) {
                    DesktopInspectorField(label: "All time", value: lifetime)
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium)
        }
        .accessibilityIdentifier("person-interaction")
    }

    /// "12 in · 8 out": documents from them to you, and from you to them.
    static func counts(_ interaction: DesktopInteraction) -> String {
        "\(interaction.inboundCount.formatted()) in · \(interaction.outboundCount.formatted()) out"
    }
}
