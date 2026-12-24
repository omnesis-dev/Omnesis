// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.components.SyncProgressIndicator
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.designsystem.theme.pill
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.common.PushHealthBanner
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.inlineRefreshErrorText
import dev.omnesis.android.ui.common.isReloading
import dev.omnesis.android.ui.sources.add.AttentionNames
import dev.omnesis.android.ui.sources.add.SignInAgainViewModel
import dev.omnesis.android.ui.sources.add.SourceAttentionHost

@Composable
fun SourcesScreen(
    connection: ConnectionState,
    onOpenMenu: () -> Unit,
    onOpenSource: (String) -> Unit,
    onOpenSettings: () -> Unit = {},
    onAddSource: () -> Unit = {},
    /** Another screen changed the sources; [onChangeSeen] is called once they are read again. */
    hasChanged: Boolean = false,
    onChangeSeen: () -> Unit = {},
    vm: SourcesViewModel = hiltViewModel(),
    signInAgain: SignInAgainViewModel = hiltViewModel(),
) {
    LaunchedEffect(hasChanged) {
        if (hasChanged) {
            vm.refresh()
            onChangeSeen()
        }
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val pushHealth by vm.pushHealth.collectAsStateWithLifecycle()
    SourcesContent(
        state = state,
        connection = connection,
        onOpenMenu = onOpenMenu,
        onRetry = vm::load,
        onRefresh = vm::refresh,
        onOpenSource = onOpenSource,
        onOpenSettings = onOpenSettings,
        onAddSource = onAddSource,
        attentionSection = { content ->
            val names = AttentionNames(content.sources.associate { it.sourceId to it.label }, content.deviceNames)
            SourceAttentionHost(content.attention, names, signInAgain, onChange = vm::refresh)
        },
        deliveryBanner = {
            PushHealthBanner(
                snapshot = pushHealth.snapshot,
                retryPhase = pushHealth.retryPhase,
                labelForSourceId = vm::sourceLabel,
                unitLabelForSourceId = vm::sourceUnitLabel,
                onRetry = vm::retryDelivery,
                onDiscardUndelivered = vm::discardUndelivered,
                modifier = Modifier.padding(horizontal = OmSpacing.lg).padding(top = OmSpacing.md),
            )
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SourcesContent(
    state: Loadable<SourcesContent>,
    connection: ConnectionState,
    onOpenMenu: () -> Unit,
    onRetry: () -> Unit,
    onRefresh: () -> Unit = onRetry,
    onOpenSource: (String) -> Unit,
    onOpenSettings: () -> Unit = {},
    onAddSource: () -> Unit = {},
    /** What waits for the person among the sources shown. */
    attentionSection: @Composable (SourcesContent) -> Unit = {},
    /**
     * Delivery health for this phone's own sources. A slot rather than a set of
     * fields, so this screen carries no knowledge of what "undelivered" means.
     */
    deliveryBanner: @Composable () -> Unit = {},
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onOpenMenu) {
                        Icon(Icons.Outlined.Menu, contentDescription = "Menu", tint = c.accent)
                    }
                },
                title = {
                    Text(
                        "Sources",
                        style = MaterialTheme.typography.titleMedium,
                        color = c.textPrimary,
                    )
                },
                actions = {
                    IconButton(onClick = onAddSource) {
                        Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.add_source_title), tint = c.accent)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    navigationIconContentColor = c.accent,
                    titleContentColor = c.textPrimary,
                ),
            )
        },
    ) { padding ->
        when (state) {
            Loadable.Loading -> LoadingView(Modifier.padding(padding), style = LoadingStyle.Cards)
            is Loadable.Error -> GatewayErrorView(
                context = "load sources",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = Modifier.padding(padding),
            )
            is Loadable.Content -> {
                val content = state.value
                if (content.sources.isEmpty() && content.removals.isEmpty()) {
                    SourcesEmptyState(onAddSource = onAddSource, onRefresh = onRetry, modifier = Modifier.padding(padding))
                } else {
                    PullToRefresh(
                        refreshing = state.isReloading,
                        onRefresh = onRefresh,
                        modifier = Modifier.padding(padding),
                    ) {
                    LazyColumn(
                        Modifier
                            .fillMaxSize()
                            .background(c.bgPrimary),
                    ) {
                        item {
                            OverviewHero(
                                content.overview,
                                Modifier.padding(start = OmSpacing.lg, end = OmSpacing.lg, top = OmSpacing.sm),
                            )
                        }
                        item { attentionSection(content) }
                        item { deliveryBanner() }
                        content.refreshError?.let { err ->
                            item {
                                InlineRefreshBanner(
                                    inlineRefreshErrorText(err),
                                    Modifier.padding(horizontal = OmSpacing.lg).padding(top = OmSpacing.sm),
                                )
                            }
                        }
                        item { Spacer(Modifier.height(OmSpacing.sm)) }
                        itemsIndexed(content.sources, key = { _, row -> row.sourceId }) { i, row ->
                            SourceRow(
                                row,
                                onClick = { onOpenSource(row.sourceId) },
                            )
                            if (i < content.sources.lastIndex || content.removals.isNotEmpty()) RowHairline()
                        }
                        itemsIndexed(content.removals, key = { _, row -> "removing:${row.sourceId}" }) { i, row ->
                            RemovingSourceRow(row)
                            if (i < content.removals.lastIndex) RowHairline()
                        }
                        item { Spacer(Modifier.height(OmSpacing.lg)) }
                    }
                    }
                }
            }
        }
    }
}

