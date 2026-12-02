// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacyReviewRecord
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionResolver
import dev.omnesis.android.ui.common.TimeFormat

// A watch request's privacy check, drawn from the same pieces an Answer exchange's check card
// uses: the check's actor line, the reviewer's own words, the findings chips and the policy it was
// reviewed under. A watch is reviewed for whether its existence signal may leave Omnesis, so the
// record is the same one an exchange carries.

/** What became of a watch request, as its detail screen states it. */
internal enum class PrivacyWatchDecision {
    POLICY_ALLOWED,
    POLICY_ASKED,
    POLICY_REFUSED,
    OWNER_APPROVED,
    OWNER_DECLINED,
    WAITING,
    EXPIRED,
}

/**
 * Who decided a watch request, and which way. A pending request the privacy policy reviewed is
 * one it brought to the owner; one with no review waits on the owner alone. A decision with no
 * recorded decider comes from a gateway whose only decider was the owner.
 */
internal fun privacyWatchDecision(
    status: String,
    resolvedBy: PrivacySubscriptionResolver?,
    reviewed: Boolean,
): PrivacyWatchDecision = when (status) {
    "approved" -> if (resolvedBy == PrivacySubscriptionResolver.POLICY) {
        PrivacyWatchDecision.POLICY_ALLOWED
    } else {
        PrivacyWatchDecision.OWNER_APPROVED
    }
    "denied" -> if (resolvedBy == PrivacySubscriptionResolver.POLICY) {
        PrivacyWatchDecision.POLICY_REFUSED
    } else {
        PrivacyWatchDecision.OWNER_DECLINED
    }
    "expired" -> PrivacyWatchDecision.EXPIRED
    else -> if (reviewed) PrivacyWatchDecision.POLICY_ASKED else PrivacyWatchDecision.WAITING
}

internal fun privacyWatchDecision(detail: PrivacySubscriptionApprovalDetail): PrivacyWatchDecision =
    privacyWatchDecision(detail.status, detail.resolvedBy, reviewed = detail.privacyReview != null)

/** The same reading from a list row, which says whether a review is stored without carrying it. */
internal fun privacyWatchDecision(summary: PrivacySubscriptionApprovalSummary): PrivacyWatchDecision =
    privacyWatchDecision(summary.status, summary.resolvedBy, summary.reviewed)

/**
 * The outcome line's words and tone. Green when the watch may run, amber when it waits on the
 * owner or was refused, grey once it lapsed.
 */
internal fun privacyWatchDecisionDisplay(decision: PrivacyWatchDecision): PrivacyOutcomeDisplay = when (decision) {
    PrivacyWatchDecision.POLICY_ALLOWED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Allowed by your privacy policy")
    PrivacyWatchDecision.POLICY_ASKED -> PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Your privacy policy asks you")
    PrivacyWatchDecision.POLICY_REFUSED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Refused by your privacy policy")
    PrivacyWatchDecision.OWNER_APPROVED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "You approved")
    PrivacyWatchDecision.OWNER_DECLINED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "You declined")
    PrivacyWatchDecision.WAITING -> PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Waiting for you")
    PrivacyWatchDecision.EXPIRED -> PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Expired without a decision")
}

/** Who asked for the watch, and what became of the request. */
@Composable
internal fun PrivacyWatchRequestHead(detail: PrivacySubscriptionApprovalDetail) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            PrivacyActor(
                PrivacyActorKind.EXTERNAL,
                "${externalAgentNarrativeName(detail.integration)} asked for a watch",
                Modifier.weight(1f),
            )
            if (detail.createdAt > 0) {
                Text(
                    TimeFormat.relative(detail.createdAt),
                    style = MaterialTheme.typography.labelSmall,
                    color = OmTheme.colors.textMuted,
                    maxLines = 1,
                )
            }
        }
        PrivacyChip(privacyWatchDecisionDisplay(privacyWatchDecision(detail)))
    }
}

/**
 * The privacy policy's review of a watch: the reviewer's summary, what it found, which model
 * checked it and the policy it was reviewed under.
 */
@Composable
internal fun PrivacyWatchCheckCard(review: PrivacyReviewRecord, onOpenPolicy: PrivacyPolicyOpener?) {
    val c = OmTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.bgSecondary, RoundedCornerShape(OmRadius.large))
            .border(1.dp, c.border, RoundedCornerShape(OmRadius.large))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        PrivacyActor(PrivacyActorKind.CHECK, "Privacy check")
        review.rationale.trim().takeIf { it.isNotEmpty() }?.let {
            PrivacyQuote(it, role = "privacy check summary", style = MaterialTheme.typography.bodySmall)
        }
        PrivacyFindingChips(reviewFindings(review))
        listOfNotNull(review.provider, review.model)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .takeIf { it.isNotEmpty() }
            ?.let {
                Text(
                    "Checked by ${it.joinToString(" / ")}.",
                    style = MaterialTheme.typography.labelSmall,
                    color = c.textMuted,
                )
            }
        PrivacyReviewedUnderPolicyRow(review.policyFamilyId, review.policyFamilyName, onOpenPolicy)
    }
}
