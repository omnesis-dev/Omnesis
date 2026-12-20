// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import os

/// Owns the status item independently of the lifetime of any library window. A short menu in the
/// manner of Tailscale's: the Omnesis mark (with a dot when something needs the person), one status
/// line, then Tell Omnesis, Ask, Sync Now, pausing this Mac's collecting, Open, Settings and Quit.
@MainActor
final class DesktopStatusMenu: NSObject, NSMenuDelegate {
    struct Actions {
        let openMain: @MainActor () -> Void
        let openSettings: @MainActor () -> Void
        let quit: @MainActor () -> Void
    }

    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "menu")
    /// A name of its own, so a visibility AppKit remembered under the default "Item-0" never hides it.
    static let autosaveName = "dev.omnesis.desktop.status"

    private enum Command: Int { case status, tell, ask, sync, pause, open, settings, note, quit }
    let menu = NSMenu(title: "Omnesis")
    private(set) var statusItem: NSStatusItem?
    private let store: DesktopStore
    private let actions: Actions
    let pause: DesktopCollectionPause
    private var commands: [Command: NSMenuItem] = [:]
    private var invalidated = false
    /// The library's item count from the last time the menu opened; shown until a newer one arrives.
    private var itemCount: Int?
    private var countTask: Task<Void, Never>?
    private var watchTask: Task<Void, Never>?
    private(set) var model: DesktopStatusMenuModel?

    init(store: DesktopStore, actions: Actions, pause: DesktopCollectionPause? = nil) {
        self.store = store
        self.actions = actions
        self.pause = pause ?? DesktopCollectionPause()
        super.init()
        menu.autoenablesItems = false
        menu.delegate = self
        add("", .status)
        menu.addItem(.separator())
        add("Tell Omnesis…", .tell)
        add("Ask Omnesis…", .ask)
        menu.addItem(.separator())
        add("Sync Now", .sync)
        add("Pause Collecting on This Mac", .pause)
        menu.addItem(.separator())
        add("Open Omnesis", .open)
        add("Settings…", .settings)
        menu.addItem(.separator())
        add("", .note)
        add("Quit Omnesis", .quit)
    }

    func install() {
        guard !invalidated, statusItem == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.autosaveName = Self.autosaveName
        item.behavior = []
        item.isVisible = true
        statusItem = item
        if let button = item.button {
            button.title = ""
            button.image = DesktopMenuBarImage.make(dot: false)
            button.imagePosition = .imageOnly
            button.toolTip = "Omnesis"
            button.setAccessibilityLabel("Omnesis")
            button.setAccessibilityIdentifier("Omnesis")
        } else {
            Self.log.error("The menu bar gave Omnesis no button for its item")
        }
        item.menu = menu
        refresh()
        // The mark's dot follows the library while the menu is closed too.
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.refresh()
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            }
        }
        Self.log.notice("Menu bar item installed (visible: \(item.isVisible, privacy: .public))")
    }

    func invalidate() {
        guard !invalidated else { return }
        invalidated = true
        watchTask?.cancel()
        countTask?.cancel()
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
        guard menu === self.menu else { return }
        refresh()
        loadItemCount()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        if menu === self.menu { refresh() }
    }

    /// The facts the menu shows, read from the store.
    func facts() -> DesktopStatusMenuModel.Facts {
        let library = DesktopLibraryStatus.of(store)
        let collector = store.api?.connection.collectorDeviceId
        let health = store.collectionHealth.statuses.values
        let name = { (sourceId: String) -> String? in
            guard let source = self.store.sources.first(where: { $0.id == sourceId }) else { return nil }
            return self.store.sourceIdentity(source.id, sourceType: source.type).name
        }
        return DesktopStatusMenuModel.Facts(
            library: library,
            libraryOpen: store.state.canOpenLibrary,
            setupAttention: library.needsPerson ? DesktopSetupRepair.attentionTitle(in: store) : nil,
            sourcesNeedingYou: Array(Set(health.filter(\.needsAttention).compactMap { name($0.sourceId) })).sorted(),
            syncing: Array(Set(health.filter { $0.state == "syncing" }.compactMap { name($0.sourceId) })).sorted(),
            itemCount: itemCount,
            localSources: DesktopCollectionPause.local(store.sources, collector: collector).count,
            hasEnabledLocalSources: !store.state.usesLibraryOnly && !store.localCollectionSources.isEmpty,
            paused: pause.isPaused(installation: store.state.installationId, sources: store.sources),
            home: store.state.mode != "joined"
        )
    }

    private func refresh() {
        guard !invalidated, statusItem != nil else { return }
        let model = DesktopStatusMenuModel(facts())
        if model != self.model {
            self.model = model
            apply(model)
        }
    }

    private func apply(_ model: DesktopStatusMenuModel) {
        statusItem?.button?.image = DesktopMenuBarImage.make(dot: model.needsYou)
        statusItem?.button?.setAccessibilityValue(model.needsYou ? "Needs you" : nil)
        if let status = commands[.status] {
            status.title = model.status
            status.setAccessibilityLabel(model.status)
            status.image = Self.dot(model.statusKind)
            status.isEnabled = model.statusTarget != nil
        }
        commands[.tell]?.isEnabled = model.libraryOpen
        commands[.ask]?.isEnabled = model.libraryOpen
        commands[.sync]?.isEnabled = model.canSync
        if let item = commands[.pause] {
            item.isHidden = model.pauseTitle == nil
            item.title = model.pauseTitle ?? ""
            item.setAccessibilityLabel(item.title)
            item.isEnabled = !pause.working
        }
        if let note = commands[.note] {
            note.attributedTitle = NSAttributedString(string: model.quitNote, attributes: [
                .font: NSFont.menuFont(ofSize: NSFont.smallSystemFontSize),
                .foregroundColor: NSColor.secondaryLabelColor,
            ])
            note.setAccessibilityLabel(model.quitNote)
            note.isEnabled = false
        }
        for command in [Command.open, .settings, .quit] {
            commands[command]?.isEnabled = true
        }
    }

    private func loadItemCount() {
        guard let context = store.apiContext, store.state.canOpenLibrary, countTask == nil else { return }
        struct Status: Decodable {
            struct Documents: Decodable { let total: Int? }
            let documents: Documents?
        }
        countTask = context.run { [weak self] scope in
            defer { self?.countTask = nil }
            guard let status: Status = try? await scope.request("GET", "status") else { return }
            self?.itemCount = status.documents?.total
            self?.refresh()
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
        let model = DesktopStatusMenuModel(facts())
        switch command {
        case .status:
            switch model.statusTarget {
            case .setup?: show(.setup)
            case .sources?: show(.sources)
            case nil: break
            }
        case .tell: show(.notes)
        case .ask: show(.ask)
        case .sync: syncNow(model)
        case .pause: togglePause(model)
        case .open: actions.openMain()
        case .settings: actions.openSettings()
        case .note: break
        case .quit: actions.quit()
        }
    }

    private func show(_ destination: DesktopStore.Destination) {
        guard store.state.canOpenLibrary else { return }
        store.destination = destination
        if destination == .ask { DesktopActionRouter.shared.enqueue(question: nil) }
        actions.openMain()
    }

    /// Asks every enabled source to collect now, in batches the gateway accepts.
    private func syncNow(_ model: DesktopStatusMenuModel) {
        guard model.canSync, let context = store.apiContext else { return }
        let ids = store.sources.filter(\.enabled).map(\.id)
        guard !ids.isEmpty else { return }
        context.run { scope in
            for start in stride(from: 0, to: ids.count, by: 50) {
                do {
                    try await scope.mutate("POST", "admin/sync-now", body: ["sourceIds": Array(ids[start ..< min(start + 50, ids.count)])])
                } catch {
                    guard !DesktopPlainFailure.isCancellation(error) else { return }
                    Self.log.error("Sync now failed: \(error.localizedDescription, privacy: .private)")
                }
            }
        }
    }

    private func togglePause(_ model: DesktopStatusMenuModel) {
        guard model.pauseTitle != nil, !pause.working, let context = store.apiContext,
              let installation = store.state.installationId else { return }
        let paused = pause.isPaused(installation: installation, sources: store.sources)
        let collector = store.api?.connection.collectorDeviceId
        context.run { [store, pause] scope in
            if paused { await pause.resume(installation: installation, sources: store.sources, context: scope) }
            else { await pause.pause(installation: installation, sources: store.sources, collector: collector, context: scope) }
            await store.refreshPrerequisiteMetadata()
        }
        refresh()
    }
}
