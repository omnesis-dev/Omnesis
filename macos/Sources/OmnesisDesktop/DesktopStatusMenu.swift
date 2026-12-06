// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

/// Owns the status item independently of the lifetime of any library window.
@MainActor
final class DesktopStatusMenu: NSObject, NSMenuDelegate {
    struct Actions {
        let openMain: @MainActor () -> Void
        let openSettings: @MainActor () -> Void
        let quit: @MainActor () -> Void
    }

    private enum Command: Int { case status, ask, search, open, settings, quit }
    let menu = NSMenu(title: "Omnesis")
    private(set) var statusItem: NSStatusItem?
    private let store: DesktopStore
    private let actions: Actions
    private var commands: [Command: NSMenuItem] = [:]
    private var invalidated = false

    init(store: DesktopStore, actions: Actions) {
        self.store = store
        self.actions = actions
        super.init()
        menu.autoenablesItems = false
        menu.delegate = self
        add("", .status)
        menu.addItem(.separator())
        add("Ask Omnesis", .ask)
        add("Search", .search)
        menu.addItem(.separator())
        add("Open Omnesis", .open)
        add("Settings…", .settings)
        menu.addItem(.separator())
        add("Quit Omnesis", .quit)
    }

    func install() {
        guard !invalidated, statusItem == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem = item
        if let button = item.button {
            button.title = "Omnesis"
            button.image = DesktopMenuBarImage.make()
            button.imagePosition = button.image == nil ? .noImage : .imageOnly
            button.toolTip = "Omnesis"
            button.setAccessibilityLabel("Omnesis")
            button.setAccessibilityIdentifier("Omnesis")
        }
        item.menu = menu
        refresh()
    }

    func invalidate() {
        guard !invalidated else { return }
        invalidated = true
        menu.cancelTracking()
        menu.delegate = nil
        for item in menu.items {
            item.isEnabled = false
            item.action = nil
            item.target = nil
        }
        if let item = statusItem {
            item.menu = nil
            NSStatusBar.system.removeStatusItem(item)
            statusItem = nil
        }
    }

    func menuWillOpen(_ menu: NSMenu) {
        if menu === self.menu { refresh() }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        if menu === self.menu { refresh() }
    }

    /// The first item is the library's state with a coloured dot. When something needs the person it
    /// names that thing and opens Setup; otherwise it is information only.
    private func refresh() {
        guard !invalidated, statusItem != nil else { return }
        let state = DesktopLibraryStatus.of(store)
        if let status = commands[.status] {
            status.title = state.needsPerson ? DesktopSetupRepair.attentionTitle(in: store) : state.label
            status.setAccessibilityLabel(status.title)
            status.image = Self.dot(state.kind)
            status.isEnabled = state.needsPerson
        }
        for command in [Command.ask, .search] {
            commands[command]?.isEnabled = store.state.canOpenLibrary
        }
        for command in [Command.open, .settings, .quit] {
            commands[command]?.isEnabled = true
        }
    }

    private static func dot(_ kind: DesktopStatusKind) -> NSImage {
        let color: NSColor = switch kind {
        case .ready: .systemGreen
        case .working: .systemBlue
        case .attention: .systemOrange
        case .failed: .systemRed
        case .paused, .off: .systemGray
        }
        let image = NSImage(size: NSSize(width: 10, height: 10), flipped: false) { rect in
            color.setFill()
            NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1)).fill()
            return true
        }
        image.isTemplate = false
        return image
    }

    private func add(_ title: String, _ command: Command) {
        let item = NSMenuItem(title: title, action: #selector(invoke(_:)), keyEquivalent: "")
        item.setAccessibilityLabel(title)
        item.target = self
        item.tag = command.rawValue
        commands[command] = item
        menu.addItem(item)
    }

    @objc private func invoke(_ sender: NSMenuItem) {
        guard !invalidated, statusItem != nil, let command = Command(rawValue: sender.tag), commands[command] === sender else { return }
        switch command {
        case .status: show(.setup)
        case .ask: show(.ask)
        case .search: show(.search)
        case .open: actions.openMain()
        case .settings: actions.openSettings()
        case .quit: actions.quit()
        }
    }

    private func show(_ destination: DesktopStore.Destination) {
        guard store.state.canOpenLibrary else { return }
        if destination == .setup, store.requiredSetupReady { return }
        store.destination = destination
        actions.openMain()
    }
}
