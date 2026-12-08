// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

@MainActor
final class DesktopApplicationDelegate: NSObject, NSApplicationDelegate {
    private(set) var store: DesktopStore?
    private(set) var statusMenu: DesktopStatusMenu?
    private var actions: DesktopStatusMenu.Actions?
    private var launched = false
    private var waitingForCleanup = false
    /// Quitting waits for these steps: the update installer's cleanup, then the runtime's shutdown.
    var prepareForTermination: @MainActor (DesktopStore) async throws -> Void = { store in
        try await store.cleanUpUpdateInstaller()
        try await store.shutdownRuntime()
    }

    /// Answers AppKit's deferred termination request.
    var replyToTermination: @MainActor (NSApplication, Bool) -> Void = { application, terminate in
        application.reply(toApplicationShouldTerminate: terminate)
    }

    func configure(store: DesktopStore, actions: DesktopStatusMenu.Actions) {
        if let current = self.store {
            // The App owns one Store and one immutable set of scene actions for its lifetime.
            assert(current === store, "The application Store must remain app-lifetime scoped")
            return
        }
        self.store = store
        self.actions = actions
        // A clicked approval notification opens the window at the item it names.
        DesktopApprovalNotifications.shared.open = { [weak store] target in
            store?.approvals.open(target)
            actions.openMain()
        }
        installMenuIfReady()
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Before launch finishes, so the click that launched the app reaches it.
        DesktopApprovalNotifications.shared.install()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        launched = true
        installMenuIfReady()
    }

    private func installMenuIfReady() {
        guard launched, statusMenu == nil, let store, let actions else { return }
        let controller = DesktopStatusMenu(store: store, actions: actions)
        statusMenu = controller
        controller.install()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        statusMenu?.invalidate()
        statusMenu = nil
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let store else { return .terminateNow }
        guard !waitingForCleanup else { return .terminateLater }
        waitingForCleanup = true
        Task {
            do {
                try await prepareForTermination(store)
                replyToTermination(sender, true)
            } catch {
                store.failure = error.localizedDescription
                waitingForCleanup = false
                replyToTermination(sender, false)
            }
        }
        return .terminateLater
    }
}
