// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One waiting privacy decision, opened by the app rather than by the owner.
@available(iOS 17.0, *)
struct PrivacyApprovalPresentation: Identifiable {
    let id: String
    var approvalKind: NotificationApprovalKind = .answer
    /// Set for a change an agent asked for to a watch's instructions: the
    /// watch whose page opens on it.
    var instructionChangeWatchId: String?
    var taskWatchId: String?
}

@available(iOS 17.0, *)
extension HomeView {
    /// Open the place that decides one kind of waiting approval. A single request to connect opens itself, and of
    /// several the newest does: each review closes back onto what is left.
    func openApproval(_ kind: WaitingApprovalKind) {
        switch kind {
        case .devices:
            invalidateAutomaticForegroundWork()
            PendingPairingRequests.shared.requestOpen()
            settingsDestination = .devices
        case .access:
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            let waiting = accessLivePendingRequests(store.pendingAccessRequests, nowMillis: now)
            if let newest = accessNewestPendingRequest(waiting) { reviewPendingAccessRequest(newest) }
        case .answers: selection = .privacy
        case .watches, .changes, .tasks: selection = .watches
        }
    }

    /// Offer a waiting privacy decision on foreground entry or an approval invalidation.
    /// `PrivacyApprovalAutoOpenPolicy` carries the rule. The gate is re-checked
    /// after the ledger read because a notification tap can land while that
    /// request is in flight — and can be consumed by its destination before
    /// the read returns, which is why the router's consumption trace is read
    /// against the moment the lookup began rather than only what is pending.
    func consumePendingPrivacyApproval() {
        if privacyApprovalDiscovery.inFlight {
            _ = privacyApprovalDiscovery.request()
            return
        }
        if settingsDestination != nil {
            _ = startPrivacyApprovalLookup()
        } else {
            requestDeferred(.privacyApproval)
        }
    }

    /// Starts looking up a waiting decision to offer. Returns whether the
    /// lookup started; it presents the decision when one is confirmed open.
    func startPrivacyApprovalLookup() -> Bool {
        if let pendingAutomaticApproval {
            self.pendingAutomaticApproval = nil
            guard pendingAutomaticApproval.isCurrent(
                pairing: store.pairing,
                navigationRevision: router.navigationRevision,
                capturePending: privacyApprovalCapturePending
            ), !store.phoneSetup.isGateActive else { return false }
            privacyApprovalOffers.offered.insert(pendingAutomaticApproval.approvalId)
            privacyApprovalPresentation = PrivacyApprovalPresentation(
                offer: pendingAutomaticApproval.offer ?? .answer(id: pendingAutomaticApproval.approvalId)
            )
            return true
        }
        #if DEBUG
        // Store-artwork and landing-page automation intentionally chooses what
        // is on screen. A decision that opens itself must not race that.
        if ProcessInfo.processInfo.environment["DEMO_INITIAL_TAB"] != nil {
            return false
        }
        #endif
        // Check occupancy before looking up a decision and again before
        // presenting it. One confirmed offer is enough at that point.
        let lookupStartedAt = Date()
        guard scenePhase == .active, !privacyApprovalDiscovery.inFlight,
              autoOpenPrivacyApprovalAllowed(pendingCount: 1, since: lookupStartedAt),
              let client = store.privacy else { return false }
        guard let generation = privacyApprovalDiscovery.request() else { return false }
        privacyApprovalLookupTask = Task { @MainActor in
            defer {
                if privacyApprovalDiscovery.finish(generation) == true { consumePendingPrivacyApproval() }
            }
            guard let offer = await privacyApprovalOffers.next(client: client, watches: store.watches),
                  !Task.isCancelled, scenePhase == .active,
                  privacyApprovalDiscovery.owns(generation), store.privacy === client,
                  autoOpenPrivacyApprovalAllowed(pendingCount: 1, since: lookupStartedAt)
            else { return }
            let presentation = PrivacyApprovalPresentation(offer: offer)
            if settingsDestination != nil, let pairing = store.pairing {
                pendingAutomaticApproval = PrivacyApprovalHandoff(
                    approvalId: offer.key,
                    pairing: pairing,
                    navigationRevision: router.navigationRevision,
                    offer: offer
                )
                store.phoneSetup.requestDeferredPresentation(.privacyApproval)
                awaitingApprovalSheetDismissal = true
                settingsDestination = nil
                return
            }
            privacyApprovalOffers.offered.insert(offer.key)
            privacyApprovalPresentation = presentation
            store.phoneSetup.markDeferredPresenting(.privacyApproval)
            scheduleStalledPresentationCheck()
        }
        return true
    }

    /// `since` is when the current lookup began: a push target consumed after
    /// that moment counts as an explicit destination even though nothing is
    /// pending any more.
    private func autoOpenPrivacyApprovalAllowed(pendingCount: Int, since lookupStartedAt: Date) -> Bool {
        PrivacyApprovalAutoOpenPolicy.shouldPresent(
            pendingCount: pendingCount,
            paired: store.pairing != nil,
            occupancy: PrivacyApprovalAutoOpenPolicy.Occupancy(
                alreadyPresenting: privacyApprovalHasBlockingPresentation,
                pushPending: router.pendingTarget != nil,
                pushRoutedMeanwhile: router.consumedSince(lookupStartedAt),
                capturePending: privacyApprovalCapturePending,
                settingUpSource: SetupInProgress.isAny
            )
        )
    }
}

@available(iOS 17.0, *)
extension PrivacyApprovalPresentation {
    init(offer: PrivacyApprovalOffer) {
        switch offer {
        case .answer(let id):
            self.init(id: id)
        case .watchRequest(let id):
            self.init(id: id, approvalKind: .watch)
        case .watchTask(let watchId):
            self.init(id: offer.key, approvalKind: .watch, taskWatchId: watchId)
        case .instructionChange(let watchId):
            self.init(id: offer.key, approvalKind: .watch, instructionChangeWatchId: watchId)
        }
    }
}
#endif
