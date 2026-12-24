// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisColors
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.privacy.PrivacyPolicyDiff.Kind
import dev.omnesis.android.ui.settings.gateway.NoteRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Texts up to this size compare within a frame; longer ones compare off the main thread. */
private const val IMMEDIATE_LIMIT = 8_000

/** The comparison a list shows, and the page of it on screen. */
@Stable
internal class PolicyComparison(immediate: PrivacyPolicyDiff.Page?) {
    var page by mutableIntStateOf(0)
    var result by mutableStateOf(immediate)
}

@Composable
internal fun rememberPolicyComparison(before: String, after: String): PolicyComparison {
    val comparison = remember(before, after) {
        PolicyComparison(
            if (before.length + after.length <= IMMEDIATE_LIMIT) PrivacyPolicyDiff.page(before, after) else null,
        )
    }
    LaunchedEffect(comparison, comparison.page) {
        comparison.result = withContext(Dispatchers.Default) { PrivacyPolicyDiff.page(before, after, comparison.page) }
    }
    return comparison
}

/**
 * What changed between two texts of a policy, line by line: removed lines, added lines and the
 * unchanged ones around them, with the changed characters of a replaced line marked.
 */
internal fun LazyListScope.policyDiff(comparison: PolicyComparison) {
    val result = comparison.result
    if (result == null) {
        item("comparing") { LoadingRows(style = LoadingStyle.Detail, label = stringResource(R.string.policy_diff_comparing)) }
        return
    }
    if (result.added == 0 && result.removed == 0) {
        item("same") { GroupedSection { NoteRow(stringResource(R.string.policy_diff_same)) } }
        return
    }
    item("legend") {
        val c = OmTheme.colors
        val style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
        Row(
            Modifier.padding(horizontal = OmSpacing.xs).padding(bottom = OmSpacing.sm),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            Text(stringResource(R.string.policy_diff_added_count, result.added), style = style, color = c.success)
            Text(stringResource(R.string.policy_diff_removed_count, result.removed), style = style, color = c.danger)
        }
    }
    itemsIndexed(result.rows) { index, row ->
        val top = if (index == 0) OmRadius.large else 0.dp
        val bottom = if (index == result.rows.lastIndex) OmRadius.large else 0.dp
        Box(Modifier.clip(RoundedCornerShape(top, top, bottom, bottom))) { PolicyDiffRow(row) }
    }
    if (result.totalPages > 1) item("pages") { PolicyDiffPages(result) { comparison.page = it } }
}

@Composable
private fun PolicyDiffPages(result: PrivacyPolicyDiff.Page, open: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        TextButton(onClick = { open(result.page - 1) }, enabled = result.page > 0) {
            Text(stringResource(R.string.policy_diff_previous))
        }
        Text(
            stringResource(R.string.policy_diff_page, result.page + 1, result.totalPages),
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary,
        )
        TextButton(onClick = { open(result.page + 1) }, enabled = result.page + 1 < result.totalPages) {
            Text(stringResource(R.string.policy_diff_next))
        }
    }
}

@Composable
private fun PolicyDiffRow(row: PrivacyPolicyDiff.Row) {
    val c = OmTheme.colors
    when (row) {
        is PrivacyPolicyDiff.Row.Omitted -> Text(
            stringResource(R.string.policy_diff_unchanged_count, row.count),
            style = MaterialTheme.typography.bodySmall,
            color = c.textMuted,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().background(c.bgTertiary).padding(vertical = OmSpacing.xs),
        )
        is PrivacyPolicyDiff.Row.Changed -> {
            val line = row.line
            val tint = line.kind.tint(c)
            val spoken = stringResource(
                when (line.kind) {
                    Kind.SAME -> R.string.policy_diff_unchanged
                    Kind.ADD -> R.string.policy_diff_added
                    Kind.REMOVE -> R.string.policy_diff_removed
                },
            )
            val style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(if (line.kind == Kind.SAME) c.bgSecondary else tint.copy(alpha = 0.12f))
                    .padding(horizontal = OmSpacing.lg, vertical = 3.dp)
                    .clearAndSetSemantics { contentDescription = "$spoken: ${line.text}" },
            ) {
                Text(
                    when (line.kind) {
                        Kind.SAME -> " "
                        Kind.ADD -> "+"
                        Kind.REMOVE -> "−"
                    },
                    style = style,
                    color = tint,
                    modifier = Modifier.width(18.dp),
                )
                Text(
                    buildAnnotatedString {
                        line.visibleSpans?.forEach { span ->
                            if (span.kind == Kind.SAME) append(span.value)
                            else withStyle(SpanStyle(background = tint.copy(alpha = 0.35f))) { append(span.value) }
                        } ?: append(line.text)
                    },
                    style = style,
                    color = if (line.kind == Kind.SAME) c.textSecondary else c.textPrimary,
                )
            }
        }
    }
}

private fun Kind.tint(colors: OmnesisColors): Color = when (this) {
    Kind.SAME -> colors.textMuted
    Kind.ADD -> colors.success
    Kind.REMOVE -> colors.danger
}
