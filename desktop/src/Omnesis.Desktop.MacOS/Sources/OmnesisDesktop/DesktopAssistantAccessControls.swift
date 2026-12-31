// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Observation
import Omnesis
import SwiftUI

/// Which sources an assistant may use: Allow all and Block all, then one row per source with its
/// checkbox first and the whole row clickable, then whether sources added later are shared.
struct DesktopAccessSourcePicker: View {
    let sources: [AccessSourceInstance]
    let isAllowed: (String) -> Bool
    let setAllowed: (String, Bool) -> Void
    let allowsFuture: Bool
    let setFuture: (Bool) -> Void
    let allowAll: () -> Void
    let blockAll: () -> Void
    var identifier = "assistant-sources"
    var filters: FilterActions?
    var canToggle: (String, Bool) -> Bool = { _, _ in true }
    @State private var editing: Selection?
    @State private var query = ""
    /// From this many on, a list is searched rather than read.
    private static let searchedFrom = 9

    struct FilterActions {
        let context: DesktopAPIContext?
        let levelId: String
        let capability: String
        let enabled: Bool
        let policy: (String) -> ScopePolicy?
        let change: (String, ScopePolicy?) -> Void
    }

    private struct Selection: Identifiable {
        let id = UUID()
        let source: AccessSourceInstance
        let client: DesktopFilterClient
        let actions: FilterActions
        let policy: ScopePolicy?
    }

    @Environment(DesktopStore.self) private var store

    private var shown: [AccessSourceInstance] {
        let wanted = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard sources.count >= Self.searchedFrom, !wanted.isEmpty else { return sources }
        return sources.filter { source in
            [accountLabel(source), source.id, store.sourceIdentity(source.id).name].contains { $0.localizedStandardContains(wanted) }
        }
    }

    private var allowedCount: Int {
        sources.filter { isAllowed($0.id) }.count
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Text(sources.isEmpty ? "No sources connected yet" : "\(allowedCount) of \(sources.count) allowed")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .accessibilityIdentifier("\(identifier)-count")
                Spacer()
                if !sources.isEmpty {
                    Button("Allow All", action: allowAll).buttonStyle(DesktopButtonStyle())
                        .disabled(allowedCount == sources.count)
                        .accessibilityIdentifier("\(identifier)-allow-all")
                    Button("Block All", action: blockAll).buttonStyle(DesktopButtonStyle())
                        .disabled(allowedCount == 0 && !allowsFuture)
                        .accessibilityIdentifier("\(identifier)-block-all")
                }
            }
            if sources.count >= Self.searchedFrom {
                TextField("Find a source", text: $query).desktopField().accessibilityIdentifier("\(identifier)-search")
                if shown.isEmpty {
                    Text("No sources match.").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
            DesktopRowGroup {
                ForEach(Array(shown.enumerated()), id: \.element.id) { index, source in
                    if index > 0 { DesktopRowSeparator() }
                    VStack(alignment: .leading, spacing: 0) {
                        HStack {
                            row(source)
                                .disabled(!canToggle(source.id, !isAllowed(source.id)))
                            if let filters { filterButton(source, filters) }
                        }
                        if source.available, isAllowed(source.id), let filters, let context = filters.context,
                           let policy = filters.policy(source.id), policy.sourceId == source.id {
                            DesktopFilterImpact(client: DesktopFilterClient(context: context), policy: policy)
                                .id(policy).id(context.id)
                                .padding(.horizontal, DesktopDesignTokens.Space.medium)
                                .padding(.bottom, DesktopDesignTokens.Space.small)
                        }
                    }
                }
                if !shown.isEmpty { DesktopRowSeparator() }
                Toggle(isOn: Binding(get: { allowsFuture }, set: setFuture)) {
                    Text("Also sources you add later").font(DesktopDesignTokens.Typography.body)
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }
                .toggleStyle(.desktopCheckbox)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
                .accessibilityIdentifier("\(identifier)-future")
            }
        }
        .onChange(of: filters?.context?.id) { editing = nil }
        .sheet(item: $editing) { selection in
            let actions = selection.actions
            let source = selection.source
            DesktopSourceFilterEditor(
                source: source, levelId: actions.levelId, capability: actions.capability,
                initialPolicy: selection.policy, authoringEnabled: actions.enabled && isAllowed(source.id),
                client: selection.client, resync: { try await selection.client.resync(source.id) }
            ) { policy in
                guard selection.client.isCurrent, actions.policy(source.id) == selection.policy else { return }
                actions.change(source.id, policy)
            }
        }
    }

    @ViewBuilder
    private func filterButton(_ source: AccessSourceInstance, _ actions: FilterActions) -> some View {
        let saved = actions.policy(source.id)
        let allowed = isAllowed(source.id)
        if accessFilterEntryVisible(
            authoringEnabled: actions.enabled, sourceAllowed: allowed,
            hasDeclaration: source.filterable == true, hasSavedPolicy: saved != nil
        ) {
            let label = allowed ? accessBoundaryStatus(saved) : "Filter excluded on save"
            Button {
                guard let context = actions.context, context.isCurrent else { return }
                editing = Selection(source: source, client: DesktopFilterClient(context: context), actions: actions, policy: saved)
            } label: {
                Label(label, systemImage: saved == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
            }
            .buttonStyle(DesktopButtonStyle())
            .disabled(actions.context == nil)
            .accessibilityLabel("Filter \(accountLabel(source)), \(label)")
            .accessibilityIdentifier("\(identifier)-filter-\(source.id)")
            .padding(.trailing, DesktopDesignTokens.Space.medium)
        }
    }

    private func accountLabel(_ source: AccessSourceInstance) -> String {
        let duplicate = sources.contains { $0.id != source.id && $0.name == source.name }
        let name = duplicate ? "\(source.name) · \(source.id)" : source.name
        return source.available ? name : "\(name) · Disconnected"
    }

    private func row(_ source: AccessSourceInstance) -> some View {
        let identity = store.sourceIdentity(source.id)
        return Toggle(isOn: Binding(get: { isAllowed(source.id) }, set: { setAllowed(source.id, $0) })) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopIdentityIcon(art: identity.art, size: 22)
                Text(accountLabel(source)).font(DesktopDesignTokens.Typography.body).lineLimit(2).help(accountLabel(source))
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .toggleStyle(.desktopCheckbox)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .accessibilityIdentifier("\(identifier)-\(source.id)")
    }
}

/// Whether the library has a model to answer with. Without one, an assistant's questions can't be
/// answered, though it can still read documents directly.
@MainActor @Observable
final class DesktopAnswerModelProbe {
    /// Nil until read, or when the library's AI settings could not be read.
    private(set) var hasAnswerModel: Bool?

    func load(_ context: DesktopAPIContext?) async {
        guard let context else { return }
        do {
            let overview = try await context.perform { try await $0.admin.modelOverview() }
            hasAnswerModel = Self.hasAnswerModel(overview)
        } catch {
            // Unknown: the notice stays hidden rather than claiming a model is missing.
            hasAnswerModel = nil
        }
    }

    nonisolated static func hasAnswerModel(_ overview: ModelsOverview) -> Bool {
        overview.inference.assignments["agent"] != nil
    }
}

/// Said beside Ask questions while no model is chosen: what that means and how to fix it.
struct DesktopNoAnswerModelNotice: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "Omnesis can’t answer questions until you choose an AI model",
            message: "Until then, allow Read original documents so the assistant can search your library directly."
        ) {
            Button("Choose a Model") { store.openSettings("ai") }.buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("assistant-choose-model")
        }
        .accessibilityIdentifier("assistant-no-model")
    }
}
