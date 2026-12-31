// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Whether this gateway lets the app change its policies.
enum PrivacyPolicyEditability {
    case allowed
    /// The gateway takes policy changes only from its own portal until it is updated.
    case needsUpdate
    /// The gateway has not said yet.
    case unknown
}

@available(iOS 17.0, *)
extension AppStore {
    var privacyPolicyEditability: PrivacyPolicyEditability {
        guard let status = statusSnapshot else { return .unknown }
        return status.capabilities.supportsOwnerActions ? .allowed : .needsUpdate
    }
}

/// Says why a policy can be read here and not changed.
@available(iOS 17.0, *)
struct PrivacyPolicyUpdateNote: View {
    var body: some View {
        Section {
            GatewaySettingsNote(
                text: String(localized: "Update Omnesis on your gateway to change policies from this app."), symbol: "info.circle"
            )
        }
        .groupedRows()
    }
}

/// One policy as a pushed screen: its text under its name, and everything the owner can do with it.
/// Every route that opens a policy — the Settings list, an exchange's review, an access grant —
/// pushes this.
@available(iOS 17.0, *)
struct PrivacyPolicyScreen: View {
    private enum NamePrompt: Identifiable {
        case rename, duplicate
        var id: Self {
            self
        }
    }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: PrivacyPolicyModel
    @State private var editorShown = false
    @State private var historyShown = false
    @State private var prompt: NamePrompt?
    @State private var newName = ""
    @State private var confirmingDelete = false
    @State private var deletionBlocker: String?

    private let previewEditing: PrivacyPolicyEditability?

    init(familyId: String, name: String?) {
        _model = State(initialValue: PrivacyPolicyModel(familyId: familyId, name: name))
        previewEditing = nil
    }

    #if DEBUG
    init(previewPolicy: PrivacyPolicyDocument?, name: String?) {
        self.init(previewModel: .preview(name: name, document: previewPolicy))
    }

    init(previewModel: PrivacyPolicyModel, previewEditing: PrivacyPolicyEditability = .allowed) {
        _model = State(initialValue: previewModel)
        self.previewEditing = previewEditing
    }
    #endif

