// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

/// What the menus and their shortcuts do from any page.
struct DesktopCommands: Commands {
    let store: DesktopStore
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") {
                store.openSettings()
                show()
            }.keyboardShortcut(",")
        }
        CommandGroup(replacing: .newItem) {
            Button("New Conversation") {
                DesktopActionRouter.shared.enqueue(question: nil)
                show()
            }.keyboardShortcut("n")
            // Sources uses Shift-Command-N to add one.
            Button("Tell Omnesis") { go(to: .notes) }
                .keyboardShortcut("n", modifiers: [.command, .option])
                .disabled(!store.state.canOpenLibrary)
        }
        CommandGroup(after: .textEditing) {
            Button("Search Your Library") { go(to: .search) }
                .keyboardShortcut("f")
                .disabled(!store.state.canOpenLibrary)
        }
        CommandGroup(after: .toolbar) {
            Button("Refresh") { store.refreshLibrary() }
                .keyboardShortcut("r")
                .disabled(!store.state.canOpenLibrary)
        }
    }

    private func go(to place: DesktopStore.Destination) {
        store.destination = place
        show()
    }

    private func show() {
        openWindow(id: "main")
        NSApp.activate()
    }
}
