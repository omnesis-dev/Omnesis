// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of managing a source that already exists.
enum SourceAdminCopy {
    static var joinMenu: String {
        String(localized: "Join a device…")
    }

    static var detachMenu: String {
        String(localized: "Detach a device…")
    }

    static var importMenu: String {
        String(localized: "Import full history")
    }

    static var moveMenu: String {
        String(localized: "Move to another device…")
    }

    static var captureMenu: String {
        String(localized: "Page capture")
    }

    static func joinTitle(_ label: String) -> String {
        String(localized: "Join a device to \(label)")
    }

    static func joinBodyOne(name: String, id: String) -> String {
        String(format: String(localized: "%1$@ starts contributing to %2$@ alongside its current device."), name, id)
    }

    static func joinBodyMany(name: String, id: String) -> String {
        String(format: String(localized: "%1$@ starts contributing to %2$@ alongside its current devices."), name, id)
    }

    static var joinEmpty: String {
        String(localized: "No other device can host this source: every device that could is already a member.")
    }

    static var joinConfirm: String {
        String(localized: "Join")
    }

    static func detachTitle(_ label: String) -> String {
        String(localized: "Detach a device from \(label)")
    }

    static var detachConfirm: String {
        String(localized: "Detach device")
    }

    static var detachConfirmDelete: String {
        String(localized: "Detach and delete device data")
    }

    static func detachPartitioned(device: String, id: String) -> String {
        let format = String(localized: """
        Delete %1$@'s managed gateway contribution to %2$@. Other members' data stays. Originals, \
        backups and exports are not deleted; this is not physical secure erasure.
        """)
        return String(format: format, device, id)
    }

    static func detachShared(device: String, id: String) -> String {
        let format = String(localized: """
        %1$@ stops contributing to %2$@. Shared indexed data stays; if the source is partitioned when \
        the gateway handles the request, this device’s contribution is deleted. Other members’ data \
        stays. Originals, backups and exports are not deleted; this is not physical secure erasure.
        """)
        return String(format: format, device, id)
    }

    static var detachTail: String {
        String(localized: """
        If this device owns the source, ownership passes to a remaining member. The gateway checks \
        current membership: the last member cannot detach. An offline device learns the change when it \
        reconnects.
        """)
    }

    static func moveTitle(_ label: String) -> String {
        String(localized: "Move \(label) to another device")
    }

    static func moveBody(toName: String, id: String, fromName: String) -> String {
        let format = String(localized: """
        %1$@ takes over %2$@; %3$@ stops syncing it. Indexed documents stay, but credentials do not \
        travel — if the source needs a sign-in, sign in on %1$@ afterwards.
        """)
        return String(format: format, toName, id, fromName)
    }

    static var moveConfirm: String {
        String(localized: "Move")
    }

    static func moveDone(id: String, device: String) -> String {
        String(format: String(localized: "Moved %1$@ to %2$@."), id, device)
    }

    static var memberSyncing: String {
        String(localized: "syncing now")
    }

    static var memberNeedsSignIn: String {
        String(localized: "needs sign-in")
    }

    static var memberError: String {
        String(localized: "error")
    }

    static func memberSynced(_ ago: String) -> String {
        String(localized: "synced \(ago)")
    }

    static var memberOffline: String {
        String(localized: "offline")
    }

    static var memberStandby: String {
        String(localized: "standby")
    }

    static var memberIdle: String {
        String(localized: "idle")
    }

    static var theDevice: String {
        String(localized: "the device")
    }

    static func syncSkippedPaused(_ device: String) -> String {
        String(localized: "Sync skipped; the source is paused on \(device)")
    }

    static func syncSkippedSyncing(_ device: String) -> String {
        String(localized: "Sync skipped; \(device) was already syncing")
    }

    static func syncSentTo(_ target: String) -> String {
        String(localized: "Sync sent to \(target)")
    }

    static var syncSent: String {
        String(localized: "Sync sent")
    }

    static func syncSkippedNames(_ names: String) -> String {
        String(localized: "\(names) skipped")
    }

    static func syncFailedNames(_ failures: String) -> String {
        String(localized: "failed on \(failures)")
    }

