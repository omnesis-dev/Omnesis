// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of a source's page.
enum SourceDetailCopy {
    static var syncNow: String {
        String(localized: "Sync now")
    }

    static var recentItems: String {
        String(localized: "Recent items")
    }

    static var settings: String {
        String(localized: "Settings")
    }

    static var pause: String {
        String(localized: "Pause syncing")
    }

    static var pauseCaption: String {
        String(localized: "What is already here stays")
    }

    static var resume: String {
        String(localized: "Resume syncing")
    }

    static var resync: String {
        String(localized: "Resync")
    }

    static var importing: String {
        String(localized: "Importing…")
    }

    static var devices: String {
        String(localized: "Devices")
    }

    static var dataFrom: String {
        String(localized: "Data from")
    }

    static var remove: String {
        String(localized: "Remove whole source")
    }

    static var removeFooter: String {
        String(localized: "Deletes everything Omnesis indexed from this source, on every device. The originals stay where they are.")
    }

    static var about: String {
        String(localized: "About this source")
    }

    static var gone: String {
        String(localized: "This source no longer exists")
    }

    static func removed(_ name: String) -> String {
        String(localized: "\(name) was removed")
    }

    static var removedBody: String {
        String(localized: "Omnesis is deleting what it indexed from this source in the background. The originals stay where they are.")
    }

    static var backToSources: String {
        String(localized: "Back to sources")
    }

    static func searchable(_ percent: Int) -> String {
        String(localized: "\(percent)% ready to search")
    }

    static func synced(_ ago: String) -> String {
        String(localized: "Synced \(ago)")
    }

    static func lastSynced(_ ago: String) -> String {
        String(localized: "last synced \(ago)")
    }

    static func onDevice(_ device: String) -> String {
        String(localized: "On \(device)")
    }

    static var showSteps: String {
        String(localized: "How to fix it")
    }

    static func showNotices(_ count: Int) -> String {
        String(localized: "See all \(count) notices")
    }

    static var lastSync: String {
        String(localized: "Last sync")
    }

    static var indexed: String {
        String(localized: "Indexed")
    }

    static var runsOn: String {
        String(localized: "Runs on")
    }

    static var account: String {
        String(localized: "Account")
    }

    static var type: String {
        String(localized: "Type")
    }

    static var sourceId: String {
        String(localized: "Source ID")
    }

    static var removing: String {
        String(localized: "Removing")
    }

    static var removingHint: String {
        String(localized: "It can be added again once this has finished.")
    }

    /// How a source is doing: its state, and when it last synced where that says more.
    static func status(_ state: String, ago: String?) -> String {
        let label = Self.state(state)
        guard state != "syncing", state != "historical", let ago else { return label }
        return switch state {
        case "synced", "completed", "idle": synced(ago)
        default: "\(label) · \(lastSynced(ago))"
        }
    }

    /// A sync state in words; one this build does not know is shown as sent.
    static func state(_ state: String) -> String {
        switch state {
        case "syncing": String(localized: "Syncing")
        case "synced", "completed": String(localized: "Synced")
        case "error": String(localized: "Sync failed")
        case "needs-auth": String(localized: "Sign-in needed")
        case "auth-expiring": String(localized: "Sign-in expires soon")
        case "stale": String(localized: "No new data")
        case "rate-limited": String(localized: "Slowed down by the provider")
        case "paused": String(localized: "Paused")
        case "idle": String(localized: "Not synced yet")
        case "historical": String(localized: "Past data only")
        default: state
        }
    }
}

/// The words that ask before a source is removed, or before this phone stops sending one.
enum SourceDepartureCopy {
    static var removeTitle: String {
        String(localized: "Remove whole source?")
    }

    static var removeBody: String {
        String(localized: "Everything Omnesis indexed from this source is deleted, on every device. The originals stay where they are.")
    }

    static var removeConfirm: String {
        String(localized: "Remove whole source")
    }

    static var removeDetails: String {
        String(localized: """
        Deleting goes on in the background, and the source can be added again once it has finished. Your \
        backups and files you exported are not deleted. This is not a secure wipe of the disk.
        """)
    }

    static var leaveTitle: String {
        String(localized: "Stop sending from this iPhone?")
    }

    static var leaveBody: String {
        String(localized: """
        This iPhone stops sending this source. What is already in Omnesis stays, unless other devices also \
        send it and each keeps its own data; then what this iPhone sent is deleted.
        """)
    }

    static var leaveConfirm: String {
        String(localized: "Stop sending")
    }

    static var leaveDetails: String {
        String(localized: """
        If this iPhone is the only device, the source is paused. If it is in charge of the source, another \
        device takes over. If this iPhone is offline, this happens when it reconnects. The originals, your \
        backups and files you exported are not deleted. This is not a secure wipe of the disk.
        """)
    }
}
