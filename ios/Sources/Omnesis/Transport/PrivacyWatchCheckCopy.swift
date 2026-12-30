// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whether the privacy check of a watch reached no answer of its own, because
/// it could not run or was not sure enough, and left the decision to the owner.
public func privacyWatchCheckWasInconclusive(_ review: PrivacyReviewRecord?) -> Bool {
    privacyReviewUnavailable(review?.fallbackCause) || review?.fallbackCause == .lowConfidence
}

/// What the automatic privacy check of a watch concluded, in one sentence, or
/// nil when no check ran.
public func privacyWatchCheckSentence(_ detail: PrivacySubscriptionApprovalDetail) -> String? {
    guard let review = detail.privacyReview else { return nil }
    if privacyReviewUnavailable(review.fallbackCause) {
        return String(localized: "The automatic privacy check could not complete, so it left the decision to you.")
    }
    if review.fallbackCause == .lowConfidence {
        return String(localized: "The privacy check was not sure enough to decide, so it left the decision to you.")
    }
    switch (detail.status, detail.resolvedBy) {
    case ("approved", .policy?): return String(localized: "Your privacy policy allows this watch.")
    case ("denied", .policy?): return String(localized: "Your privacy policy does not allow this watch.")
    case ("pending", _): return String(localized: "Your privacy policy asks you to decide.")
    default: return String(localized: "Your privacy policy asked you to decide.")
    }
}
