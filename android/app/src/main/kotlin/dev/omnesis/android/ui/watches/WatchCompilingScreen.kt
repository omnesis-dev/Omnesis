// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.privacy.externalAgentNarrativeName
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * A connected app's watch request while it compiles, opened from its row in the Watches list. It
 * follows the compiler as it works and, once the compile ends, hands over to what it became:
 * [onSettled] receives the watch request waiting for the owner, or the watch.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WatchCompilingScreen(
    onBack: () -> Unit,
    onOpenApproval: (String) -> Unit,
    onOpenWatch: (String) -> Unit,
    vm: WatchCompilingViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(vm, lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.follow() }
    }
    LaunchedEffect(state.settled) {
        when (val settled = state.settled) {
            is CompileSettlement.Approval -> onOpenApproval(settled.approvalId)
            is CompileSettlement.Watch -> onOpenWatch(settled.watchId)
            else -> Unit
        }
    }
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(stringResource(R.string.watch_compile_untitled)) },
                navigationIcon = { BackButton(onBack) },
            )
        },
    ) { padding ->
        WatchCompilingContent(
            state,
            Modifier.padding(padding),
            onDismissRequest = {
                vm.dismissRequest()
                onBack()
            },
        )
    }
}

/** The page, taking its state as an argument so a screenshot test can render every phase. */
@Composable
fun WatchCompilingContent(state: WatchCompilingUiState, modifier: Modifier = Modifier, onDismissRequest: () -> Unit = {}) {
    val c = OmTheme.colors
    val entries = state.entries
    val scroll = rememberScrollState()
    // New entries are followed while the reader is at the bottom, and the page stays put once they
    // scroll up to read something.
    LaunchedEffect(scroll.maxValue) {
        if (entries.isNotEmpty() && scroll.maxValue - scroll.value < FOLLOW_WITHIN_PX) scroll.scrollTo(scroll.maxValue)
    }
    val dismiss = stringResource(R.string.watches_dismiss)
    GroupedPage(modifier, scroll) {
        PageHeader(state.title, detail = state.request?.condition?.takeIf { it.isNotBlank() && it != state.title }) {
            when {
                state.refused -> StatusLine(stringResource(R.string.watch_compile_refused), c.warning)
                state.done != null -> StatusLine(stringResource(R.string.watch_compile_done), c.success)
                else -> StatusLine(stringResource(R.string.watch_compile_status), c.accent)
            }
            state.request?.let {
                Text(
                    stringResource(R.string.watch_compile_asked_by, externalAgentNarrativeName(it.externalAgent)),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
        if (state.notCompiled) {
            RowGroup(header = stringResource(R.string.watch_compile_why_heading)) {
                row {
                    GroupedContent {
                        Text(
                            state.request?.whyNotCompiled ?: stringResource(R.string.watch_not_compiled_fallback),
                            style = MaterialTheme.typography.bodyLarge,
                            color = c.textPrimary,
                        )
                    }
                }
            }
        }
        if (!state.notCompiled || entries.isNotEmpty()) Transcript(state)
        if (state.notCompiled) RowGroup { action(dismiss, modifier = Modifier.testTag("watches-dismiss"), onClick = onDismissRequest) }
    }
}

@Composable
private fun Transcript(state: WatchCompilingUiState) {
    val running = !state.refused && state.done == null
    val working = stringResource(R.string.watch_compile_working)
    RowGroup(
        header = stringResource(if (state.refused) R.string.watch_compile_transcript_heading_refused else R.string.watch_compile_transcript_heading),
        footer = state.model?.takeIf { it.isNotBlank() }?.let { stringResource(R.string.watch_compile_model, it) },
    ) {
        when {
            state.mode == CompileTranscriptMode.UNAVAILABLE && state.entries.isEmpty() -> {
                row {
                    GroupedContent {
                        Quiet(stringResource(if (state.refused) R.string.watch_compile_no_transcript_refused else R.string.watch_compile_no_transcript))
                    }
                }
                if (running) row { Working(working) }
            }
            state.entries.isEmpty() -> row {
                val queued = state.queuePosition?.let {
                    queuedLine(it, R.string.watch_compile_queued_next, R.string.watch_compile_queued_ahead)
                }
                Working(queued?.let { stringResource(it.text, *it.args.toTypedArray()) } ?: stringResource(R.string.watch_compile_starting))
            }
            else -> {
                if (state.truncated) row { GroupedContent { Quiet(stringResource(R.string.watch_compile_truncated)) } }
                state.entries.forEach { entry -> row { CompileEntryRow(entry) } }
                if (running) row { Working(working) }
            }
        }
    }
}

/** One step of the compiler's transcript: what it is, when, and its words. */
@Composable
internal fun CompileEntryRow(entry: WatchCompileEntryDto) {
    val c = OmTheme.colors
    GroupedContent {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Text(
                compileEntryKindLabel(entry.kind)?.let { stringResource(it) } ?: entry.type,
                style = MaterialTheme.typography.titleSmall,
                color = if (entry.kind == "error") c.danger else c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            entry.at?.let { Text(compileEntryTime(it), style = MaterialTheme.typography.bodySmall, color = c.textMuted) }
        }
        SelectionContainer { Text(entry.text, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
    }
}

@Composable
private fun Quiet(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary)

@Composable
private fun Working(text: String) = GroupedContent {
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
        OmSpinner(Modifier.size(14.dp), color = OmTheme.colors.accent, strokeWidth = 2.dp)
        Quiet(text)
    }
}

/** How near the end of the page a reader counts as following the transcript: about one new step. */
private const val FOLLOW_WITHIN_PX = 600

private val ENTRY_TIME = DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM)

/** The time of day an entry was written: a compile lasts seconds, never days. */
internal fun compileEntryTime(epochMillis: Long, zone: ZoneId = ZoneId.systemDefault()): String =
    ENTRY_TIME.format(Instant.ofEpochMilli(epochMillis).atZone(zone))
