// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.classifyGatewayError

/**
 * What was asked for, what the agent will do when the watch fires, how often that should be, and
 * every decision since the request.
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
    Column(
        modifier.fillMaxSize().background(c.bgPrimary).verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        SectionHeading(stringResource(R.string.watch_compile_asked_heading).uppercase())
        page.request?.let { LabelledText(stringResource(R.string.watch_request), it) }
        page.disclosure?.interpretation?.takeIf { it.isNotBlank() && it != page.request }?.let {
            LabelledText(stringResource(R.string.watch_read_as), it)
        }
        if (page.compileRunId != null) {
            TextButton(onClick = onOpenCompile, modifier = Modifier.offset(x = -OmSpacing.md).testTag("watch-open-compile")) {
                Text(stringResource(R.string.watch_see_transcript))
            }
        }
        page.disclosure?.let { disclosure ->
            SectionHeading(stringResource(R.string.watch_instructions).uppercase())
            SelectionContainer {
                Text(
                    ui.instructions?.instructions ?: disclosure.instruction?.takeIf { it.isNotBlank() }
                        ?: stringResource(R.string.watch_no_instructions),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                )
            }
            ui.instructions?.prefer?.let {
                Text(it.text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
        }
        resources.watchFiringEstimateText(page.delivery?.firingEstimate)?.let {
            SectionHeading(stringResource(R.string.watch_how_often).uppercase())
            Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        }
        SectionHeading(stringResource(R.string.watch_decisions).uppercase())
        val activity = (ui.activity as? Loadable.Content)?.value.orEmpty()
        resources.watchDecisionEntries(page, activity).forEach { entry ->
            Column {
                Text(entry.sentence, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
                entry.at?.let {
                    Text(TimeFormat.dateTime(it), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                }
            }
        }
        when (ui.activity) {
            Loadable.Loading -> LoadingRows(style = LoadingStyle.Detail)
            is Loadable.Error -> Text(
                stringResource(R.string.watch_history_unreadable),
                style = MaterialTheme.typography.bodySmall,
                color = c.warning,
            )
            is Loadable.Content -> Unit
        }
    }
}

@Composable
private fun LabelledText(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.labelSmall, color = OmTheme.colors.textSecondary)
        SelectionContainer {
            Text(value, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary)
        }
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
    LazyColumn(
        modifier = surface,
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        item("head") { CompileRecordHead(record) }
        if (record.refusals.isNotEmpty()) {
            item("why") {
                Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                    SectionHeading(stringResource(R.string.watch_compile_why_heading).uppercase())
                    record.refusals.forEach { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary) }
                }
            }
        }
        item("transcript-head") {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                SectionHeading(stringResource(R.string.watch_transcript).uppercase())
                if (record.attempts.isEmpty()) {
                    Text(
                        stringResource(R.string.watch_transcript_none),
                        style = MaterialTheme.typography.bodyMedium,
                        color = c.textSecondary,
                    )
                } else if (record.attempts.size > 1) {
                    AttemptMenu(record.attempts, ui.attempt, onOpenAttempt)
                }
            }
        }
        if (record.attempts.isNotEmpty()) {
            when (val entries = ui.entries) {
                Loadable.Loading -> item("transcript-loading") { LoadingRows(style = LoadingStyle.Detail) }
                is Loadable.Error -> item("transcript-error") {
                    Text(
                        classifyGatewayError(entries.throwable),
                        style = MaterialTheme.typography.bodySmall,
                        color = c.textSecondary,
                    )
                }
                is Loadable.Content -> items(entries.value, key = { "entry:${it.seq}" }) { CompileEntryRow(it) }
            }
        }
    }
}

@Composable
private fun CompileRecordHead(record: WatchCompileRecord) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Text(
            record.request ?: stringResource(R.string.watch_compile_untitled),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        Text(
            LocalContext.current.resources.watchCompileOutcome(record),
            style = MaterialTheme.typography.bodyMedium,
            color = if (record.status == "failed") c.warning else c.textSecondary,
        )
        listOfNotNull(
            record.model?.let { stringResource(R.string.watch_compile_model, it) },
            record.startedAt?.let { TimeFormat.dateTime(it) },
        ).forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
    }
}

@Composable
private fun AttemptMenu(attempts: List<WatchCompileRecord.Attempt>, selected: String?, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    @Composable
    fun label(index: Int): String =
        stringResource(R.string.watch_attempt, (attempts.getOrNull(index)?.attempt ?: (index + 1)).toString())
    Box(Modifier.fillMaxWidth()) {
        OutlinedButton(onClick = { open = true }) {
            Text(label(attempts.indexOfFirst { it.fileName == selected }.coerceAtLeast(0)))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            attempts.forEachIndexed { index, attempt ->
                DropdownMenuItem(text = { Text(label(index)) }, onClick = { open = false; onSelect(attempt.fileName) })
            }
        }
    }
}
