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
            // foreground tries again. The watch reads are best-effort: a
            // gateway without Watches must not keep held answers from opening.
            guard let page = try? await client.listApprovals(status: "pending", limit: 50) else { return }
            let watchDecisions = await pendingWatchDecisions(client: client, watches: store.watches)
            guard let offer = privacyApprovalOffers.next(
                answers: page.approvals,
                watchRequests: watchDecisions.requests,
                instructionChangeWatchIds: watchDecisions.instructionChangeWatchIds
            ) else { return }
            let pendingCount = page.totalCount + watchDecisions.requests.count
                + watchDecisions.instructionChangeWatchIds.count
            guard !Task.isCancelled, scenePhase == .active,
                  privacyApprovalDiscovery.owns(generation), store.privacy === client,
                  autoOpenPrivacyApprovalAllowed(pendingCount: pendingCount, since: lookupStartedAt)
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

    /// The watch decisions waiting for the owner: watch requests, and the
    /// watches whose agent asked to change their instructions. Instruction
    /// changes are listed only when the gateway counts any, so the common
    /// foreground reads no watch list.
    private func pendingWatchDecisions(
        client: PrivacyClient,
        watches: WatchesClient?
    ) async
        -> (requests: [PrivacySubscriptionApprovalSummary], instructionChangeWatchIds: [String]) {
        guard let watches else { return ([], []) }
        let page = try? await client.listSubscriptionApprovals(status: "pending", limit: 50)
        let requests = page?.approvals ?? []
        guard let decisions = try? await watches.pendingDecisions(), decisions.instructionChanges > 0,
              let listed = try? await watches.listWatches()
        else { return (requests, []) }
        let changes = listed.filter { $0.instructionsChange != nil && $0.status != "retired" }.map(\.id)
        return (requests, changes)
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

@available(iOS 17.0, *)
extension PrivacyApprovalPresentation {
    init(offer: PrivacyApprovalOffer) {
        switch offer {
        case .answer(let id):
            self.init(id: id)
        case .watchRequest(let id):
            self.init(id: id, approvalKind: .watch)
        case .instructionChange(let watchId):
            self.init(id: offer.key, approvalKind: .watch, instructionChangeWatchId: watchId)
        }
    }
}
#endif
