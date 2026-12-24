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

/** What Omnesis makes of two people who may be the same. */
enum class MergeStance(@StringRes val sentence: Int) {
    SAME(R.string.merge_opinion_same),
    DIFFERENT(R.string.merge_opinion_different),
    UNSURE(R.string.merge_opinion_yours),
    UNCHECKED(R.string.merge_opinion_unchecked),
}

/**
 * Null when nothing has looked at the pair. The judgement's lane is its answer, and a held or unknown lane settled
 * nothing; its verdict only says whether the model replied. A merge the assistant decided takes the pair out of the
 * pending ones, so one that is still there was refused and settled nothing. An assistant and a judgement that disagree
 * leave the pair unsure. The cases every client agrees on are in `wire-fixtures/merge-suggestions.json`.
 */
internal fun mergeStance(candidate: MergeCandidate): MergeStance? {
    val assistant = when (candidate.adjudicationVerdict) {
        null, "" -> null
        "merge" -> if (candidate.status in setOf("accepted", "denied")) MergeStance.SAME else MergeStance.UNSURE
        "distinct" -> MergeStance.DIFFERENT
        else -> MergeStance.UNSURE
    }
    val check = candidate.judgement?.let {
        when (it.lane) {
            "merge" -> MergeStance.SAME
            "distinct" -> MergeStance.DIFFERENT
            "unavailable" -> MergeStance.UNCHECKED
            else -> MergeStance.UNSURE
        }
    }
    return if (assistant != null && check != null && assistant != check) MergeStance.UNSURE else assistant ?: check
}

/** What has been said about one candidate pair, by the assistant and by the automatic check. */
data class MergeOpinion(
    val names: Pair<String, String>,
    val stance: MergeStance,
    /** Why the assistant thinks so. */
    val reason: String?,
    val judgement: MergeJudgement?,
)

/** Null when nothing has looked at the pair. */
internal fun mergeOpinion(candidate: MergeCandidate): MergeOpinion? = mergeStance(candidate)?.let { stance ->
    MergeOpinion(
        names = pairName(candidate.resolvedSideA) to pairName(candidate.resolvedSideB),
        stance = stance,
        reason = candidate.adjudicationReason?.takeIf { it.isNotBlank() && !stampedByJudge(candidate) },
        judgement = candidate.judgement,
    )
}

/** An acting judge writes its decision into the assistant's fields too, with a reason made of its scores. */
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
            Text(stringResource(opinion.stance.sentence), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
            opinion.reason?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
        }
    }
}
