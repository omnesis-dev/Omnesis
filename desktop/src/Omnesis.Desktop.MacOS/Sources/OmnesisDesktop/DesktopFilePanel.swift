// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import UniformTypeIdentifiers

/// What the system's panel asks for when a person chooses a file: where to save one, or which ones to open.
struct DesktopFilePanel {
    enum Purpose: Equatable {
        case save(name: String)
        case open(files: Bool = true, folders: Bool = false, multiple: Bool = false)
    }

    let purpose: Purpose
    /// The file types that can be chosen; empty for any.
    var types: [UTType] = []
    var message: String?

    /// Shows a panel and waits for the choice; empty when it is cancelled. Hosted tests answer here instead, because
    /// creating a system panel already needs the panel service, which does not answer on every test machine.
    @MainActor static var choose: @MainActor (DesktopFilePanel) -> [URL] = { $0.run() }

    @MainActor static func save(name: String, type: UTType) -> URL? {
        choose(DesktopFilePanel(purpose: .save(name: name), types: [type])).first
    }

    @MainActor static func open(type: UTType, message: String? = nil) -> URL? {
        choose(DesktopFilePanel(purpose: .open(), types: [type], message: message)).first
    }

    @MainActor private func run() -> [URL] {
        switch purpose {
        case .save(let name):
            let panel = NSSavePanel()
            panel.nameFieldStringValue = name
            configure(panel)
            return panel.runModal() == .OK ? [panel.url].compactMap(\.self) : []
        case .open(let files, let folders, let multiple):
            let panel = NSOpenPanel()
            panel.canChooseFiles = files
            panel.canChooseDirectories = folders
            panel.allowsMultipleSelection = multiple
            configure(panel)
            return panel.runModal() == .OK ? panel.urls : []
        }
    }

    @MainActor private func configure(_ panel: NSSavePanel) {
        if !types.isEmpty { panel.allowedContentTypes = types }
        if let message { panel.message = message }
    }
}
