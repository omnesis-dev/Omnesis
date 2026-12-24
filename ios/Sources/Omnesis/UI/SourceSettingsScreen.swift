// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A source's settings, opened from its detail screen on a gateway that
/// advertises `capabilities.sourceSettings`.
///
/// Filled from the gateway's view of the source's settings: the ones the
/// source declares, the ones Omnesis gives every source, and each hosting
/// device's own. The view says what each setting is, where its value comes
/// from and what changing it does, so nothing here knows any source by name.
/// Edits stay drafts until Save, which sends one change per scope; only Save
/// and resync reads the source again. Leaving with unsaved edits asks first.
@available(iOS 17.0, *)
struct SourceSettingsScreen: View {
    enum Banner: Equatable {
        /// A finished save, with a neutral notice when a resync asked for did not start now.
        case info(String, notice: String? = nil)
        case error(String)
    }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let sourceId: String
    /// Whether the source can be read again; one whose data is only pushed
    /// to the gateway is not offered Save and resync.
    let canResync: Bool
    @State private var settings: SourceSettings?
    @State private var loadError: Error?
    @State private var drafts: SettingDrafts
    @State private var showAdvanced: Bool
    @State private var saving = false
    @State private var banner: Banner?
    /// The gateway's reasons for refusing values, by scope then setting name.
    @State private var refused: [SettingScope: [String: String]]
    @State private var confirmingDiscard = false
    /// The field to bring into view: the first one a save was refused for.
    @State private var scrollTarget: FieldKey?

    private struct FieldKey: Hashable {
        let scope: SettingScope
        let name: String
    }

    /// `settings` fills the screen without a request (previews and snapshots);
    /// nil reads them from the gateway.
    init(
        sourceId: String,
        canResync: Bool = true,
        settings: SourceSettings? = nil,
        drafts: SettingDrafts = [:],
        showAdvanced: Bool = false,
        banner: Banner? = nil,
        refused: [SettingScope: [String: String]] = [:]
    ) {
        self.sourceId = sourceId
        self.canResync = canResync
        _settings = State(initialValue: settings)
        _drafts = State(initialValue: drafts)
        _showAdvanced = State(initialValue: showAdvanced)
        _banner = State(initialValue: banner)
        _refused = State(initialValue: refused)
    }

    var body: some View {
        Group {
            if let settings {
                ScrollViewReader { proxy in
                    Form { editor(settings) }
                        .groupedPage()
                        .scrollDismissesKeyboard(.interactively)
                        .onChange(of: scrollTarget) { _, target in
                            guard let target else { return }
                            withAnimation { proxy.scrollTo(target, anchor: .center) }
                            scrollTarget = nil
                        }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if banner != nil || !changes(settings).isEmpty || !refused.isEmpty { actionBar(settings) }
                }
            } else if let loadError {
                GatewayErrorView(context: SourceSettingsCopy.loadContext, error: loadError) { Task { await load() } }
            } else {
                LoadingSkeleton(style: .cards, label: SourceSettingsCopy.loading).padding(Theme.Spacing.lg)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Source settings")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(hasDrafts)
        .toolbar {
            if hasDrafts {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        confirmingDiscard = true
                    } label: {
                        Label(SourceSettingsCopy.back, systemImage: "chevron.left")
                    }
                }
            }
        }
        .alert(SourceSettingsCopy.discardTitle, isPresented: $confirmingDiscard) {
            Button(SourceSettingsCopy.discardConfirm, role: .destructive) {
                drafts = [:]
                dismiss()
            }
            Button(SourceSettingsCopy.keepEditing, role: .cancel) {}
        } message: {
            Text(SourceSettingsCopy.discardMessage)
        }
        .task {
            if settings == nil { await load() }
        }
        .omnesisColorScheme()
    }

    // MARK: - Editor

