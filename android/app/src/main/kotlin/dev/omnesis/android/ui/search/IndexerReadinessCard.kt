// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.HourglassEmpty
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.IndexerReadiness

/** Why search is running on keywords alone, when it is. */
internal sealed interface IndexerNotice {
    /** The embedding model is still loading; [percent] is null until the gateway reports progress. */
    data class Warming(val percent: Int?, val stage: String?, val message: String?) : IndexerNotice
    data class Failed(val reason: String?) : IndexerNotice

    /** No embedding model serves search yet. [keywordOnly] when keyword indexing is running without one. */
    data class NeedsModel(val keywordOnly: Boolean, val diagnostic: String?) : IndexerNotice
    data class Disabled(val reason: String?) : IndexerNotice
}

private val MISSING_MODEL = Regex("model not found", RegexOption.IGNORE_CASE)
private const val KEYWORD_SUFFIX = "; keyword indexing active"

/** The reason a gateway gives when the owner turned the embedder off, which the title already says. */
private const val ASSIGNMENT_DISABLED = "Embedder assignment disabled"

/** Whether the indexer is on its way up, which is when its state is worth asking for again. */
internal fun IndexerReadiness?.isStarting(): Boolean = this?.status == "spawning" || this?.status == "loading-model"

/** Null when search is whole, and for a gateway that reports no state or one this build does not know. */
internal fun indexerNotice(indexer: IndexerReadiness?): IndexerNotice? {
    if (indexer == null) return null
    val reason = indexer.reason?.takeIf { it.isNotBlank() }
    return when {
        indexer.isStarting() -> IndexerNotice.Warming(
            percent = indexer.progress?.let { (it.coerceIn(0.0, 1.0) * 100).toInt() },
            stage = indexer.stage?.takeIf { it.isNotBlank() },
            message = indexer.message?.takeIf { it.isNotBlank() },
        )
        indexer.status == "failed" -> IndexerNotice.Failed(reason)
        indexer.status == "disabled" -> {
            val keywordOnly = indexer.keywordIndexingActive == true
            if (keywordOnly || (reason != null && MISSING_MODEL.containsMatchIn(reason))) {
                val diagnostic = reason?.removeSuffix(KEYWORD_SUFFIX)
                IndexerNotice.NeedsModel(keywordOnly, diagnostic?.takeIf { it.isNotBlank() && it != ASSIGNMENT_DISABLED })
            } else {
                IndexerNotice.Disabled(reason)
            }
        }
        else -> null
    }
}

/** What search cannot do right now, in one line. A tap says why and what to do about it. */
@Composable
internal fun IndexerReadinessCard(notice: IndexerNotice, startExpanded: Boolean = false, onOpenModels: () -> Unit) {
    val c = OmTheme.colors
    var open by rememberSaveable { mutableStateOf(startExpanded) }
    val tone = when (notice) {
        is IndexerNotice.Warming -> c.warning
        is IndexerNotice.Failed, is IndexerNotice.Disabled -> c.danger
        is IndexerNotice.NeedsModel -> c.accent
    }
    val icon = when (notice) {
        is IndexerNotice.Warming -> Icons.Outlined.HourglassEmpty
        is IndexerNotice.Failed, is IndexerNotice.Disabled -> Icons.Outlined.WarningAmber
        is IndexerNotice.NeedsModel -> Icons.Outlined.Info
    }
    val headline = when (notice) {
        is IndexerNotice.Warming -> R.string.search_indexer_warming
        is IndexerNotice.Failed -> R.string.search_indexer_failed
        is IndexerNotice.NeedsModel -> if (notice.keywordOnly) R.string.search_indexer_keyword else R.string.search_indexer_not_set_up
        is IndexerNotice.Disabled -> R.string.search_indexer_disabled
    }
    val state = stringResource(if (open) R.string.merge_expanded else R.string.merge_collapsed)
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm)
            .clip(RoundedCornerShape(OmRadius.large))
            .background(c.bgSecondary),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = state }
                .testTag("search.indexer")
                .heightIn(min = 48.dp)
                .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            Icon(icon, contentDescription = null, tint = tone, modifier = Modifier.size(20.dp))
            Text(stringResource(headline), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
            Icon(
                Icons.Outlined.KeyboardArrowDown,
                contentDescription = null,
                tint = c.textMuted,
                modifier = Modifier.size(20.dp).rotate(if (open) 180f else 0f),
            )
        }
        if (open) {
            Column(
                Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            ) { NoticeDetails(notice, onOpenModels) }
        }
    }
}

@Composable
private fun NoticeDetails(notice: IndexerNotice, onOpenModels: () -> Unit) {
    val c = OmTheme.colors
    when (notice) {
        is IndexerNotice.Warming -> {
            Explanation(R.string.search_indexer_warming_body)
            notice.percent?.let { percent ->
                LinearProgressIndicator(
                    progress = { percent / 100f },
                    modifier = Modifier.fillMaxWidth(),
                    color = c.accent,
                    trackColor = c.bgTertiary,
                )
            }
            val stage = notice.stage?.let { stageLabel(it) }
            listOfNotNull(stage, notice.percent?.let { "$it%" }, notice.message)
                .takeIf { it.isNotEmpty() }
                ?.let { Text(it.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
        }
        is IndexerNotice.Failed -> {
            Explanation(R.string.search_indexer_failed_hint)
            Reported(notice.reason)
        }
        is IndexerNotice.NeedsModel -> {
            Explanation(R.string.search_indexer_model_body)
            Reported(notice.diagnostic)
            TextButton(onClick = onOpenModels, contentPadding = PaddingValues()) {
                Text(stringResource(R.string.search_indexer_model_action), color = c.accent)
            }
        }
        is IndexerNotice.Disabled -> {
            Explanation(R.string.search_indexer_disabled_body)
            Reported(notice.reason)
        }
    }
}

@Composable
private fun Explanation(text: Int) =
    Text(stringResource(text), style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)

/** What the gateway reported, in its own words. */
@Composable
private fun Reported(text: String?) {
    if (text == null) return
    SelectionContainer {
        Text(text, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = OmTheme.colors.textSecondary)
    }
}

/** A stage this build has no words for is shown as the gateway named it. */
@Composable
private fun stageLabel(stage: String): String = when (stage) {
    "hnsw-backfill" -> stringResource(R.string.search_indexer_stage_index)
    "loading-model" -> stringResource(R.string.search_indexer_stage_model)
    "warmup" -> stringResource(R.string.search_indexer_stage_warmup)
    "initial-cycle" -> stringResource(R.string.search_indexer_stage_initial)
    else -> stage
}