/** From where a row's text starts to where it ends. */
@Composable
private fun RowHairline() = HorizontalDivider(
    color = OmTheme.colors.borderLight,
    modifier = Modifier.padding(start = OmSpacing.lg + ROW_ICON + OmSpacing.md, end = OmSpacing.lg),
)

private val ROW_ICON = 32.dp

/** One source in the list: its icon, its name, and under them whatever [content] says about it. */
@Composable
private fun SourceRowLayout(icon: SourceIconModel, label: String, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Row(
    modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
    horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
) {
    SourceIcon(icon, size = ROW_ICON, modifier = Modifier.padding(top = 2.dp))
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = OmTheme.colors.textPrimary)
        content()
    }
}

/** A source that is going away, once its data is deleted. */
@Composable
private fun RemovingSourceRow(row: SourceRemovalUi) {
    val c = OmTheme.colors
    SourceRowLayout(row.icon, row.label, Modifier.alpha(0.75f).semantics(mergeDescendants = true) {}) {
        StatusLine(stringResource(R.string.source_detail_removing), c.textSecondary)
        Text(stringResource(R.string.source_detail_removing_hint), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    }
}

/** Borderless overview block (iOS `OverviewCard`): indexing pill, stat grid, embedding model. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OverviewHero(overview: SourcesOverview, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    val state = indexingState(overview)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        // Indexing pill row
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(state.color))
            Spacer(Modifier.width(8.dp))
            Text(
                state.word,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = 0.5.sp,
                color = state.color,
            )
            if (state.percent != null) {
                Spacer(Modifier.width(8.dp))
                Text(
                    "${state.percent}%",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = c.warning,
                )
            }
        }

        // Stats grid — leading aligned, fixed 16dp gaps
        FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            StatCell(value = formatCount(overview.sourceCount), label = "sources")
            overview.totalDocs?.let { StatCell(value = formatCount(it), label = "docs") }
            overview.totalChunks?.let { StatCell(value = formatCount(it), label = "chunks") }
            val showDisk = (overview.diskBytes ?: 0L) > 0L
            if (showDisk) overview.diskSize?.let { StatCell(value = it, label = "on disk") }
        }

        // Embedding model row
        overview.embeddingModel?.let { model ->
            FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                Text(
                    "EMBEDDING MODEL",
                    Modifier.align(Alignment.CenterVertically),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.5.sp,
                    color = c.textMuted,
                )
                Text(
                    model,
                    Modifier.align(Alignment.CenterVertically),
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    color = c.textSecondary,
                )
            }
        }
    }
}

@Composable
private fun StatCell(value: String, label: String) {
    val c = OmTheme.colors
    Column(horizontalAlignment = Alignment.Start) {
        Text(
            value,
            fontSize = 16.sp,
            fontWeight = FontWeight.SemiBold,
            color = c.textPrimary,
            style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"),
        )
        Text(label, fontSize = 10.sp, color = c.textMuted, letterSpacing = 0.3.sp)
    }
}

@Composable
private fun SourceRow(row: SourceRowUi, onClick: () -> Unit) {
    val (status, color) = sourceRowStatus(row)
    SourceRowLayout(row.icon, row.label, Modifier.clickable(role = Role.Button, onClick = onClick)) {
        row.account?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary) }
        StatusLine(status, color)
        if (row.syncState == "syncing" && row.hasProgress()) {
            SyncProgressIndicator(
                label = row.progressMessage,
                processed = row.progressDone ?: 0,
                total = row.progressTotal,
                fraction = row.progressPercent?.let { (it / 100.0).toFloat() },
                dense = true,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

/** Whether the running sync has said anything a progress bar can show. */
internal fun SourceRowUi.hasProgress(): Boolean =
    progressPercent != null || progressDone != null || progressMessage != null

/** Warning-tinted label shown when cached rows are served after a failed refresh. */
@Composable
private fun InlineRefreshBanner(message: String, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(Icons.Filled.Warning, contentDescription = null, tint = c.warning, modifier = Modifier.size(14.dp).padding(top = 1.dp))
        Text(message, fontSize = 13.sp, color = c.warning)
    }
}

