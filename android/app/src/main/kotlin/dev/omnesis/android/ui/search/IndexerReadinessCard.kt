// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

@Composable
internal fun IndexerReadinessCard(notice: IndexerNotice, onOpenModels: () -> Unit) {
    val c = OmTheme.colors
    val tone = when (notice) {
        is IndexerNotice.Warming -> c.warning
        is IndexerNotice.Failed, is IndexerNotice.Disabled -> c.danger
        is IndexerNotice.NeedsModel -> c.border
    }
    val shape = RoundedCornerShape(OmRadius.medium)
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm)
            .clip(shape)
            .background(c.bgSecondary)
            .border(1.dp, tone, shape)
            .padding(OmSpacing.md)
            .testTag("search.indexer"),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        when (notice) {
            is IndexerNotice.Warming -> {
                NoticeText(R.string.search_indexer_warming_title, R.string.search_indexer_warming_body)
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
                    ?.let { Text(it.joinToString(" · "), fontSize = 12.sp, color = c.textMuted) }
            }
            is IndexerNotice.Failed -> {
                NoticeText(R.string.search_indexer_failed_title, R.string.search_indexer_failed_body)
                Diagnostic(notice.reason)
                Text(
                    stringResource(R.string.search_indexer_failed_hint, "~/.config/omnesis/"),
                    fontSize = 12.sp,
                    color = c.textMuted,
                )
            }
            is IndexerNotice.NeedsModel -> {
                NoticeText(
                    if (notice.keywordOnly) R.string.search_indexer_keyword_title else R.string.search_indexer_model_title,
                    R.string.search_indexer_model_body,
                )
                notice.diagnostic?.let { TechnicalDetails(it) }
                TextButton(onClick = onOpenModels, contentPadding = PaddingValues()) {
                    Text(stringResource(R.string.search_indexer_model_action), color = c.accent)
                }
            }
            is IndexerNotice.Disabled -> {
                NoticeText(R.string.search_indexer_disabled_title, R.string.search_indexer_disabled_body)
                Diagnostic(notice.reason)
            }
        }
    }
}

@Composable
private fun NoticeText(title: Int, body: Int) {
    val c = OmTheme.colors
    Text(stringResource(title), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = c.textPrimary)
    Text(stringResource(body), fontSize = 13.sp, color = c.textSecondary)
}

@Composable
private fun TechnicalDetails(text: String) {
    var open by rememberSaveable { mutableStateOf(false) }
    if (open) {
        Diagnostic(text)
    } else {
        TextButton(onClick = { open = true }, contentPadding = PaddingValues()) {
            Text(stringResource(R.string.search_indexer_details), fontSize = 13.sp, color = OmTheme.colors.textMuted)
        }
    }
}

@Composable
private fun Diagnostic(text: String?) {
    if (text == null) return
    Text(text, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = OmTheme.colors.textMuted)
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
