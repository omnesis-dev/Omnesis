// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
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
                title = { Text(text = state.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { BackButton(onBack) },
            )
        },
    ) { padding ->
        WatchCompilingContent(state, Modifier.padding(padding))
    }
}

/** The page, taking its state as an argument so a screenshot test can render every phase. */
@Composable
fun WatchCompilingContent(state: WatchCompilingUiState, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    val entries = state.entries
    val listState = rememberLazyListState()
    // Newest at the bottom: new entries are followed while the reader is at the bottom, and the
    // list stays put once they scroll up to read something.
    val atBottom by remember { derivedStateOf { !listState.canScrollForward } }
    LaunchedEffect(entries.lastOrNull()?.seq, entries.lastOrNull()?.text?.length) {
        if (atBottom) listState.scrollToItem(Int.MAX_VALUE)
    }
    val running = !state.refused && state.done == null
    LazyColumn(
        modifier = modifier.fillMaxSize().background(c.bgPrimary),
        state = listState,
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        item("head") { CompilingHead(state) }
        state.request?.condition?.takeIf { it.isNotBlank() && it != state.title }?.let { condition ->
            item("asked") {
                Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                    SectionHeading(stringResource(R.string.watch_compile_asked_heading).uppercase())
                    Text(condition, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
                }
            }
        }
        if (state.notCompiled) {
            item("why-head") { SectionHeading(stringResource(R.string.watch_compile_why_heading).uppercase()) }
            item("why") {
                Text(
                    state.request?.whyNotCompiled ?: stringResource(R.string.watch_not_compiled_fallback),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                )
            }
            return@LazyColumn
        }
        item("transcript-head") {
            SectionHeading(
                stringResource(
                    if (state.refused) R.string.watch_compile_transcript_heading_refused else R.string.watch_compile_transcript_heading,
                ).uppercase(),
            )
        }
        when {
            state.mode == CompileTranscriptMode.UNAVAILABLE && entries.isEmpty() -> item("no-transcript") {
                Text(
                    stringResource(
                        if (state.refused) R.string.watch_compile_no_transcript_refused else R.string.watch_compile_no_transcript,
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textSecondary,
                )
            }
            entries.isEmpty() -> item("starting") {
                val queued = state.queuePosition?.let {
                    queuedLine(it, R.string.watch_compile_queued_next, R.string.watch_compile_queued_ahead)
                }
                Working(
                    if (queued != null) {
                        stringResource(queued.text, *queued.args.toTypedArray())
                    } else {
                        stringResource(R.string.watch_compile_starting)
                    },
                )
            }
            else -> {
                if (state.truncated) {
                    item("truncated") {
                        Text(
                            stringResource(R.string.watch_compile_truncated),
                            style = MaterialTheme.typography.labelSmall,
                            color = c.textMuted,
                        )
                    }
                }
                items(entries, key = { "entry:${it.seq}" }) { entry -> CompileEntryRow(entry) }
                if (running) item("working") { Working(stringResource(R.string.watch_compile_working)) }
            }
        }
    }
}

@Composable
private fun CompilingHead(state: WatchCompilingUiState) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(state.title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
        Row(
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (state.refused) {
                WatchChip(stringResource(R.string.watch_compile_refused), c.warning)
            } else {
                WatchChip(stringResource(R.string.watch_compile_status), c.accent)
            }
            state.request?.let { request ->
                Text(
                    stringResource(R.string.watch_compile_asked_by, externalAgentNarrativeName(request.externalAgent)),
                    style = MaterialTheme.typography.labelSmall,
                    color = c.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        state.model?.takeIf { it.isNotBlank() }?.let { model ->
            Text(
                stringResource(R.string.watch_compile_model, model),
                style = MaterialTheme.typography.labelSmall,
                color = c.textMuted,
            )
        }
    }
}

@Composable
internal fun CompileEntryRow(entry: WatchCompileEntryDto) {
    val c = OmTheme.colors
    val tint = if (entry.kind == "error") c.warning else c.textSecondary
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
            Text(
                compileEntryKindLabel(entry.kind)?.let { stringResource(it) } ?: entry.type,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = tint,
                modifier = Modifier.weight(1f),
            )
            entry.at?.let { at ->
                Text(compileEntryTime(at), style = MaterialTheme.typography.labelSmall, color = c.textMuted)
            }
        }
        Text(entry.text, style = MaterialTheme.typography.bodySmall, color = c.textPrimary)
    }
}

@Composable
private fun Working(text: String) {
    val c = OmTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm), verticalAlignment = Alignment.CenterVertically) {
        OmSpinner(Modifier.size(14.dp), color = c.accent, strokeWidth = 2.dp)
        Text(text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    }
}

private val ENTRY_TIME = DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM)

/** The time of day an entry was written: a compile lasts seconds, never days. */
internal fun compileEntryTime(epochMillis: Long, zone: ZoneId = ZoneId.systemDefault()): String =
    ENTRY_TIME.format(Instant.ofEpochMilli(epochMillis).atZone(zone))
