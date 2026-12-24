// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The owner's OMNESIS.md: what every agent run on the gateway reads first.
@available(iOS 17.0, *)
struct StandingInstructionsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var preview: StandingInstructionsEditor?
    @State private var confirmingDelete = false
    @State private var confirmingDiscard = false
    @FocusState private var focused: Bool

    init(preview: StandingInstructionsEditor? = nil) {
        _preview = State(initialValue: preview)
    }

    private var editor: StandingInstructionsEditor {
        preview ?? .shared(gateway: store.pairing?.url.absoluteString ?? "")
    }

    var body: some View {
        content(editor)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bgPrimary)
            .navigationTitle("Standing instructions")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: scenePhase) {
                if scenePhase == .active { await editor.load(store.admin) }
            }
            .toolbar {
                if editor.editable {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(editor.working ? "Saving…" : "Save") {
                            focused = false
                            Task { await editor.save(store.admin) }
                        }
                        .disabled(!editor.canSave)
                    }
                }
            }
            .confirmationDialog("Delete OMNESIS.md?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete file", role: .destructive) { Task { await editor.delete(store.admin) } }
                Button("Keep it", role: .cancel) {}
            } message: {
                Text(String(localized: """
                The file is removed from disk and the agent goes back to its defaults on the next run. There is \
                no version history to restore it from.
                """))
            }
            .confirmationDialog("Discard changes?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive) { editor.discard() }
            }
    }

    @ViewBuilder
    private func content(_ editor: StandingInstructionsEditor) -> some View {
        if let latest = editor.latest {
            Form {
                if let error = editor.loadError {
                    GatewaySettingsStaleNotice(error: error) { Task { await editor.load(store.admin) } }
                }
                if let failure = editor.failure { GatewaySettingsFailureRow(error: failure) }
                Section {
                    GatewaySettingsNote(text: String(localized:
                        """
                        Your standing instructions to the agent — who you are, how you want to be answered, \
                        conventions you expect it to keep. Every agent run reads them, from the agent you chat \
                        with to the background agent; the privacy reviewer does not, so nothing here widens what \
                        leaves your gateway.
                        """))
                    if editor.conflicted {
                        GatewaySettingsNote(
                            text: String(localized:
                                """
                                OMNESIS.md changed elsewhere since you started. Your text is still here: discard \
                                it to see the current file, or save again to overwrite.
                                """),
                            symbol: "exclamationmark.triangle.fill",
                            tint: Theme.warning
                        )
                    }
                    if editor.saved, !editor.dirty {
                        GatewaySettingsNote(
                            text: String(localized: "Saved. The next agent run reads it."),
                            symbol: "checkmark.circle.fill",
                            tint: Theme.success
                        )
                    }
                }
                .listRowBackground(Theme.bgSecondary)
                if editor.editable { editing(editor, latest) } else { closed(editor, latest) }
            }
            .scrollContentBackground(.hidden)
        } else if let error = editor.loadError {
            if case .notFound? = error as? GatewayClient.Error {
                ContentUnavailableView(
                    "Standing instructions",
                    systemImage: "text.document",
                    description: Text(String(localized: """
                    This gateway doesn't have this setting. Update Omnesis on the computer running it.
                    """))
                )
            } else {
                GatewayErrorView(context: "load the standing instructions", error: error) {
                    Task { await editor.load(store.admin) }
                }
            }
        } else {
            LoadingSkeleton(style: .cards, label: String(localized: "Loading OMNESIS.md…")).page
        }
    }

    private func editing(_ editor: StandingInstructionsEditor, _ latest: StandingInstructions) -> some View {
        Section {
            TextEditor(text: Binding(get: { editor.text }, set: { editor.text = $0 }))
                .font(Theme.monospace(size: 14))
                .frame(minHeight: 320)
                .focused($focused)
                .autocorrectionDisabled()
                .accessibilityLabel("OMNESIS.md instructions")
            if editor.dirty {
                Button("Discard changes", role: .destructive) { confirmingDiscard = true }.disabled(editor.working)
            }
            if latest.exists {
                Button("Delete file", role: .destructive) { confirmingDelete = true }.disabled(editor.working)
            }
        } header: {
            Text(String(localized: "Instructions (Markdown)"))
        } footer: {
            if let limit = latest.maxBytes {
                Text(String(localized: "\(editor.bytes.formatted()) / \(limit.formatted()) bytes"))
                    .foregroundStyle(editor.overLimit ? Theme.danger : Theme.textSecondary)
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func closed(_ editor: StandingInstructionsEditor, _ latest: StandingInstructions) -> some View {
        Section {
            if latest.problem == "too-large" {
                GatewaySettingsNote(
                    text: String(localized:
                        """
                        This file is too large, so the agent ignores it entirely and it is not loaded here. Trim \
                        it in your own editor, or delete it.
                        """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            } else if latest.problem != nil {
                GatewaySettingsNote(
                    text: String(localized:
                        "This file cannot be read — check its permissions. The agent gets nothing from it until it can be read."),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            } else {
                GatewaySettingsNote(text: String(localized:
                    """
                    There is no OMNESIS.md yet, and the agent runs on its defaults. Write one when you have \
                    something durable to tell it.
                    """))
                Button("Write OMNESIS.md") {
                    editor.beginWriting()
                    focused = true
                }
            }
            if latest.exists {
                Button("Delete file", role: .destructive) { confirmingDelete = true }.disabled(editor.working)
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }
}
#endif
