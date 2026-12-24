// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Deletes an access level from its own page. A level still in use is kept, and the owner is told what uses it.
@available(iOS 17.0, *)
struct AccessLevelDeletionButton: View {
    @Environment(AppStore.self) private var store
    let level: AccessLevelSummary
    let overview: AccessOverview
    /// How many agents and defaults of agent hosts get this level.
    let hostUses: Int
    let deleted: () -> Void
    @State private var prompt: AccessLevelDeletionPrompt?
    @State private var deleting = false

    var body: some View {
        Button(role: .destructive) {
            prompt = AccessLevelDeletionPrompt(level: level, overview: overview, hostUses: hostUses)
        } label: {
            HStack {
                Text(String(localized: "Delete access level…"))
                Spacer(minLength: 0)
                if deleting { ProgressView() }
            }
            .accessText(.rowTitle, color: Theme.danger)
            .fontWeight(.regular)
            .padding(.horizontal, AccessUI.cardPadding)
            .frame(maxWidth: .infinity, minHeight: AccessUI.rowMinHeight, alignment: .leading)
            .background(AccessUI.surface, in: .rect(cornerRadius: AccessUI.cardRadius))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(deleting)
        .padding(.top, AccessUI.sectionGap)
        .accessibilityIdentifier("access-level-delete")
        .alert(
            prompt?.title ?? "",
            isPresented: Binding(get: { prompt != nil }, set: { if !$0 { prompt = nil } }),
            presenting: prompt
        ) { prompt in
            if prompt.refusal == nil {
                Button(String(localized: "Delete"), role: .destructive) { Task { await delete() } }
                Button(String(localized: "Cancel"), role: .cancel) {}
            } else {
                Button(String(localized: "OK"), role: .cancel) {}
            }
        } message: { prompt in
            Text(prompt.refusal ?? String(localized: "This cannot be undone."))
        }
    }

    private func delete() async {
        guard let client = store.access, !deleting else { return }
        deleting = true
        defer { deleting = false }
        do {
            try await client.deleteLevel(id: level.id)
            deleted()
        } catch {
            guard client.isCurrent(store.access) else { return }
            // A level already gone has nothing left to delete.
            guard let refusal = accessLevelDeletionFailureMessage(error) else { return deleted() }
            prompt = AccessLevelDeletionPrompt(level: level, refusal: refusal, inUse: accessLevelMutationCode(error) == "level-in-use")
        }
    }
}
#endif
