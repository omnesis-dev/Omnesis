// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.annotation.StringRes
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyReviewRecord
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionResolver
import dev.omnesis.android.ui.common.TimeFormat

// A watch request's privacy check, drawn from the same pieces an Answer exchange's check card
// uses: the check's actor line, the reviewer's own words, the findings chips and the policy it was
// reviewed under. A watch is reviewed for whether its existence signal may leave Omnesis, so the
// record is the same one an exchange carries.

/** What became of a watch request, as its detail screen and list row state it. */
internal enum class PrivacyWatchDecision {
    POLICY_ALLOWED,
    POLICY_ASKED,
    POLICY_REFUSED,
    OWNER_APPROVED,
    OWNER_DECLINED,
    HOOK_APPROVED,
    HOOK_DECLINED,

    /**
     * Approved or denied with no recorded decider: the outcome is known, who made it is not, so
     * neither the owner nor the policy is named.
     */
    APPROVED,
    NOT_ALLOWED,
    WAITING,
    EXPIRED,

    /** A status this app does not know how to read. */
    UNKNOWN,
}

/**
 * Who decided a watch request, and which way. A pending request the privacy policy reviewed is
 * one it brought to the owner; one with no review waits on the owner alone. The owner and the
 * operator are the same person to the app, so either reads as "you".
 */
internal fun privacyWatchDecision(
    status: String,
    resolvedBy: PrivacySubscriptionResolver?,
    reviewed: Boolean,
): PrivacyWatchDecision = when (status) {
    "pending" -> if (reviewed) PrivacyWatchDecision.POLICY_ASKED else PrivacyWatchDecision.WAITING
    "approved" -> when (resolvedBy) {
        PrivacySubscriptionResolver.POLICY -> PrivacyWatchDecision.POLICY_ALLOWED
        PrivacySubscriptionResolver.OWNER, PrivacySubscriptionResolver.OPERATOR -> PrivacyWatchDecision.OWNER_APPROVED
        PrivacySubscriptionResolver.HOOK -> PrivacyWatchDecision.HOOK_APPROVED
        null -> PrivacyWatchDecision.APPROVED
    }
    "denied" -> when (resolvedBy) {
        PrivacySubscriptionResolver.POLICY -> PrivacyWatchDecision.POLICY_REFUSED
        PrivacySubscriptionResolver.OWNER, PrivacySubscriptionResolver.OPERATOR -> PrivacyWatchDecision.OWNER_DECLINED
        PrivacySubscriptionResolver.HOOK -> PrivacyWatchDecision.HOOK_DECLINED
        null -> PrivacyWatchDecision.NOT_ALLOWED
    }
    "expired" -> PrivacyWatchDecision.EXPIRED
    else -> PrivacyWatchDecision.UNKNOWN
}

internal fun privacyWatchDecision(detail: PrivacySubscriptionApprovalDetail): PrivacyWatchDecision =
    // A check that reached no conclusion is not the policy asking.
    privacyWatchDecision(detail.status, detail.resolvedBy, reviewed = detail.privacyReview?.let { watchCheckInconclusive(it) == null } == true)

/** Why the check of a watch left the decision to the owner without concluding anything; null when it did conclude. */
@StringRes
internal fun watchCheckInconclusive(review: PrivacyReviewRecord): Int? = when (review.fallbackCause) {
    in PRIVACY_REVIEW_FAILURES -> R.string.privacy_watch_check_incomplete
    "low_confidence" -> R.string.privacy_watch_check_unsure
    else -> null
}

/** The same reading from a list row, which says whether a review is stored without carrying it. */
internal fun privacyWatchDecision(summary: PrivacySubscriptionApprovalSummary): PrivacyWatchDecision =
    privacyWatchDecision(summary.status, summary.resolvedBy, summary.reviewed)

/**
 * The outcome line's words and tone. Green when the watch may run, amber when it waits on the
 * owner or was refused, grey once it lapsed or when the status cannot be read.
 */
internal fun privacyWatchDecisionDisplay(decision: PrivacyWatchDecision): PrivacyOutcomeDisplay = when (decision) {
    PrivacyWatchDecision.POLICY_ALLOWED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Allowed by your privacy policy")
    PrivacyWatchDecision.POLICY_ASKED -> PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Your privacy policy asks you")
    PrivacyWatchDecision.POLICY_REFUSED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Refused by your privacy policy")
    PrivacyWatchDecision.OWNER_APPROVED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "You approved")
    PrivacyWatchDecision.OWNER_DECLINED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "You declined")
    PrivacyWatchDecision.HOOK_APPROVED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Approved by the approval service")
    PrivacyWatchDecision.HOOK_DECLINED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Denied by the approval service")
    PrivacyWatchDecision.APPROVED -> PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Approved")
    PrivacyWatchDecision.NOT_ALLOWED -> PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Not allowed")
    PrivacyWatchDecision.WAITING -> PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Waiting for you")
    PrivacyWatchDecision.EXPIRED -> PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Expired without a decision")
    PrivacyWatchDecision.UNKNOWN -> PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Status not recognised")
}

/**
 * The sentence beneath the outcome when the outcome alone does not explain itself: a status this
 * app cannot read.
 */
internal fun privacyWatchDecisionNote(decision: PrivacyWatchDecision): String? =
    if (decision == PrivacyWatchDecision.UNKNOWN) "This gateway reported a status this app can't read." else null

/**
 * The request's headline. A revision past the first is the agent asking to change a watch it
 * already has, not asking for a new one.
 */
internal fun privacyWatchRequestTitle(integration: PrivacyExternalAgentIdentity, revision: Int): String {
    val name = externalAgentNarrativeName(integration)
    return if (revision > 1) "$name asked to change a watch" else "$name asked for a watch"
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
                privacyWatchRequestTitle(detail.integration, detail.revision),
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
        val decision = privacyWatchDecision(detail)
        PrivacyChip(privacyWatchDecisionDisplay(decision))
        privacyWatchDecisionNote(decision)?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
        }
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
        watchCheckInconclusive(review)?.let {
            Text(stringResource(it), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        }
        // A check that could not run has no words of a reviewer to quote.
        review.rationale.trim().takeIf { it.isNotEmpty() && review.fallbackCause !in PRIVACY_REVIEW_FAILURES }?.let {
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