    var body: some View {
        PrivacyPolicyPane(
            model: model,
            editing: editing,
            onContinueDraft: { editorShown = true },
            onRetry: load
        )
        .navigationTitle(String(localized: "Policy"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .task(id: model.familyId) {
            guard previewEditing == nil else { return }
            await load()
        }
        .rereadsWhileShown(enabled: previewEditing == nil && model.document != nil && !editorShown) {
            await model.load(store.privacy, quiet: true)
        }
        .sheet(isPresented: $editorShown) {
            PrivacyPolicyEditorSheet(model: model).omnesisColorScheme()
        }
        .navigationDestination(isPresented: $historyShown) {
            PrivacyPolicyHistoryView(model: model, canRestore: editing == .allowed)
        }
        .alert(promptTitle, isPresented: promptShown, presenting: prompt) { prompt in
            TextField(String(localized: "Name"), text: $newName)
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(prompt == .rename ? String(localized: "Rename") : String(localized: "Duplicate")) {
                Task { await submit(prompt) }
            }
            .disabled(!PrivacyPolicyLimits.acceptsName(newName))
        } message: { prompt in
            Text(prompt == .rename
                ? String(localized: "Renaming keeps this policy's rules, history and access assignments.")
                : String(localized: "The copy starts from this policy's saved text and then changes on its own."))
        }
        .alert(
            String(localized: "Delete \(privacyPolicyDisplayName(model.name))?"),
            isPresented: $confirmingDelete
        ) {
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(String(localized: "Delete policy"), role: .destructive) { Task { await delete() } }
        } message: {
            Text(String(localized: "This removes the policy from the library. Version history and existing audit records are retained."))
        }
        .alert(String(localized: "This policy cannot be deleted"), isPresented: blockerShown) {
            Button(String(localized: "OK"), role: .cancel) {}
        } message: {
            Text(deletionBlocker ?? "")
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if model.document != nil {
            if editing == .allowed {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(String(localized: "Edit")) { editorShown = true }
                        .disabled(model.busy)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { historyShown = true } label: {
                        Label(String(localized: "Version history"), systemImage: "clock.arrow.circlepath")
                    }
                    if editing == .allowed { changes }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .disabled(model.busy)
                .accessibilityLabel(String(localized: "More actions"))
            }
        }
    }

    @ViewBuilder
    private var changes: some View {
        Button {
            newName = model.name ?? ""
            prompt = .rename
        } label: {
            Label(String(localized: "Rename"), systemImage: "pencil")
        }
        Button {
            newName = String(localized: "\(privacyPolicyDisplayName(model.name)) copy")
            prompt = .duplicate
        } label: {
            Label(String(localized: "Duplicate"), systemImage: "plus.square.on.square")
        }
        Button(role: .destructive) { Task { await askToDelete() } } label: {
            Label(String(localized: "Delete"), systemImage: "trash")
        }
    }

    private var editing: PrivacyPolicyEditability {
        previewEditing ?? store.privacyPolicyEditability
    }

    private var promptTitle: String {
        prompt == .duplicate ? String(localized: "Duplicate policy") : String(localized: "Rename policy")
    }

    private var promptShown: Binding<Bool> {
        Binding(get: { prompt != nil }, set: { if !$0 { prompt = nil } })
    }

    private var blockerShown: Binding<Bool> {
        Binding(get: { deletionBlocker != nil }, set: { if !$0 { deletionBlocker = nil } })
    }

    private func load() async {
        await model.load(store.privacy)
    }

    private func submit(_ prompt: NamePrompt) async {
        switch prompt {
        case .rename:
            await model.rename(newName, client: store.privacy)
        case .duplicate:
            guard let copy = await model.duplicate(named: newName, client: store.privacy) else { return }
            guard let familyId = copy.familyId else {
                model.notice = .init(text: String(localized: "The copy is in the policy list."), failed: false)
                return
            }
            model = PrivacyPolicyModel(familyId: familyId, name: copy.familyName ?? newName)
            model.notice = .init(text: String(localized: "This is the copy. The original policy is unchanged."), failed: false)
        }
    }

    /// Checks who uses the policy now, so the owner hears why before confirming anything.
    private func askToDelete() async {
        await model.loadAccess(store.privacy, access: store.access)
        deletionBlocker = privacyPolicyDeletionBlocker(
            familyId: model.familyId,
            summary: model.summary,
            overview: model.overview
        )
        confirmingDelete = deletionBlocker == nil
    }

    private func delete() async {
        if await model.delete(store.privacy) { dismiss() }
    }
}

#if DEBUG
#Preview("Policy — one named family") {
    NavigationStack {
        PrivacyPolicyScreen(previewPolicy: PreviewMocks.privacyPolicyFamily, name: "Work safe")
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy — nameless family") {
    NavigationStack {
        PrivacyPolicyScreen(previewPolicy: PreviewMocks.privacyPolicyFamily, name: nil)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy — a draft waiting") {
    NavigationStack {
        PrivacyPolicyScreen(previewModel: PreviewMocks.privacyPolicyModelWithDraft())
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy — a gateway without editing") {
    NavigationStack {
        PrivacyPolicyScreen(
            previewModel: .preview(document: PreviewMocks.privacyPolicyFamily),
            previewEditing: .needsUpdate
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy — loading") {
    NavigationStack { PrivacyPolicyScreen(previewModel: .preview(document: nil)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Policy — error") {
    NavigationStack {
        PrivacyPolicyScreen(previewModel: .preview(document: nil, loadError: URLError(.cannotConnectToHost)))
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policy — refresh failed, text kept") {
    NavigationStack {
        PrivacyPolicyScreen(previewModel: .preview(
            document: PreviewMocks.privacyPolicyFamily,
            loadError: URLError(.cannotConnectToHost)
        ))
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