@Composable
private fun SourcesEmptyState(onAddSource: () -> Unit, onRefresh: () -> Unit, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Column(
        modifier.fillMaxSize().padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.GridView, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(48.dp))
        Text("No sources yet", style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
        Text(
            stringResource(R.string.add_source_empty_body),
            style = MaterialTheme.typography.bodySmall,
            color = c.textSecondary,
            textAlign = TextAlign.Center,
        )
        FilledTonalButton(
            onClick = onAddSource,
            colors = ButtonDefaults.filledTonalButtonColors(
                containerColor = c.accent.copy(alpha = 0.15f),
                contentColor = c.accent,
            ),
        ) {
            Text(stringResource(R.string.add_source_title))
        }
        TextButton(onClick = onRefresh) { Text("Refresh", color = c.textSecondary) }
    }
}

// MARK: - State derivation

private data class IndexingPillState(val word: String, val color: androidx.compose.ui.graphics.Color, val percent: Int?)

@Composable
private fun indexingState(overview: SourcesOverview): IndexingPillState {
    val c = OmTheme.colors
    val total = overview.totalDocs ?: 0
    // A document is "done" once the indexer has reached a terminal state for it:
    // indexed, or terminally errored (an un-embeddable/unreachable doc). Folding
    // the errored docs into completion lets the pill reach 100% / UP TO DATE once
    // the indexer has caught up, instead of stalling under it forever on the
    // handful it can never embed.
    val done = (overview.totalIndexed ?: 0) + (overview.totalIndexErrors ?: 0)
    return when {
        !overview.enabled || overview.indexLabel == "Indexer off" ->
            IndexingPillState("INDEXER OFF", c.textMuted, null)
        total > 0 && done >= total ->
            IndexingPillState("UP TO DATE", c.success, null)
        else -> {
            val pct = if (total > 0) ((done.toDouble() / total) * 100).toInt().coerceIn(0, 100) else 0
            IndexingPillState("INDEXING", c.warning, pct)
        }
    }
}

// MARK: - Previews

private fun sampleContent() = SourcesContent(
    overview = SourcesOverview(
        sourceCount = 5, totalDocs = 165_100, totalChunks = 426_100, diskSize = "4 GB",
        embeddingModel = "nomic-embed-text-v1.5.Q8_0.gguf", indexLabel = "Indexing",
        enabled = true, totalIndexed = 163_500, diskBytes = 4_000_000_000L,
    ),
    sources = listOf(
        SourceRowUi(
            sourceId = "gmail:user@example.com", label = "Gmail", account = "user@example.com",
            icon = SourceIconModel(fallbackInitial = "G"), syncState = "syncing", percentIndexed = 100.0,
            progressPercent = 50.0, progressMessage = "Fetching messages", progressDone = 6, progressTotal = 12,
        ),
        SourceRowUi(
            sourceId = "apple-notes:user@example.com", label = "Apple Notes", account = "user@example.com",
            icon = SourceIconModel(fallbackInitial = "N"), syncState = "synced", percentIndexed = 98.0,
        ),
        SourceRowUi(
            sourceId = "whatsapp-messages:+15550100000", label = "WhatsApp", account = "+15550100000",
            icon = SourceIconModel(fallbackInitial = "W"), syncState = "error",
            worstNotice = NoticeUi(NoticeSeverity.ERROR, "The last sync failed"),
        ),
        SourceRowUi(
            sourceId = "strava:1234567", label = "Strava", account = "1234567",
            icon = SourceIconModel(fallbackInitial = "S"), syncState = "idle", paused = true,
        ),
    ),
)

private val previewConn = ConnectionState.Connected("d", "GW", listOf("read"))

@Preview(name = "Sources · populated · dark")
@Composable
private fun SourcesPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        SourcesContent(
            state = Loadable.Content(sampleContent()),
            connection = previewConn,
            onOpenMenu = {}, onRetry = {}, onOpenSource = {},
        )
    }
}

@Preview(name = "Sources · populated · light")
@Composable
private fun SourcesPreviewLight() {
    OmnesisTheme(darkTheme = false) {
        SourcesContent(
            state = Loadable.Content(sampleContent()),
            connection = previewConn,
            onOpenMenu = {}, onRetry = {}, onOpenSource = {},
        )
    }
}

@Preview(name = "Sources · empty · dark")
@Composable
private fun SourcesEmptyPreview() {
    OmnesisTheme(darkTheme = true) {
        SourcesContent(
            state = Loadable.Content(SourcesContent(sampleContent().overview.copy(sourceCount = 0), emptyList())),
            connection = previewConn,
            onOpenMenu = {}, onRetry = {}, onOpenSource = {},
        )
    }
}

@Preview(name = "Sources · first-load error · dark")
@Composable
private fun SourcesErrorPreview() {
    OmnesisTheme(darkTheme = true) {
        SourcesContent(
            state = Loadable.Error(dev.omnesis.android.transport.GatewayException.Network(Exception("offline"))),
            connection = previewConn,
            onOpenMenu = {}, onRetry = {}, onOpenSource = {},
        )
    }
}
