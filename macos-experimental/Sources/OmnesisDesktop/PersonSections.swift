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
        let count = merged.count.formatted()
        DesktopSection(title: merged.count == 1 ? "1 person merged into this profile" : "\(count) people merged into this profile") {
            Text("Their aliases, documents and interactions are included here.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            VStack(spacing: 6) {
                ForEach(merged) { entry in
                    DesktopMergedProfileRow(entry: entry, sources: Self.sources(entry, catalog: store.sourceArtwork.catalog)) {
                        open(entry.id, entry.canonicalName)
                    }
                }
            }
        }
        .accessibilityIdentifier("person-merged-from")
    }

    static func sources(_ entry: MergedFromPerson, catalog: DesktopSourceCatalog) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        return entry.sourceIds.map { catalog.identity(sourceId: $0) }
            .filter { $0.art.image != nil && seen.insert($0.type).inserted }
    }
}

private struct DesktopMergedProfileRow: View {
    let entry: MergedFromPerson
    let sources: [DesktopSourceIdentity]
    let open: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: open) {
            HStack(spacing: 9) {
                DesktopAvatar(name: entry.canonicalName, size: 22).accessibilityHidden(true)
                Text(verbatim: entry.canonicalName).font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                    .foregroundStyle(DesktopTheme.accent).underline(hovered).lineLimit(1).truncationMode(.middle)
                HStack(spacing: 4) {
                    ForEach(sources, id: \.type) { source in
                        DesktopIdentityIcon(art: source.art, size: 14).help(source.name)
                    }
                }
                Spacer(minLength: 0)
                if let date = DesktopFriendlyDate.parse(entry.appliedAt) {
                    Text("Merged \(date.formatted(.dateTime.month(.abbreviated).day().year()))")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(hovered ? DesktopTheme.accent : DesktopTheme.border))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .help(([entry.canonicalName] + sources.map(\.name)).joined(separator: " · "))
        .accessibilityIdentifier("person-merged-from-" + entry.id)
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