    static func syncAllSkipped(_ names: String) -> String {
        String(localized: "Sync skipped on \(names)")
    }

    static func syncAllFailed(_ failures: String) -> String {
        String(localized: "Sync failed on \(failures)")
    }

    static var resyncQueuedOffline: String {
        String(localized: "Resync queued; no member is online")
    }

    static func resyncSentTo(_ names: String) -> String {
        String(localized: "sent to \(names)")
    }

    static func resyncRestarting(_ names: String) -> String {
        String(localized: "restarting the sync in flight on \(names)")
    }

    static func resyncAlreadyOne(_ names: String) -> String {
        String(localized: "\(names) was already syncing")
    }

    static func resyncAlreadyMany(_ names: String) -> String {
        String(localized: "\(names) were already syncing")
    }

    static func resyncPaused(_ names: String) -> String {
        String(localized: "the source is paused on \(names); it re-syncs when resumed")
    }

    static func resyncStarted(_ verdicts: String) -> String {
        String(localized: "Resync \(verdicts)")
    }

    static func resyncSkipped(_ verdicts: String) -> String {
        String(localized: "Resync skipped; \(verdicts)")
    }

    static func resyncQueued(_ verdicts: String) -> String {
        String(localized: "Resync queued; \(verdicts)")
    }

    static func resyncNothingDeleted(_ head: String) -> String {
        String(localized: "\(head); nothing was deleted")
    }

    static func resyncContributionRemoved(_ head: String) -> String {
        String(localized: "\(head); its contribution was removed first")
    }

    static var resyncWhat: String {
        String(localized: "What to resync")
    }

    static var resyncHow: String {
        String(localized: "How")
    }

    static var wholeSource: String {
        String(localized: "Whole source")
    }

    static var everyDevice: String {
        String(localized: "every device")
    }

    static func memberInPlace(device: String, label: String) -> String {
        let format = String(localized: """
        %1$@ reads %2$@ again and updates what it already sent. Your records keep their place, anything \
        you deleted stays deleted, and search keeps working meanwhile.
        """)
        return String(format: format, device, label)
    }

    static func memberFromScratch(device: String, label: String) -> String {
        let format = String(localized: """
        Deletes everything %1$@ sent for %2$@, then imports it again from that device. What it sent is \
        missing from search until it finishes, items you had deleted one by one come back, and what \
        other devices sent stays.
        """)
        return String(format: format, device, label)
    }

    static var memberFootnote: String {
        String(localized: """
        Nothing is deleted. To clear duplicate or stray records, resync the whole source from scratch.
        """)
    }

    static func importPathNote(_ device: String) -> String {
        String(localized: "File and folder paths are on \(device), the computer that runs this source.")
    }

    static func importRunsOn(_ device: String) -> String {
        String(localized: "Running on \(device). You can close this screen; the import continues there.")
    }

    static var importUnknown: String {
        String(localized: """
        The gateway no longer knows this import; it may have restarted. Check the source’s recent items \
        before importing again.
        """)
    }

    static var importChoose: String {
        String(localized: "Choose…")
    }

    static var importOptional: String {
        String(localized: "(optional)")
    }

    static var importDidNotStart: String {
        String(localized: "Import did not start.")
    }

    static var importCancelled: String {
        String(localized: "Import cancelled.")
    }

    static var importStarting: String {
        String(localized: "Starting…")
    }

    static var importProgress: String {
        String(localized: "Import progress")
    }

    static func importProcessed(_ count: Int) -> String {
        String(localized: "\(count) processed")
    }

    static var importWorking: String {
        String(localized: "Working…")
    }

    static var importComplete: String {
        String(localized: "Import complete")
    }

    static func importImported(_ count: Int) -> String {
        String(localized: "\(count) imported")
    }

    static func importMerged(_ count: Int) -> String {
        String(localized: "\(count) already present")
    }

    static func importSkipped(_ count: Int) -> String {
        String(localized: "\(count) skipped")
    }

    static var importStart: String {
        String(localized: "Import")
    }

    static var importCancel: String {
        String(localized: "Cancel import")
    }

    static var cancel: String {
        String(localized: "Cancel")
    }

    static var close: String {
        String(localized: "Close")
    }