    @ViewBuilder
    private func editor(_ settings: SourceSettings) -> some View {
        let advancedDrafted = SourceSettingsEditing.advancedDrafted(drafts, settings: settings)
        let grouped = SourceSettingsEditing.groups(settings, showAdvanced: showAdvanced || advancedDrafted)
        let groups = grouped.groups
        let hidden = grouped.hidden
        let problems = self.problems(settings)
        PageHeader(title: sourceName, detail: SourceSettingsCopy.providerNote(settings.providerSettings))
        if groups.isEmpty, hidden == 0 {
            Section { Text(SourceSettingsCopy.empty).foregroundStyle(Theme.textSecondary) }.groupedRows()
        }
        ForEach(groups) { group in
            Section {
                ForEach(group.fields, id: \.name) { field in
                    SourceSettingFieldRow(
                        field: field,
                        current: group.values[field.name],
                        scope: group.scope,
                        draft: drafts[group.scope]?[field.name],
                        problem: problems[group.scope]?[field.name],
                        disabled: saving
                    ) { edit(group.scope, field.name, $0) }
                        .id(FieldKey(scope: group.scope, name: field.name))
                }
            } header: {
                Text(group.title)
            } footer: {
                if let text = group.hint { Text(text) }
            }
            .textCase(nil)
            .groupedRows()
        }
        // An advanced setting with an unsaved edit stays in view, so the
        // toggle that would hide it is not offered until the edit goes.
        if hidden > 0 || showAdvanced, !advancedDrafted {
            Section {
                Button(showAdvanced ? SourceSettingsCopy.hideAdvanced : SourceSettingsCopy.showAdvanced(hidden)) {
                    withAnimation { showAdvanced.toggle() }
                }
                .foregroundStyle(Theme.accent)
            }
            .groupedRows()
        }
    }

    private var sourceName: String {
        store.sourceLabel(forSourceId: sourceId) ?? store.sourceDisplayName(forType: sourceTypeOf(sourceId))
    }

