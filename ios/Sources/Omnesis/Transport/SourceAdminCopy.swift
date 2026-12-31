// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of managing a source that already exists.
enum SourceAdminCopy {
    static var joinMenu: String {
        String(localized: "Add another device")
    }

    static var detachMenu: String {
        String(localized: "Remove a device")
    }

    static var importMenu: String {
        String(localized: "Import full history")
    }

    static var moveMenu: String {
        String(localized: "Move to another device")
    }

    static var details: String {
        String(localized: "Details")
    }

    static var deviceOffline: String {
        String(localized: "Offline")
    }

    static var captureMenu: String {
        String(localized: "Page capture")
    }

    static func joinTitle(_ source: String) -> String {
        String(localized: "Which device should also read \(source)?")
    }

    static func joinBodyOne(name: String, source: String) -> String {
        String(format: String(localized: "%1$@ starts reading %2$@ too, alongside the device that reads it now."), name, source)
    }

    static func joinBodyMany(name: String, source: String) -> String {
        String(format: String(localized: "%1$@ starts reading %2$@ too, alongside the devices that read it now."), name, source)
    }

    static var joinEmpty: String {
        String(localized: "Every device that can read this source already does.")
    }

    static var joinConfirm: String {
        String(localized: "Add device")
    }

    static func detachTitle(_ source: String) -> String {
        String(localized: "Which device should stop reading \(source)?")
    }

    static var detachConfirm: String {
        String(localized: "Remove device")
    }

    static var detachConfirmDelete: String {
        String(localized: "Remove device and its data")
    }

    static func detachPartitioned(device: String, source: String) -> String {
        let format = String(localized: """
        Everything %1$@ sent for %2$@ is deleted from Omnesis. What the other devices sent stays.
        """)
        return String(format: format, device, source)
    }

    static func detachShared(device: String, source: String) -> String {
        String(format: String(localized: "%1$@ stops reading %2$@. What is already in Omnesis stays."), device, source)
    }

    static var detachSharedDetails: String {
        String(localized: "If each device keeps its own data by the time this runs, what this device sent is deleted.")
    }

    static var detachDetails: String {
        String(localized: """
        The originals, your backups and files you exported are not deleted. If this device is in charge \
        of the source, another one takes over. The last device cannot be removed. A device that is \
        offline finds out when it reconnects.
        """)
    }

    static func moveTitle(_ source: String) -> String {
        String(localized: "Which device should read \(source)?")
    }

    static func moveBody(toName: String, source: String, fromName: String) -> String {
        let format = String(localized: """
        %1$@ reads %2$@ from now on, and %3$@ stops. What is already in Omnesis stays. If the source \
        needs a sign-in, sign in again on %1$@ afterwards.
        """)
        return String(format: format, toName, source, fromName)
    }

    static var moveConfirm: String {
        String(localized: "Move")
    }

    static func moveDone(source: String, device: String) -> String {
        String(format: String(localized: "%2$@ reads %1$@ from now on."), source, device)
    }

    static var memberSyncing: String {
        String(localized: "syncing now")
    }

    static var memberNeedsReconnecting: String {
        String(localized: "needs reconnecting")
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
        String(localized: "Resync queued; no device is online")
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

    static func resyncAfterSync(_ names: String) -> String {
        String(localized: "it starts on \(names) once the sync in progress ends")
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

    static var resyncInPlaceSummary: String {
        String(localized: "Updates what is here; nothing is deleted")
    }

    static var resyncFromScratchSummary: String {
        String(localized: "Deletes everything, then imports it again")
    }

    static var wholeSource: String {
        String(localized: "Whole source")
    }

    static var everyDevice: String {
        String(localized: "Every device")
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
        Omnesis no longer knows this import; it may have restarted. Check the source’s recent items \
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
        String(localized: "How far the data reaches")
    }

    static var coverageNone: String {
        String(localized: "Not known yet. It is recorded when a sync finishes.")
    }

    static func coverageUnavailable(_ error: String) -> String {
        String(localized: "Unavailable: \(error)")
    }

    static var coverageObserved: String {
        String(localized: "Last checked")
    }

    static var coverageThrough: String {
        String(localized: "Covers up to")
    }

    static var coverageUpdated: String {
        String(localized: "Recorded")
    }

    static var coverageChangeCut: String {
        String(localized: "The source says exactly how far it has read.")
    }

    static var coverageSnapshot: String {
        String(localized: "The source read everything it is set to cover.")
    }

    static var coverageBestEffort: String {
        String(localized: "The source finished reading, but cannot tell whether it missed anything.")
    }

    static var coverageObservation: String {
        String(localized: "A sync finished then. That does not prove nothing was missed.")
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
        String(localized: "No sites excluded yet.")
    }

    static var captureAddTitle: String {
        String(localized: "Exclude a site")
    }

    /// An address, the same in every language.
    static let captureAddDomain = "example.com"

    static func captureInvalidDomain(_ value: String) -> String {
        String(localized: "\"\(value)\" isn't a valid domain.")
    }

    static var captureExclude: String {
        String(localized: "Exclude site")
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
        Saves the visible part of each captured page as its preview, from every browser, Safari on iPhone \
        and iPad included. Nothing in the image is hidden, unlike in captured text. It is deleted with \
        its page; turning this off keeps the ones already saved.
        """)
    }

    static var captureScreenshotsUnavailable: String {
        String(localized: """
        Omnesis could not open the place where it keeps screenshots, so browsers take none. See its log.
        """)
    }
}