    static var coverageTitle: String {
        String(localized: "Coverage watermark")
    }

    static var coverageNone: String {
        String(localized: "No completed sync has recorded coverage yet.")
    }

    static func coverageUnavailable(_ error: String) -> String {
        String(localized: "Unavailable: \(error)")
    }

    static var coverageObserved: String {
        String(localized: "Observed")
    }

    static var coverageThrough: String {
        String(localized: "Semantic time through")
    }

    static var coverageUpdated: String {
        String(localized: "Updated")
    }

    static var coverageChangeCut: String {
        String(localized: "The source reported a durable upstream change position.")
    }

    static var coverageSnapshot: String {
        String(localized: "The source completed a bounded snapshot of its configured scope.")
    }

    static var coverageBestEffort: String {
        String(localized: "The source finished a scan, but cannot prove a complete upstream cut.")
    }

    static var coverageObservation: String {
        String(localized: "A source sync completed at this time; it does not prove upstream completeness.")
    }

    static var capturePauseTitle: String {
        String(localized: "Pause capture in every paired browser")
    }

    static var capturePaused: String {
        String(localized: "Capture is paused")
    }

    static func capturePausedUntil(_ time: String) -> String {
        String(localized: "Resumes at \(time).")
    }

    static var capturePausedOpen: String {
        String(localized: "Paused until you resume it.")
    }

    static var capturePauseHour: String {
        String(localized: "1 hour")
    }

    static var capturePauseDay: String {
        String(localized: "1 day")
    }

    static var capturePauseOpen: String {
        String(localized: "Until I resume")
    }

    static var captureResume: String {
        String(localized: "Resume capture")
    }

    static var captureSourcePaused: String {
        String(localized: "The source is paused, so no browser captures pages. Resume the source to capture again.")
    }

    static var captureExcludedTitle: String {
        String(localized: "Excluded sites")
    }

    static var captureExcludedHint: String {
        String(localized: """
        These sites are never captured. Subdomains are included, and exclusions apply to every browser \
        connected to this gateway.
        """)
    }

    static var captureExcludedEmpty: String {
        String(localized: "No domains excluded yet.")
    }

    static var captureAddDomain: String {
        String(localized: "Add a domain")
    }

    static func captureInvalidDomain(_ value: String) -> String {
        String(localized: "\"\(value)\" isn't a valid domain.")
    }

    static var captureExclude: String {
        String(localized: "Exclude domain")
    }

    static var capturePurge: String {
        String(localized: "Also delete the pages already captured from this domain")
    }

    static func captureExcludeTitle(_ host: String) -> String {
        String(localized: "Exclude \(host)")
    }

    static func capturePurgeWarning(_ domain: String) -> String {
        String(localized: """
        Every page already captured from \(domain) and its subdomains is deleted, whichever browser \
        captured it. This cannot be undone.
        """)
    }

    static func captureExcluded(_ domain: String) -> String {
        String(localized: "\(domain) is excluded in every paired browser.")
    }

    static func captureIncluded(_ domain: String) -> String {
        String(localized: "\(domain) is no longer excluded in any paired browser.")
    }

    static func captureExcludedPurged(domain: String, count: Int) -> String {
        let format = String(localized: """
        %1$@ is excluded in every paired browser. Captured pages deleted: %2$lld.
        """)
        return String(format: format, domain, count)
    }

    static func captureRemoveDomain(_ domain: String) -> String {
        String(localized: "Stop excluding \(domain)")
    }

    static var captureScreenshots: String {
        String(localized: "Save a screenshot of each page")
    }

    static var captureScreenshotsHint: String {
        String(localized: """
        Every browser that captures pages, Safari on a paired iPhone or iPad included, also saves a \
        screenshot of the visible part of each page it captures, shown as the page's preview. \
        Screenshots are not redacted the way captured text is: whatever the page shows on screen is in \
        the image. Each is deleted with its page. Off unless you turn it on; turning it off keeps the \
        screenshots already saved.
        """)
    }

    static var captureScreenshotsUnavailable: String {
        String(localized: """
        The preview store could not be opened, so this gateway keeps no screenshots and browsers take \
        none. See the gateway log.
        """)
    }
}