    private func bannerView(_ banner: Banner) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            switch banner {
            case .info(let text, let notice):
                Label(text, systemImage: "checkmark.circle.fill").foregroundStyle(Theme.success)
                if let notice { Label(notice, systemImage: "info.circle").foregroundStyle(Theme.textSecondary) }
            case .error(let text):
                Label(text, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Theme.danger)
            }
        }
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isStaticText)
    }

    // MARK: - Save

    private func actionBar(_ settings: SourceSettings) -> some View {
        let resyncLabels = canResync ? SourceSettingsEditing.resyncLabels(drafts, settings: settings) : []
        let invalid = !SourceSettingsEditing.problems(drafts, settings: settings).isEmpty
        return VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            if let banner {
                bannerView(banner)
            } else if !refused.isEmpty {
                bannerView(.error(SourceSettingsCopy.refused))
            }
            if !changes(settings).isEmpty {
                if !resyncLabels.isEmpty {
                    Text(SourceSettingsCopy.saveResyncHint(resyncLabels))
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(SourceSettingsCopy.saveAndResync) { Task { await save(resync: true) } }
                        .buttonStyle(GroupedSecondaryButtonStyle())
                        .disabled(invalid || saving)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.Spacing.lg) { saveButtons(invalid: invalid) }
                    VStack(spacing: Theme.Spacing.sm) { saveButtons(invalid: invalid) }
                }
            }
        }
        .padding(.horizontal, Theme.Spacing.lg)
        .padding(.vertical, Theme.Spacing.md)
        .background(Theme.bgPrimary)
        .overlay(alignment: .top) { Rectangle().fill(Theme.border).frame(height: 1) }
    }

    @ViewBuilder
    private func saveButtons(invalid: Bool) -> some View {
        Button(SourceSettingsCopy.discard) {
            drafts = [:]
            banner = nil
            refused = [:]
        }
        .foregroundStyle(Theme.textSecondary)
        .fixedSize()
        .frame(minHeight: Theme.tapTarget)
        .disabled(saving)
        Button(saving ? SourceSettingsCopy.saving : SourceSettingsCopy.save) { Task { await save(resync: false) } }
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(invalid || saving)
    }

    private var hasDrafts: Bool {
        drafts.values.contains { !$0.isEmpty }
    }

    private func changes(_ settings: SourceSettings) -> [ScopedSettingsChange] {
        SourceSettingsEditing.changes(drafts, settings: settings)
    }

    /// What is wrong with each drafted value: the editor's own checks, else
    /// the gateway's reason from the last save.
    private func problems(_ settings: SourceSettings) -> [SettingScope: [String: String]] {
        refused.merging(SourceSettingsEditing.problems(drafts, settings: settings)) { gateway, local in
            gateway.merging(local) { _, own in own }
        }
    }

    private func edit(_ scope: SettingScope, _ name: String, _ draft: SettingDraft?) {
        banner = nil
        refused[scope]?[name] = nil
        if refused[scope]?.isEmpty == true { refused[scope] = nil }
        var entries = drafts[scope] ?? [:]
        entries[name] = draft
        drafts[scope] = entries.isEmpty ? nil : entries
    }

    private func load() async {
        guard let admin = store.admin else {
            loadError = GatewayClient.Error.invalidResponse
            return
        }
        do {
            settings = try await admin.sourceSettings(sourceId: sourceId)
            loadError = nil
        } catch {
            loadError = error
        }
    }

    private func save(resync: Bool) async {
        guard let settings, let admin = store.admin else { return }
        saving = true
        banner = nil
        refused = [:]
        let sourceId = sourceId
        let report = await SourceSettingsEditing.save(changes(settings), from: settings, resync: resync) { change in
            try await admin.changeSourceSettings(sourceId: sourceId, change: change)
        }
        for scope in report.savedScopes {
            drafts[scope] = nil
        }
        self.settings = report.settings
        switch report.outcome {
        case .saved(let message, let notice):
            banner = .info(message, notice: notice)
        case .changedElsewhere:
            await load()
            banner = .error(SourceSettingsCopy.changedElsewhere)
        case .invalid(let scope, let problems):
            refused = [scope: problems]
            let shown = SourceSettingsEditing.groups(report.settings, showAdvanced: true).groups
            if let field = shown.first(where: { $0.scope == scope })?.fields.first(where: { problems[$0.name] != nil }) {
                scrollTarget = FieldKey(scope: scope, name: field.name)
            }
        case .failed(let message):
            banner = .error(message)
        }
        saving = false
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Source settings — populated") {
    NavigationStack {
        SourceSettingsScreen(sourceId: PreviewMocks.sourceSettings.sourceId, settings: PreviewMocks.sourceSettings)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — edited, resync offered") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            settings: PreviewMocks.sourceSettings,
            drafts: PreviewMocks.sourceSettingsDrafts
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — advanced shown, saved") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            settings: PreviewMocks.sourceSettings,
            showAdvanced: true,
            banner: .info(SourceSettingsCopy.savedMessage(resyncStarted: false, suggestedLabels: ["Skip folders"]))
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — no host connected") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettingsUnavailable.sourceId,
            settings: PreviewMocks.sourceSettingsUnavailable
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — invalid values") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            settings: PreviewMocks.sourceSettings,
            drafts: PreviewMocks.sourceSettingsInvalidDrafts,
            refused: PreviewMocks.sourceSettingsRefused
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — saved, resync pending") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            settings: PreviewMocks.sourceSettings,
            banner: .info(SourceSettingsCopy.saved, notice: SourceSettingsCopy.resyncPending)
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — edited, cannot resync") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            canResync: false,
            settings: PreviewMocks.sourceSettings,
            drafts: PreviewMocks.sourceSettingsDrafts
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Source settings — refused") {
    NavigationStack {
        SourceSettingsScreen(
            sourceId: PreviewMocks.sourceSettings.sourceId,
            settings: PreviewMocks.sourceSettings,
            banner: .error(SourceSettingsCopy.changedElsewhere)
        )
    }
    .environment(AppStore.preview())
}
#endif
#endif
