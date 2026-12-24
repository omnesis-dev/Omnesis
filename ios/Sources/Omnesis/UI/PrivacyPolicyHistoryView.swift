// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every saved version of one policy, newest first. A version opens on its text and on what
/// changed since, and can be restored as a new version.
@available(iOS 17.0, *)
struct PrivacyPolicyHistoryView: View {
    let model: PrivacyPolicyModel
    let canRestore: Bool

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var opened: PrivacyPolicyVersion.ID?
    private let isPreview: Bool

    init(model: PrivacyPolicyModel, canRestore: Bool) {
        self.model = model
        self.canRestore = canRestore
        isPreview = false
    }

    #if DEBUG
    init(previewModel: PrivacyPolicyModel) {
        model = previewModel
        canRestore = true
        isPreview = true
    }
    #endif

    var body: some View {
        Form {
            if let error = model.versionsError, model.versions != nil {
                PrivacyRefreshFailureSection(error: error)
            }
            content
        }
        .groupedPage()
        .navigationTitle(String(localized: "Version history"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            guard !isPreview else { return }
            await load()
        }
        .navigationDestination(item: $opened) { version in
            PrivacyPolicyVersionView(model: model, version: version, canRestore: canRestore) {
                // Back to the policy, which now shows the restored text.
                opened = nil
                dismiss()
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let versions = model.versions {
            Section {
                if versions.isEmpty {
                    GroupedRow(
                        title: String(localized: "No versions yet."),
                        caption: String(localized: "Every saved change to this policy appears here.")
                    )
                }
                ForEach(versions) { version in
                    GroupedOpenRow { opened = version.id } label: {
                        PrivacyPolicyVersionRow(
                            version: version,
                            isCurrent: version.revision == model.document?.revision && version.id == versions.first?.id
                        )
                    }
                }
                if model.olderVersionsBefore != nil {
                    Button(String(localized: "Load older versions")) {
                        Task { await model.loadVersions(store.privacy, older: true) }
                    }
                    .disabled(model.loadingVersions)
                }
            }
            .groupedRows()
        } else if let error = model.versionsError {
            GatewayErrorView(context: "load the version history", error: error, onRetry: { Task { await load() } })
                .listRowBackground(Color.clear)
        } else {
            LoadingSkeleton(style: .list, label: String(localized: "Loading history…")).listRowBackground(Color.clear)
        }
    }

    private func load() async {
        await model.loadVersions(store.privacy)
    }
}

@available(iOS 17.0, *)
private struct PrivacyPolicyVersionRow: View {
    let version: PrivacyPolicyVersion
    let isCurrent: Bool

    var body: some View {
        GroupedRow(
            title: String(localized: "Version \(version.familyVersion)"),
            caption: detail,
            value: isCurrent ? String(localized: "Current") : nil
        )
    }

    private var detail: String {
        let action = privacyPolicyVersionActionLabel(version.action)
        guard let createdAt = version.createdAt else { return action }
        let saved = Date(timeIntervalSince1970: Double(createdAt) / 1000).formatted(date: .abbreviated, time: .shortened)
        return "\(action) · \(saved)"
    }
}

/// One saved version: its text, or what the current policy changed since.
@available(iOS 17.0, *)
struct PrivacyPolicyVersionView: View {
    private enum Showing: Hashable { case text, changes }

    let model: PrivacyPolicyModel
    let version: Int
    let canRestore: Bool
    let onRestored: () -> Void

    @Environment(AppStore.self) private var store
    @State private var text: String?
    @State private var loadError: Error?
    @State private var showing: Showing
    @State private var confirmingRestore = false
    private let isPreview: Bool

    init(model: PrivacyPolicyModel, version: Int, canRestore: Bool, onRestored: @escaping () -> Void) {
        self.model = model
        self.version = version
        self.canRestore = canRestore
        self.onRestored = onRestored
        _showing = State(initialValue: .text)
        isPreview = false
    }

    #if DEBUG
    init(previewModel: PrivacyPolicyModel, version: Int, previewText: String, changes: Bool = false) {
        model = previewModel
        self.version = version
        canRestore = true
        onRestored = {}
        _text = State(initialValue: previewText)
        _showing = State(initialValue: changes ? .changes : .text)
        isPreview = true
    }
    #endif

    private var isCurrent: Bool {
        text != nil && text == model.document?.policy
    }

    var body: some View {
        Form {
            if let notice = model.notice, notice.failed { Section { AccessProblemRow(text: notice.text) }.groupedRows() }
            if let text {
                Section {
                    Picker(String(localized: "Show"), selection: $showing) {
                        Text(String(localized: "Text")).tag(Showing.text)
                        Text(String(localized: "Changes since")).tag(Showing.changes)
                    }
                    .pickerStyle(.segmented)
                    .pageHeaderRow()
                }
                Section {
                    if showing == .text {
                        PrivacyPolicyText(text: text)
                    } else {
                        PrivacyPolicyDiffView(before: text, after: model.document?.policy ?? "")
                    }
                }
                .groupedRows()
            } else if let loadError {
                GatewayErrorView(context: "load this version", error: loadError, onRetry: { Task { await load() } })
                    .listRowBackground(Color.clear)
            } else {
                LoadingSkeleton(style: .detail, label: String(localized: "Loading policy…")).listRowBackground(Color.clear)
            }
        }
        .groupedPage()
        .navigationTitle(String(localized: "Version \(version)"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canRestore, text != nil, !isCurrent {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(String(localized: "Restore")) { confirmingRestore = true }
                        .disabled(model.busy)
                }
            }
        }
        .alert(String(localized: "Restore version \(version)?"), isPresented: $confirmingRestore) {
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(String(localized: "Restore as new version"), role: model.isDirty ? .destructive : nil) {
                Task { await restore() }
            }
        } message: {
            Text(restoreMessage)
        }
        .task {
            guard !isPreview else { return }
            await load()
        }
    }

    private var restoreMessage: String {
        model.isDirty
            ? String(
                localized: """
                This does not erase newer history, but it will discard your unsaved draft and copy the selected policy \
                into a new current version.
                """
            )
            : String(localized: "This does not erase newer history. It copies the selected policy into a new current version.")
    }

    private func load() async {
        guard let client = store.privacy else {
            loadError = URLError(.cannotConnectToHost)
            return
        }
        do {
            text = try await client.policyVersionText(id: model.familyId, version: version)
            loadError = nil
        } catch {
            loadError = privacyRefreshFailure(previous: loadError, caught: error)
        }
    }

    private func restore() async {
        if await model.restore(version, client: store.privacy) == .saved { onRestored() }
    }
}

#if DEBUG
#Preview("Policy history") {
    NavigationStack { PrivacyPolicyHistoryView(previewModel: PreviewMocks.privacyPolicyModelWithHistory()) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Policy version — text") {
    NavigationStack {
        PrivacyPolicyVersionView(
            previewModel: PreviewMocks.privacyPolicyModelWithHistory(),
            version: 1,
            previewText: PreviewMocks.privacyPolicyEarlierText
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy version — changes since") {
    NavigationStack {
        PrivacyPolicyVersionView(
            previewModel: PreviewMocks.privacyPolicyModelWithHistory(),
            version: 1,
            previewText: PreviewMocks.privacyPolicyEarlierText,
            changes: true
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
