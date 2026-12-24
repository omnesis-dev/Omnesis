// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.ui.common.GroupedContent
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

/** What Omnesis makes of the pair: the assistant's view, or the automatic check's where the assistant has none. */
@StringRes
internal fun MergeOpinion.sentence(): Int = when (verdict) {
    "merge" -> R.string.merge_opinion_same
    "distinct" -> R.string.merge_opinion_different
    null -> when (judgement?.let(::judgementOutcome)) {
        JudgementOutcome.MERGED, JudgementOutcome.WOULD_MERGE, JudgementOutcome.MERGE_HELD -> R.string.merge_opinion_same
        JudgementOutcome.DISMISSED, JudgementOutcome.WOULD_DISMISS, JudgementOutcome.DISTINCT_HELD -> R.string.merge_opinion_different
        else -> R.string.merge_opinion_unsure
    }
    else -> if (needsOperator) R.string.merge_opinion_yours else R.string.merge_opinion_unsure
}

/**
 * How to tell a person from others of the same name, strongest first: addresses and numbers, then other names. An app's
 * internal identifier says nothing to a reader, so it only stands in where there is nothing else.
 */
internal fun mergeIdentifiers(person: MergeRulePerson): List<String> {
    val rank = mapOf("email" to 0, "phone" to 1, "name" to 3)
    val aliases = person.aliases.orEmpty()
        .filter { it.alias.isNotBlank() && it.alias != person.canonicalName }
        .sortedWith(compareBy({ rank[it.aliasType] ?: 2 }, { it.alias }))
    val readable = aliases.filter { it.aliasType != "lid" }
    return (if (readable.isEmpty() && person.canonicalName.isBlank()) aliases else readable).map { it.alias }
}

/** What Omnesis makes of a suggested pair, in a sentence. [showPair] is off where the rows above already name both. */
@Composable
internal fun MergeOpinionRow(opinion: MergeOpinion, showPair: Boolean) {
    val c = OmTheme.colors
    GroupedContent {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            if (showPair) {
                Text(
                    stringResource(R.string.merge_pair, opinion.names.first, opinion.names.second),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
            Text(stringResource(opinion.sentence()), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
            opinion.reason?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
        }
    }
}
