// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import os

@MainActor
final class DesktopApplicationDelegate: NSObject, NSApplicationDelegate {
    private(set) var store: DesktopStore?
    private(set) var statusMenu: DesktopStatusMenu?
    private var actions: DesktopStatusMenu.Actions?
    /// Where the menu keeps the sources it paused; the person's own defaults when unset.
    var collectionPause: DesktopCollectionPause?
    private var launched = false
    private var waitingForCleanup = false
    var cleanUpInstaller: @MainActor (DesktopStore) async throws -> Void = { try await $0.cleanUpUpdateInstaller() }
    var prepareForTermination: @MainActor (DesktopStore) async throws -> Void = { try await $0.shutdownRuntime() }

    /// Answers AppKit's deferred termination request.
    var replyToTermination: @MainActor (NSApplication, Bool) -> Void = { application, terminate in
        application.reply(toApplicationShouldTerminate: terminate)
    }

    /// Takes the app's Store and scene actions once; later calls change nothing. `router`, when
    /// given, opens the main window through the same action, so a question asked from Spotlight or
    /// Siri shows the window even when only the menu bar item was showing.
    func configure(store: DesktopStore, actions: DesktopStatusMenu.Actions, router: DesktopActionRouter? = nil) {
        if let current = self.store {
            // The App owns one Store and one immutable set of scene actions for its lifetime.
            assert(current === store, "The application Store must remain app-lifetime scoped")
            return
        }
        self.store = store
        self.actions = actions
        router?.presentMain = actions.openMain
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
        let controller = DesktopStatusMenu(store: store, actions: actions, pause: collectionPause)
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
            // The durable mount intent lets the installer retry a busy or uncertain detach.
            // It must never prevent a normal Quit. Runtime shutdown still has to succeed.
            do { try await cleanUpInstaller(store) }
            catch {
                Logger(subsystem: "dev.omnesis.desktop", category: "update")
                    .notice("Installer cleanup deferred until the next update attempt")
            }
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
