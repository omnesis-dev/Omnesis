// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import SwiftUI
import XCTest

/// The notices above the home section: the most urgent one, and the others once asked for.
@available(iOS 17.0, *)
extension PreviewSnapshotTests {
    func testHomeNoticeStack() {
        snapshot(noticeStack(showsAll: false), name: "198c-home-notices-folded", size: CGSize(width: 393, height: 180))
        snapshot(noticeStack(showsAll: true), name: "198e-home-notices-all", size: CGSize(width: 393, height: 280))
        snapshot(
            noticeStack(showsAll: true).environment(\.dynamicTypeSize, .accessibility2),
            name: "198f-home-notices-large-text",
            size: CGSize(width: 393, height: 560)
        )
    }

    private func noticeStack(showsAll: Bool) -> some View {
        HomeNoticeStack(notices: [
            HomeNotice(id: "access") {
                AccessPendingRequestBanner(
                    offer: AccessPendingRequestBannerOffer(newest: PreviewMocks.accessPendingRequests[0], count: 1),
                    onReview: {},
                    onDismiss: {}
                )
            },
            HomeNotice(id: "pairing") {
                PairingRequestBanner(offer: PairingRequestBannerOffer(count: 1), onReview: {}, onDismiss: {})
            },
        ], showsAll: showsAll)
    }
}
#endif
