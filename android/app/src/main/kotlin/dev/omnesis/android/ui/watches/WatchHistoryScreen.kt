// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.classifyGatewayError

/**
 * What the agent does when the watch fires, what was asked for, how often that should be, and every
 * decision since the request.
 */
@Composable
internal fun WatchHistoryContent(
    page: WatchPage,
    ui: WatchHistoryUi,
    onOpenCompile: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val instructions = page.disclosure?.let { disclosure ->
        ui.instructions?.instructions ?: disclosure.instruction?.takeIf { it.isNotBlank() } ?: stringResource(R.string.watch_no_instructions)
    }
    val unreadable = stringResource(R.string.watch_history_unreadable)
    val transcript = stringResource(R.string.watch_transcript_title)
    val decisions = resources.watchDecisionEntries(page, (ui.activity as? Loadable.Content)?.value.orEmpty())
    GroupedPage(modifier) {
        instructions?.let { text ->
            RowGroup(header = stringResource(R.string.watch_instructions)) {
                row {
                    GroupedContent {
                        SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary) }
                        ui.instructions?.prefer?.let { Text(it.text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
                    }
                }
            }
        }
        RowGroup(header = stringResource(R.string.watch_compile_asked_heading)) {
            page.request?.let { row { LabelledText(stringResource(R.string.watch_request), it) } }
            page.disclosure?.interpretation?.takeIf { it.isNotBlank() && it != page.request }?.let {
                row { LabelledText(stringResource(R.string.watch_read_as), it) }
            }
            if (page.compileRunId != null) link(transcript, modifier = Modifier.testTag("watch-open-compile"), onClick = onOpenCompile)
        }
        resources.watchFiringEstimateText(page.delivery?.firingEstimate)?.let { estimate ->
            RowGroup(header = stringResource(R.string.watch_how_often)) {
                row { GroupedContent { Text(estimate, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary) } }
            }
        }
        RowGroup(header = stringResource(R.string.watch_decisions)) {
            decisions.forEach { entry -> row { GroupedRow(entry.sentence, entry.at?.let(TimeFormat::dateTime)) } }
            when (ui.activity) {
                Loadable.Loading -> row { GroupedContent { LoadingRows(style = LoadingStyle.Detail) } }
                is Loadable.Error -> outcome(unreadable, failed = true)
                is Loadable.Content -> Unit
            }
        }
    }
}

@Composable
private fun LabelledText(label: String, value: String) = GroupedContent {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
        SelectionContainer { Text(value, style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary) }
    }
}

/**
 * The compile that made an installed watch: what was asked, how it ended, and the compiler's own
 * words, one attempt at a time.
 */
@Composable
internal fun WatchCompileRecordContent(
    ui: WatchCompileUi,
    onRetry: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onOpenAttempt: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val surface = modifier.fillMaxSize().background(c.bgPrimary)
    val record = when (val loaded = ui.record) {
        Loadable.Loading -> return LoadingView(surface, style = LoadingStyle.Detail)
        is Loadable.Error -> return GatewayErrorView(
            context = "this compile", error = loaded.throwable, onRetry = onRetry, onOpenSettings = onOpenSettings,
            modifier = surface,
        )
        is Loadable.Content -> loaded.value
    }
    GroupedPage(modifier) {
        PageHeader(record.request ?: stringResource(R.string.watch_compile_untitled)) {
            StatusLine(
                LocalContext.current.resources.watchCompileOutcome(record),
                when (record.status) {
                    "completed" -> c.success
                    "failed" -> c.warning
                    else -> c.textSecondary
                },
            )
            record.startedAt?.let { Text(TimeFormat.dateTime(it), style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
        }
        if (record.refusals.isNotEmpty()) {
            RowGroup(header = stringResource(R.string.watch_compile_why_heading)) {
                record.refusals.forEach { reason ->
                    row { GroupedContent { Text(reason, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary) } }
                }
            }
        }
        if (record.attempts.size > 1) RowGroup { row { AttemptRow(record.attempts, ui.attempt, onOpenAttempt) } }
        CompileTranscriptGroup(record, ui)
    }
}

@Composable
private fun CompileTranscriptGroup(record: WatchCompileRecord, ui: WatchCompileUi) {
    val none = stringResource(R.string.watch_transcript_none)
    RowGroup(
        header = stringResource(R.string.watch_transcript),
        footer = record.model?.let { stringResource(R.string.watch_compile_model, it) },
    ) {
        if (record.attempts.isEmpty()) {
            row { GroupedContent { Text(none, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary) } }
            return@RowGroup
        }
        when (val entries = ui.entries) {
            Loadable.Loading -> row { GroupedContent { LoadingRows(style = LoadingStyle.Detail) } }
            is Loadable.Error -> outcome(classifyGatewayError(entries.throwable), failed = true)
            is Loadable.Content -> entries.value.forEach { entry -> row { CompileEntryRow(entry) } }
        }
    }
}

/** Which attempt's transcript is shown, chosen from a menu on its own row. */
@Composable
private fun AttemptRow(attempts: List<WatchCompileRecord.Attempt>, selected: String?, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    @Composable
    fun label(index: Int): String =
        stringResource(R.string.watch_attempt, (attempts.getOrNull(index)?.attempt ?: (index + 1)).toString())
    Box {
        GroupedRow(
            label(attempts.indexOfFirst { it.fileName == selected }.coerceAtLeast(0)),
            trailing = { Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = OmTheme.colors.textMuted) },
            onClick = { open = true },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            attempts.forEachIndexed { index, attempt ->
                DropdownMenuItem(text = { Text(label(index)) }, onClick = { open = false; onSelect(attempt.fileName) })
            }
        }
    }
}
