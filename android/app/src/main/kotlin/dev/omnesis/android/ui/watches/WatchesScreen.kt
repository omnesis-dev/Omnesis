// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.designsystem.components.EmptyView
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.TimeFormat
import java.time.Instant
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.testTag
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.ui.privacy.externalAgentNarrativeName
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
                title = { Text("Watches") },
                navigationIcon = {
                    IconButton(onClick = onOpenMenu) {
                        Icon(Icons.Outlined.Menu, contentDescription = "Menu")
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
            onDismissRequest = vm::dismissRequest,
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
    onDismissRequest: (String) -> Unit = {},
    modifier: Modifier = Modifier,
    /** The moment a compiling row counts from; the screen ticks it, a screenshot fixes it. */
    now: Long? = null,
) {
    val surface = modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)
    // Hoisted out of the list below: a `LazyListScope` lambda is not composable,
    // and the join is a property of the whole list rather than of any row.
    val sections = remember(state.watches, state.pendingApprovals, state.requests, state.dismissedRequests) { state.sections }
    val clock = now ?: compilingClock(sections.compiling.isNotEmpty())
    when {
        state.loading -> LoadingView(surface, style = LoadingStyle.Cards)
        state.error != null -> GatewayErrorView(
            context = "watches",
            error = state.error,
            onRetry = onRetry,
            onOpenSettings = onOpenSettings,
            modifier = surface,
        )
        sections.isEmpty && !state.compilerMissing -> EmptyView(
            // Named as something to do rather than as an absence: this screen
            // cannot create one, so an empty state that only said "none" would
            // leave the reader with nowhere to go.
            message = "No watches yet. Ask Omnesis to keep an eye on something.",
            modifier = surface,
        )
        // Side insets match the Privacy feed: rows and dividers share them.
        else -> LazyColumn(
            modifier = surface,
            contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
        ) {
            if (state.compilerMissing) {
                item("compiler-missing") { WatchCompilerMissingNotice(onOpenModels) }
            }
            if (sections.driftedCount > 0 || state.restamp != WatchesRestampUi()) {
                item("drifted") { WatchesDriftNotice(sections.driftedCount, state.restamp, onRestampAll) }
            }
            if (sections.needsApproval.isNotEmpty()) {
                item("needs-approval-head") {
                    SectionHeading(stringResource(R.string.watches_section_needs_approval).uppercase())
                }
                items(sections.needsApproval, key = { it.key }) { entry ->
                    when (entry) {
                        is WatchListEntry.Request -> WatchRequestRow(entry.approval) { onOpenApproval(entry.approval.id) }
                        is WatchListEntry.Watch -> WatchRow(watch = entry.watch, waiting = entry.waiting) {
                            onOpenWatch(entry.watch.id)
                        }
                    }
                    HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
                }
            }
            if (sections.compiling.isNotEmpty()) {
                item("compiling-head") {
                    SectionHeading(stringResource(R.string.watches_section_compiling).uppercase())
                }
                items(sections.compiling, key = { "compiling:${it.id}" }) { request ->
                    CompilingRequestRow(request, clock) { onOpenCompiling(request.watchId ?: request.id) }
                    HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
                }
            }
            if (sections.watches.isNotEmpty() && (sections.needsApproval.isNotEmpty() || sections.compiling.isNotEmpty())) {
                // The watches carry no heading of their own; a gap is enough to end the groups.
                item("watches-gap") { Spacer(Modifier.height(OmSpacing.md)) }
            }
            items(sections.watches, key = { it.id }) { watch ->
                WatchRow(watch = watch, onClick = { onOpenWatch(watch.id) })
                HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
            }
            if (sections.notCompiled.isNotEmpty()) {
                item("not-compiled-head") {
                    if (sections.watches.isNotEmpty() || sections.needsApproval.isNotEmpty() || sections.compiling.isNotEmpty()) {
                        Spacer(Modifier.height(OmSpacing.md))
                    }
                    SectionHeading(stringResource(R.string.watch_compile_refused).uppercase())
                }
                items(sections.notCompiled, key = { "not-compiled:${it.id}" }) { request ->
                    NotCompiledRequestRow(request, onDismiss = { onDismissRequest(request.id) }) {
                        onOpenCompiling(request.watchId ?: request.id)
                    }
                    HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
                }
            }
            if (sections.past.isNotEmpty()) {
                item("past-head") {
                    Column {
                        Spacer(Modifier.height(OmSpacing.md))
                        SectionHeading(stringResource(R.string.watches_past).uppercase(), sections.past.size.toString())
                    }
                }
                items(sections.past, key = { "past:${it.id}" }) { watch ->
                    WatchRow(watch = watch, onClick = { onOpenWatch(watch.id) })
                    HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
                }
            }
        }
    }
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

/** A watch request waiting for the owner: what it watches for, who asked, and that it waits. */
@Composable
private fun WatchRequestRow(approval: PrivacySubscriptionApprovalSummary, onClick: () -> Unit) {
    val c = OmTheme.colors
    WatchRowFrame(onClick) {
        WatchRowTitle(
            title = approval.interpretedCondition.summary.ifBlank { externalAgentNarrativeName(approval.integration) },
        ) {
            WatchChip(stringResource(R.string.watch_status_needs_approval), c.warning)
        }
        Text(
            text = stringResource(R.string.watch_request_asked_by, externalAgentNarrativeName(approval.integration)),
            style = MaterialTheme.typography.labelSmall,
            color = c.textSecondary,
        )
    }
}

/** A connected app's request still being turned into a watch. Opens the live compile. */
@Composable
private fun CompilingRequestRow(request: WatchAgentRequestDto, now: Long, onClick: () -> Unit) {
    val c = OmTheme.colors
    WatchRowFrame(onClick) {
        WatchRowTitle(title = request.title) {
            WatchChip(stringResource(R.string.watch_status_compiling), c.accent)
        }
        Text(
            text = stringResource(R.string.watch_compiling_asked, externalAgentNarrativeName(request.externalAgent)),
            style = MaterialTheme.typography.labelSmall,
            color = c.textSecondary,
        )
        compilingDetail(request, now)?.let { detail ->
            Text(
                text = stringResource(detail.text, *detail.args.toTypedArray()),
                style = MaterialTheme.typography.labelSmall,
                color = c.textMuted,
            )
        }
    }
}

/** A recent request that ended without a watch, and why. Opens its page, which says the same. */
@Composable
private fun NotCompiledRequestRow(request: WatchAgentRequestDto, onDismiss: () -> Unit, onClick: () -> Unit) {
    val c = OmTheme.colors
    val agent = externalAgentNarrativeName(request.externalAgent)
    WatchRowFrame(onClick) {
        WatchRowTitle(title = request.title) {
            WatchChip(stringResource(R.string.watch_compile_refused), c.textMuted)
        }
        Text(
            text = stringResource(
                if (request.status == "failed") R.string.watch_not_compiled_failed else R.string.watch_not_compiled_refused,
                agent,
            ),
            style = MaterialTheme.typography.labelSmall,
            color = c.textSecondary,
        )
        Text(
            text = request.whyNotCompiled ?: stringResource(R.string.watch_not_compiled_fallback),
            style = MaterialTheme.typography.labelSmall,
            color = c.textMuted,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        TextButton(onClick = onDismiss, modifier = Modifier.offset(x = -OmSpacing.md).testTag("watches-dismiss")) {
            Text(stringResource(R.string.watches_dismiss))
        }
    }
}

@Composable
private fun WatchRowFrame(onClick: () -> Unit, content: @Composable () -> Unit) {
    // Side insets come from the list's content padding (matching the Privacy
    // feed), so the row carries only its vertical padding.
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) { content() }
}

@Composable
private fun WatchRowTitle(title: String, chip: @Composable () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            color = OmTheme.colors.textPrimary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        chip()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WatchRow(watch: WatchRecordDto, waiting: WatchWaiting? = null, onClick: () -> Unit) {
    val c = OmTheme.colors
    val title = watchTitle(watch)
    WatchRowFrame(onClick) {
        WatchRowTitle(title) {
            when (waiting) {
                WatchWaiting.REQUEST -> WatchChip(stringResource(R.string.watch_status_needs_approval), c.warning)
                WatchWaiting.TASK_CONFIRMATION -> WatchChip(stringResource(R.string.watch_task_waiting), c.warning)
                WatchWaiting.INSTRUCTIONS_CHANGE ->
                    WatchChip(stringResource(R.string.watch_status_change_needs_approval), c.warning)
                null -> WatchStatusChip(watch.status)
            }
        }
        // The slug sits under the request it was compiled from, for the reader who knows it by
        // that name; a watch with no request is already titled by it.
        Text(
            text = when {
                title != watch.name -> stringResource(
                    if (watch.firings == 1) R.string.watch_row_firings_one else R.string.watch_row_firings_many,
                    watch.name,
                    watch.firings,
                )
                watch.firings == 1 -> "1 firing"
                else -> "${watch.firings} firings"
            },
            style = MaterialTheme.typography.labelSmall,
            color = c.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        // Who asked and where a firing goes are properties of the row, not sections of the
        // list: one watch is one thing however it was asked for.
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
        ) {
            WatchIndicator(watchAskedBy(watch))
            WatchIndicator(watchDeliveryLabel(watch))
        }
        watchVerdictMark(watch.verdict)?.let { mark ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = mark,
                    style = MaterialTheme.typography.labelSmall,
                    color = c.warning,
                    modifier = Modifier
                        .clip(RoundedCornerShape(OmRadius.pill))
                        .background(c.warning.copy(alpha = 0.14f))
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                )
                watch.verdict?.because?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.labelSmall,
                        color = c.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        watch.note?.takeIf { it.isNotBlank() }?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.labelSmall,
                color = c.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * Running, held, or finished — coloured so the one that needs attention is the one that draws
 * the eye. The only coloured thing on a row, which is what makes it readable at a glance.
 */
@Composable
internal fun WatchStatusChip(status: String) {
    val c = OmTheme.colors
    val tint = when (status) {
        "active" -> c.accent
        "paused" -> c.warning
        else -> c.textSecondary
    }
    WatchChip(watchStatusLabel(status), tint)
}

/** A state chip: the only coloured thing on a row, which is what makes it readable at a glance. */
@Composable
internal fun WatchChip(text: String, tint: Color) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = tint,
        maxLines = 1,
        modifier = Modifier
            .clip(RoundedCornerShape(OmRadius.pill))
            .background(tint.copy(alpha = 0.18f))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

/**
 * A fact about a watch that is not its state — who asked for it, where its firings go.
 * Deliberately colourless, so it never competes with the status chip.
 */
@Composable
internal fun WatchIndicator(text: String) {
    val c = OmTheme.colors
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall,
        color = c.textSecondary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(RoundedCornerShape(OmRadius.pill))
            .background(c.textSecondary.copy(alpha = 0.12f))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    )
}

/**
 * Running first, held next, finished last.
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

/**
 * When the watch spoke.
 *
 * A firing is stamped with the subject's time so a replay reaches the same
 * answers, and for a watch about something that already had a date of its own
 * that is not when the watch spoke. Leading with the moment the journal
 * noticed is what stops a ledger reading as though the watch fired last month.
 */
internal fun firingWhen(firing: WatchFiringDto): String {
    val iso = firing.noticedAt ?: firing.firedAt
    val instant = runCatching { Instant.parse(iso) }.getOrNull() ?: return iso
    return TimeFormat.dateTime(instant.toEpochMilli())
}

/** The subject's own date, named only when it is genuinely a different day. */
internal fun firingSubjectDate(firing: WatchFiringDto): String? {
    val noticed = firing.noticedAt ?: return null
    val a = runCatching { Instant.parse(noticed) }.getOrNull() ?: return null
    val b = runCatching { Instant.parse(firing.firedAt) }.getOrNull() ?: return null
    if (kotlin.math.abs(a.toEpochMilli() - b.toEpochMilli()) < 60_000) return null
    return TimeFormat.dateTime(b.toEpochMilli())
}

/**
 * What delivering a firing did, when it was meant to go anywhere.
 *
 * Null for a watch that delivers nowhere, which is most of them — a firing
 * with no delivery block was never sent, and saying so would read as a failure
 * rather than as the watch doing exactly what was asked. When there is an
 * outcome the failing case is the one worth the ink: a notification that never
 * arrived looks exactly like a watch that never fired.
 */
internal fun firingDeliveryLabel(firing: WatchFiringDto): String? {
    val delivery = firing.delivery ?: return null
    if (delivery.delivered > 0) {
        return if (delivery.kind == "agent-wake") "woke an agent" else "notified you"
    }
    return delivery.error?.let { "not delivered — $it" } ?: "not delivered"
}

/** Whether the failing case should be painted as one. */
internal fun firingDeliveryFailed(firing: WatchFiringDto): Boolean {
    val delivery = firing.delivery ?: return false
    return delivery.delivered == 0
}

@Composable
internal fun monospace() = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)

/** The back arrow every detail screen in this stack uses. */
@Composable
internal fun BackButton(onBack: () -> Unit) {
    IconButton(onClick = onBack) {
        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
    }
}
