// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRulePerson
import java.time.Instant

/** What has been said about one candidate pair, by the assistant and by the merge judge. */
data class MergeOpinion(
    val names: Pair<String, String>,
    /** The assistant's verdict and why; null when it has not looked, or the judge's own decision is all there is. */
    val verdict: String?,
    val reason: String?,
    /** The assistant has said all it can on the current evidence and left the pair to the owner. */
    val needsOperator: Boolean,
    val judgement: MergeJudgement?,
)

/** Null when nothing has looked at the pair. */
internal fun mergeOpinion(candidate: MergeCandidate): MergeOpinion? {
    val verdict = candidate.adjudicationVerdict?.takeIf { it.isNotBlank() }
    val reason = candidate.adjudicationReason?.takeIf { it.isNotBlank() }
    val hasNote = verdict != null && reason != null && !stampedByJudge(candidate)
    if (!hasNote && candidate.judgement == null) return null
    return MergeOpinion(
        names = pairName(candidate.resolvedSideA) to pairName(candidate.resolvedSideB),
        verdict = verdict.takeIf { hasNote },
        reason = reason.takeIf { hasNote },
        needsOperator = hasNote && candidate.needsOperator == true,
        judgement = candidate.judgement,
    )
}

/** An acting judge writes its decision into the assistant's fields too; its own card already says it. */
private fun stampedByJudge(candidate: MergeCandidate): Boolean {
    val judgement = candidate.judgement?.takeIf { it.enforced == true } ?: return false
    val judgedAt = judgement.createdAt ?: return false
    val adjudicatedAt = candidate.adjudicatedAt
        ?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return false
    return adjudicatedAt <= judgedAt
}

private fun pairName(side: List<MergeRulePerson>): String =
    side.firstOrNull()?.let { person ->
        person.canonicalName.ifBlank { person.aliases?.firstOrNull()?.alias.orEmpty() }
    }?.ifBlank { null } ?: "?"

@Composable
internal fun MergeOpinionRow(
    opinion: MergeOpinion,
    showPair: Boolean,
    loadDecision: suspend (String) -> MergeDecisionInspection,
) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxWidth().padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        if (showPair) {
            Text(
                opinion.names.toList().joinToString(" · "),
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
            )
        }
        opinion.verdict?.let { verdict ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    stringResource(
                        R.string.merge_assistant_verdict,
                        // A "merge" still listed here was held back for the owner.
                        if (verdict == "merge") stringResource(R.string.merge_verdict_blocked) else verdict,
                    ),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = c.textSecondary,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (opinion.needsOperator) {
                    Text(
                        stringResource(R.string.merge_your_call),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = c.warning,
                        modifier = Modifier
                            .background(c.warning.copy(alpha = 0.14f), RoundedCornerShape(OmRadius.small))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
        opinion.reason?.let { Text(it, fontSize = 12.sp, lineHeight = 17.sp, color = c.textPrimary) }
        opinion.judgement?.let { MergeJudgementCard(it, loadDecision) }
    }
}
