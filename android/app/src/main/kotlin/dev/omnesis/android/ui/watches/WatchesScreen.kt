// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.EmptyView
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.countedHeading
import java.time.Instant
import kotlinx.coroutines.delay

/**
 * What this phone's Omnesis is watching for, and what it has fired.
 *
 * The runtime's own surface, which is not the same thing as the records next
 * door under Privacy: a record is the agreement with an integration — who
 * asked, what they were told, what they may be sent. A watch is the thing that
 * actually runs. An operator asking "is it working?" is asking about this one.
 *
 * Nothing here writes a watch: one is made by asking for it in conversation or
 * at a terminal. What the owner does with a watch once it exists is on its own
 * page, away from a list where it is easy to do by accident.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WatchesScreen(
    onOpenMenu: () -> Unit,
    onOpenWatch: (String) -> Unit,
    onOpenApproval: (String) -> Unit = {},
    onOpenCompiling: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    vm: WatchesViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(vm, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.pollWhileCompiling() }
    }
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(stringResource(R.string.watches_title)) },
                navigationIcon = {
                    IconButton(onClick = onOpenMenu) {
                        Icon(Icons.Outlined.Menu, contentDescription = stringResource(R.string.notes_open_menu))
                    }
                },
            )
        },
    ) { padding ->
        WatchesContent(
            state = state,
            onOpenWatch = onOpenWatch,
            onOpenApproval = onOpenApproval,
            onOpenCompiling = onOpenCompiling,
            onRetry = vm::reload,
            onOpenSettings = onOpenSettings,
            onOpenModels = onOpenModels,
            onRestampAll = vm::restampAll,
            modifier = Modifier.padding(padding),
        )
    }
}

/**
 * The list, taking its data as arguments.
 *
 * Split from the screen so a preview or a screenshot test can render every
 * state — loading, failed, empty, populated — without a session, a gateway or
 * a paired device.
 *
 * It paints its own background rather than inheriting the scaffold's. Those
 * callers have no scaffold, so text coloured for the current theme would land
 * on the platform's default white surface — which in dark mode is light grey
 * on white, i.e. a screenshot that shows nothing wrong while showing nothing.
 */
@Composable
fun WatchesContent(
    state: WatchesUiState,
    onOpenWatch: (String) -> Unit,
    onRetry: () -> Unit,
    onOpenApproval: (String) -> Unit = {},
    onOpenCompiling: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    onRestampAll: () -> Unit = {},
    modifier: Modifier = Modifier,
    /** The moment a compiling row counts from; the screen ticks it, a screenshot fixes it. */
    now: Long? = null,
) {
    val surface = modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)
    // Hoisted out of the list below: a `LazyListScope` lambda is not composable,
    // and the join is a property of the whole list rather than of any row.
    val sections = remember(state.watches, state.pendingApprovals, state.requests, state.dismissedRequests) { state.sections }
    val clock = now ?: compilingClock(sections.compiling.isNotEmpty())
    var compilerNoticeClosed by rememberSaveable { mutableStateOf(false) }
    val compilerMissing = state.compilerMissing && !compilerNoticeClosed
    when {
        state.loading -> LoadingView(surface, style = LoadingStyle.Cards)
        state.error != null -> GatewayErrorView(
            context = "watches",
            error = state.error,
            onRetry = onRetry,
            onOpenSettings = onOpenSettings,
            modifier = surface,
        )
        sections.isEmpty && !compilerMissing -> EmptyView(
            // Named as something to do rather than as an absence: this screen
            // cannot create one, so an empty state that only said "none" would
            // leave the reader with nowhere to go.
            message = stringResource(R.string.watches_empty),
            modifier = surface,
        )
        else -> GroupedPage(modifier) {
            if (compilerMissing) WatchCompilerMissingNotice(onOpenModels) { compilerNoticeClosed = true }
            if (sections.driftedCount > 0 || state.restamp != WatchesRestampUi()) {
                WatchesDriftNotice(sections.driftedCount, state.restamp, onRestampAll)
            }
            WatchesGroup(R.string.watches_section_needs_approval, sections.needsApproval) { entry ->
                when (entry) {
                    is WatchListEntry.Request -> WatchRequestRow(entry.approval, clock) { onOpenApproval(entry.approval.id) }
                    is WatchListEntry.Watch -> WatchRow(entry.watch, entry.waiting) { onOpenWatch(entry.watch.id) }
                }
            }
            WatchesGroup(R.string.watches_section_compiling, sections.compiling) { request ->
                WatchCompilingRow(request, clock) { onOpenCompiling(request.watchId ?: request.id) }
            }
            if (sections.isEmpty) {
                Text(
                    stringResource(R.string.watches_empty),
                    style = MaterialTheme.typography.bodyMedium,
                    color = OmTheme.colors.textSecondary,
                    modifier = Modifier.padding(horizontal = OmSpacing.xs),
                )
            }
            WatchesGroup(R.string.watches_section_yours, sections.watches) { watch -> WatchRow(watch) { onOpenWatch(watch.id) } }
            WatchesGroup(R.string.watch_compile_refused, sections.notCompiled) { request ->
                WatchNotCompiledRow(request) { onOpenCompiling(request.watchId ?: request.id) }
            }
            WatchesGroup(R.string.watches_past, sections.past) { watch -> WatchRow(watch) { onOpenWatch(watch.id) } }
        }
    }
}

@Composable
private fun <T> WatchesGroup(@StringRes title: Int, items: List<T>, item: @Composable (T) -> Unit) {
    RowGroup(header = countedHeading(stringResource(title), items.size)) { items.forEach { row { item(it) } } }
}

/**
 * Now, ticking once a second while a request compiles so its row can say for how long, and
 * still in a screenshot, which must never wait on a clock.
 */
@Composable
private fun compilingClock(ticking: Boolean): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    if (!LocalInspectionMode.current && ticking) {
        LaunchedEffect(Unit) {
            while (true) {
                now = System.currentTimeMillis()
                delay(1_000)
            }
        }
    }
    return now
}

/**
 * Running first, paused next, finished last.
 *
 * Which of these is still doing something is the question a reader brings to
 * the list, and each row states its own status — so order is enough to answer
 * it, and no heading has to.
 *
 * Stable within a rank, so the runtime's own order survives inside each band,
 * and a status this build has not heard of sorts with the finished rather than
 * vanishing.
 */
internal fun orderedWatches(watches: List<WatchRecordDto>): List<WatchRecordDto> =
    watches.sortedBy {
        when (it.status) {
            "active" -> 0
            "paused" -> 1
            else -> 2
        }
    }

/** The subject's own date, named only when it is genuinely a different moment. */
internal fun firingSubjectDate(firing: WatchFiringDto): String? {
    val noticed = firing.noticedAt ?: return null
    val a = runCatching { Instant.parse(noticed) }.getOrNull() ?: return null
    val b = runCatching { Instant.parse(firing.firedAt) }.getOrNull() ?: return null
    if (kotlin.math.abs(a.toEpochMilli() - b.toEpochMilli()) < 60_000) return null
    return TimeFormat.dateTime(b.toEpochMilli())
}

@Composable
internal fun monospace() = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)

/** The back arrow every detail screen in this stack uses. */
@Composable
internal fun BackButton(onBack: () -> Unit) {
    IconButton(onClick = onBack) {
        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.access_action_back))
    }
}
