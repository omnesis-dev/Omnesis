// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
extension HomeView {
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
            privacyApprovalPresentation = PrivacyApprovalPresentation(id: pendingAutomaticApproval.approvalId)
            return true
        }
        #if DEBUG
        // Store-artwork and landing-page automation intentionally chooses what
        // is on screen. A decision that opens itself must not race that.
        if ProcessInfo.processInfo.environment["DEMO_INITIAL_TAB"] != nil {
            return false
        }
        #endif
        // How many are waiting is not known until the ledger is read, so the
        // pre-check asks the rest of the question — is this app in a state
        // where a waiting decision could be offered at all — and stands in a
        // count of one until the real number arrives.
        let lookupStartedAt = Date()
        guard scenePhase == .active, !privacyApprovalDiscovery.inFlight,
              autoOpenPrivacyApprovalAllowed(pendingCount: 1, since: lookupStartedAt),
              let client = store.privacy else { return false }
        guard let generation = privacyApprovalDiscovery.request() else { return false }
        privacyApprovalLookupTask = Task { @MainActor in
            defer {
                if privacyApprovalDiscovery.finish(generation) == true { consumePendingPrivacyApproval() }
            }
            // A read that failed says nothing about the backlog, so the next
            // foreground tries again.
            guard let page = try? await client.listApprovals(status: "pending", limit: 50),
                  let waiting = privacyApprovalOffers.next(in: page.approvals)
            else { return }
            guard !Task.isCancelled, scenePhase == .active,
                  privacyApprovalDiscovery.owns(generation), store.privacy === client,
                  autoOpenPrivacyApprovalAllowed(pendingCount: page.totalCount, since: lookupStartedAt)
            else { return }
            let presentation = PrivacyApprovalPresentation(id: waiting.id)
            if settingsDestination != nil, let pairing = store.pairing {
                pendingAutomaticApproval = PrivacyApprovalHandoff(
                    approvalId: waiting.id, pairing: pairing, navigationRevision: router.navigationRevision
                )
                store.phoneSetup.requestDeferredPresentation(.privacyApproval)
                awaitingApprovalSheetDismissal = true
                settingsDestination = nil
                return
            }
            privacyApprovalOffers.offered.insert(waiting.id)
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
                capturePending: privacyApprovalCapturePending
            )
        )
    }
}
#endif
