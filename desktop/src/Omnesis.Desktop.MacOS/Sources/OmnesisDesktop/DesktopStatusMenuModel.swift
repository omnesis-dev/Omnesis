// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the menu-bar item says and offers, worked out from plain facts so it can be tested without a
/// menu bar. One status line, then the few things people do from the menu bar.
@MainActor
struct DesktopStatusMenuModel: Equatable {
    /// The facts the menu is built from.
    struct Facts: Equatable {
        var library: DesktopLibraryStatus
        /// Whether the library is open in this app: Ask, Tell Omnesis and syncing need it.
        var libraryOpen: Bool
        /// What Setup needs from the person, when the library needs them.
        var setupAttention: String?
        /// Sources that need the person, by name.
        var sourcesNeedingYou: [String] = []
        /// Sources collecting right now, by name.
        var syncing: [String] = []
        var itemCount: Int?
        var sourceCount: Int?
        var enabledCount: Int?
        var sourceMetadataFailed = false
        var healthFailed = false
        var synced = false
        var pauseInProgress = false
        /// Sources this Mac collects, enabled or paused.
        var localSources = 0
        /// Includes shared sources even when this Mac cannot pause them on its own.
        var hasEnabledLocalSources = false
        /// Whether collecting on this Mac was paused from the menu.
        var paused = false
        /// What Sync Now or Pause could not do the last time it was chosen.
        var problem: String?
        /// Whether this Mac keeps the library, rather than joining one kept elsewhere.
        var home = true
    }

    enum Target: Equatable { case setup, sources }

    let location: String
    let sourceSummary: String?
    let pauseInProgress: Bool
    let paused: Bool
    let status: String
    /// Where choosing the status line goes; nil when it is information only.
    let statusTarget: Target?
    let statusKind: DesktopStatusKind
    /// Whether the menu-bar mark carries a dot: something needs the person.
    let needsYou: Bool
    /// Tell Omnesis, Ask and Sync Now need an open library.
    let libraryOpen: Bool
    let canSync: Bool
    /// The pause item's title, or nil when this Mac collects nothing.
    let pauseTitle: String?

    /// What closing this window and the app means for this Mac.
    let quitNote: String

    init(_ facts: Facts) {
        let open = facts.libraryOpen
        libraryOpen = open
        location = open ? (facts.home ? "Running locally" : "Connected to remote library") : facts.library.label
        pauseInProgress = facts.pauseInProgress
        paused = facts.paused
        if !open {
            sourceSummary = nil
        } else if let count = facts.sourceCount, let enabled = facts.enabledCount {
            let sources = count == 1 ? "1 source" : "\(count.formatted()) sources"
            sourceSummary = count == 0 ? "No sources added" : "\(sources) · \(enabled.formatted()) enabled"
        } else {
            sourceSummary = facts.sourceMetadataFailed ? "Source count unavailable" : "Checking sources…"
        }
        if facts.library.needsPerson {
            status = "Needs you: \(facts.setupAttention ?? facts.library.label)"
            statusTarget = .setup
            statusKind = .attention
        } else if open, let problem = facts.problem {
            status = problem
            statusTarget = .sources
            statusKind = .attention
        } else if open, let first = facts.sourcesNeedingYou.first {
            status = facts.sourcesNeedingYou.count == 1
                ? "Needs you: \(first)"
                : "Needs you: \(facts.sourcesNeedingYou.count) sources"
            statusTarget = .sources
            statusKind = .attention
        } else if open, facts.healthFailed || facts.sourceMetadataFailed {
            status = "Source status unavailable"
            statusTarget = .sources
            statusKind = .attention
        } else if open, facts.paused {
            status = facts.hasEnabledLocalSources ? "Some sources paused on this Mac" : "Collecting paused on this Mac"
            statusTarget = nil
            statusKind = .paused
        } else if open, facts.library.kind == .ready, let first = facts.syncing.first {
            status = facts.syncing.count == 1 ? "Syncing \(first)…" : "Syncing \(facts.syncing.count) sources…"
            statusTarget = nil
            statusKind = .working
        } else if open, facts.library.kind == .ready {
            let summary = facts.synced ? "Last sync complete" : "Library ready"
            status = facts.itemCount.map { "\(summary) · \(Self.items($0))" } ?? summary
            statusTarget = nil
            statusKind = .ready
        } else {
            status = facts.library.label
            statusTarget = nil
            statusKind = facts.library.kind
        }
        needsYou = statusKind == .attention || statusKind == .failed
        canSync = open && !facts.paused && facts.library.kind == .ready && (facts.enabledCount ?? 0) > 0
        if !open {
            quitNote = "Quitting closes the app on this Mac."
        } else if facts.home {
            quitNote = "Your library keeps running after you quit."
        } else if facts.hasEnabledLocalSources {
            quitNote = "Collecting keeps running after you quit."
        } else {
            quitNote = "Your library stays on the other computer."
        }
        pauseTitle = open && facts.localSources > 0
            ? (facts.paused ? "Resume Collecting on This Mac" : "Pause Collecting on This Mac")
            : nil
    }

    static func items(_ count: Int) -> String {
        count == 1 ? "1 item" : "\(count.formatted()) items"
    }
}
