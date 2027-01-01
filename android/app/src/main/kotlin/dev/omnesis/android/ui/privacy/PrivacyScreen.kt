// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.Menu
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.ui.watches.BackButton
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.DirectAuditSession
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.agent.WorkingDots
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.watches.watchInstructionsAgentLabel
import dev.omnesis.android.ui.watches.watchInstructionsAgentName
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

/**
 * Audit is the record of events, as one timeline: what external agents asked and what was
 * answered, what they read directly, the watches they asked for and what those watches did. What
 * still waits on a decision is pinned at the top as a full card rather than filed behind a tab
 * of its own — a queue nobody opens is a queue that hides decisions. The rules those events are
 * judged by — who may ask, over what, under which policy — live under Settings, beside the grants
 * they govern.
 *
 * Each ledger pages on its own; [auditTimelineView] merges what is loaded so no ledger's loaded
 * tail claims an order it has not seen, and "Load older activity" asks only the ledgers whose next
 * page could move that line.
 */
@Composable
fun PrivacyScreen(
    onOpenMenu: () -> Unit,
    onOpenExchange: (conversationId: String, taskId: String) -> Unit,
    onOpenSubscriptionApproval: (String) -> Unit,
    onOpenDirectSession: (String) -> Unit,
    onOpenWatch: (String) -> Unit,
    onOpenSettings: () -> Unit = {},
    vm: PrivacyViewModel = hiltViewModel(),
    directVm: DirectAuditViewModel? = if (vm.state.value.auditWatch == null) hiltViewModel<DirectAuditViewModel>() else null,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val directState = directVm?.state?.collectAsStateWithLifecycle()?.value ?: DirectAuditUiState(loading = false, unavailable = true)
    val logos by vm.logos.collectAsStateWithLifecycle()
    LaunchedEffect(vm, state.exchanges, state.subscriptionApprovals, state.watchActivity, directState.sessions) {
        vm.ensureLogos(state, directState)
    }
    CompositionLocalProvider(LocalAgentLogos provides logos) {
        PrivacyContent(
            state = state,
            directState = directState,
            onOpenMenu = onOpenMenu,
            onOpenExchange = onOpenExchange,
            onOpenSubscriptionApproval = onOpenSubscriptionApproval,
            onOpenDirectSession = onOpenDirectSession,
            onOpenWatch = onOpenWatch,
            onOpenSettings = onOpenSettings,
            onRetry = {
                vm.load()
                directVm?.load()
            },
            onPullRefresh = {
                vm.load(showLoadingIndicator = false)
                directVm?.load(showLoadingIndicator = false)
            },
            onRetryHeld = vm::refreshHeldAnswers,
            onRetrySource = { source -> if (source == AuditSource.DIRECT) directVm?.load() else vm.retry(source) },
            onLoadOlder = vm::loadOlder,
            onApprove = vm::approve,
            onDeny = vm::deny,
            onDismissResolution = vm::dismissResolution,
            catalog = vm.catalog,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PrivacyContent(
    state: PrivacyUiState,
    onOpenMenu: () -> Unit,
    onOpenExchange: (conversationId: String, taskId: String) -> Unit,
    onRetry: () -> Unit,
    /** Re-read without blanking the pane — what a pull does, as against a retry. */
    onPullRefresh: () -> Unit = onRetry,
    onOpenSubscriptionApproval: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onApprove: (String) -> Unit = {},
    onDeny: (String) -> Unit = {},
    onDismissResolution: () -> Unit = {},
    onRetryHeld: () -> Unit = {},
    onRetrySource: (AuditSource) -> Unit = {},
    onLoadOlder: (Collection<AuditSource>) -> Unit = {},
    initialKind: AuditKind = AuditKind.ALL,
    initialActivityFilter: PrivacyFeedFilter = PrivacyFeedFilter.ALL,
    directState: DirectAuditUiState = DirectAuditUiState(loading = false),
    onOpenDirectSession: (String) -> Unit = {},
    onOpenWatch: (String) -> Unit = {},
    catalog: SourceCatalog = SourceCatalog(),
    /** The day the timeline's headings count from. */
    today: () -> LocalDate = LocalDate::now,
) {
    val c = OmTheme.colors
    Scaffold(
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    if (state.auditWatch != null) BackButton(onOpenMenu) else IconButton(onClick = onOpenMenu) {
                        Icon(Icons.Default.Menu, contentDescription = "Menu", tint = c.accent)
                    }
                },
                title = {
                    Text(if (state.auditWatch == null) "Audit" else stringResource(R.string.watch_audit_title))
                },
            )
        },
    ) { padding ->
        Box(
            Modifier
                .padding(padding)
                .fillMaxSize()
                .background(c.bgPrimary),
        ) {
            when {
                state.loading && state.exchanges.isEmpty() -> LoadingView()
                // The answers ledger failing with nothing on screen from any ledger is the whole
                // screen's error; once rows are showing, each ledger's banner carries its failure.
                state.error != null && state.exchanges.isEmpty() &&
                    state.subscriptionApprovals.isEmpty() && state.watchActivity.isEmpty() &&
                    directState.sessions.isEmpty() ->
                    GatewayErrorView(
                        context = "load privacy activity",
                        error = state.error,
                        onRetry = onRetry,
                        onOpenSettings = onOpenSettings,
                    )
                else -> PrivacyBody(
                    state = state,
                    directState = directState,
                    onOpenExchange = onOpenExchange,
                    onOpenSubscriptionApproval = onOpenSubscriptionApproval,
                    onOpenDirectSession = onOpenDirectSession,
                    onOpenWatch = onOpenWatch,
                    onRefresh = onPullRefresh,
                    onApprove = onApprove,
                    onDeny = onDeny,
                    onDismissResolution = onDismissResolution,
                    onRetryHeld = onRetryHeld,
                    onRetrySource = onRetrySource,
                    onLoadOlder = onLoadOlder,
                    initialKind = initialKind,
                    initialOutcome = initialActivityFilter,
                    catalog = catalog,
                    today = today,
                )
            }
        }
    }
}

@Composable
private fun PrivacyBody(
    state: PrivacyUiState,
    directState: DirectAuditUiState,
    onOpenExchange: (String, String) -> Unit,
    onOpenSubscriptionApproval: (String) -> Unit,
    onOpenDirectSession: (String) -> Unit,
    onOpenWatch: (String) -> Unit,
    onRefresh: () -> Unit,
    onApprove: (String) -> Unit,
    onDeny: (String) -> Unit,
    onDismissResolution: () -> Unit,
    onRetryHeld: () -> Unit,
    onRetrySource: (AuditSource) -> Unit,
    onLoadOlder: (Collection<AuditSource>) -> Unit,
    initialKind: AuditKind,
    initialOutcome: PrivacyFeedFilter,
    catalog: SourceCatalog,
    today: () -> LocalDate,
) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxSize()) {
        if (state.reviewerHealth?.status == "attention") {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(c.warning.copy(alpha = 0.12f))
                    .padding(OmSpacing.md),
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                verticalAlignment = Alignment.Top,
            ) {
                Icon(
                    Icons.Outlined.WarningAmber,
                    contentDescription = null,
                    tint = c.warning,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    "Some recent automatic privacy checks could not complete. Any affected answer " +
                        "stays inside Omnesis and waits for your review.",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textPrimary,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            // Pull to refresh — the same gesture every other list in the app uses.
            PullToRefresh(refreshing = state.exchangesPaging.isRefreshing, onRefresh = onRefresh) {
                AuditTimelinePane(
                    state = state,
                    directState = directState,
                    onOpenExchange = onOpenExchange,
                    onOpenSubscriptionApproval = onOpenSubscriptionApproval,
                    onOpenDirectSession = onOpenDirectSession,
                    onOpenWatch = onOpenWatch,
                    onApprove = onApprove,
                    onDeny = onDeny,
                    onDismissResolution = onDismissResolution,
                    onRetryHeld = onRetryHeld,
                    onRetrySource = onRetrySource,
                    onLoadOlder = onLoadOlder,
                    initialKind = initialKind,
                    initialOutcome = initialOutcome,
                    catalog = catalog,
                    today = today,
                )
            }
        }
    }
}

/* ── The timeline ─────────────────────────────────────────────────────────── */

@Composable
private fun AuditTimelinePane(
    state: PrivacyUiState,
    directState: DirectAuditUiState,
    onOpenExchange: (String, String) -> Unit,
    onOpenSubscriptionApproval: (String) -> Unit,
    onOpenDirectSession: (String) -> Unit,
    onOpenWatch: (String) -> Unit,
    onApprove: (String) -> Unit,
    onDeny: (String) -> Unit,
    onDismissResolution: () -> Unit,
    onRetryHeld: () -> Unit,
    onRetrySource: (AuditSource) -> Unit,
    onLoadOlder: (Collection<AuditSource>) -> Unit,
    initialKind: AuditKind,
    initialOutcome: PrivacyFeedFilter,
    catalog: SourceCatalog,
    today: () -> LocalDate,
) {
    val context = LocalContext.current
    val locale = context.resources.configuration.locales[0] ?: Locale.getDefault()
    val use24HourClock = DateFormat.is24HourFormat(context)
    val zone = remember { ZoneId.systemDefault() }
    val currentDay = remember(today) { today() }
    val listState = rememberLazyListState()
    var kind by rememberSaveable { mutableStateOf(initialKind) }
    var agent by rememberSaveable { mutableStateOf<String?>(null) }
    var outcome by rememberSaveable { mutableStateOf(initialOutcome) }
    val view = auditTimelineView(state, directState, kind, agent, outcome)
    // An agent no loaded row names any longer (a refresh dropped it) stops narrowing the timeline.
    LaunchedEffect(view.agents) { if (agent?.let { it !in view.agents } == true) agent = null }
    LazyColumn(
        Modifier.fillMaxSize(),
        state = listState,
        contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        state.auditWatch?.name?.let { name ->
            item("watch-name") { Text(name, style = MaterialTheme.typography.titleMedium, color = OmTheme.colors.textPrimary) }
        }
        state.resolution?.let { resolution ->
            item("resolution") {
                PrivacyBanner(
                    message = resolution.message,
                    kind = PrivacyBannerKind.SUCCESS,
                    title = resolution.title,
                    action = { PrivacyTextLink("Dismiss", onDismissResolution) },
                )
            }
        }

        state.held.error?.let { error ->
            item("pending-error") {
                PrivacyBanner(
                    message = stringResource(R.string.privacy_answers_waiting_error, privacyErrorMessage(error)),
                    kind = PrivacyBannerKind.ERROR,
                    action = { PrivacyTextLink("Retry", onRetryHeld) },
                )
            }
        }
        if (view.pinnedAnswers.isNotEmpty()) {
            item("pending-heading") {
                val waiting = maxOf(state.held.total, view.pinnedAnswers.size)
                PrivacySectionHeading(
                    if (waiting == 1) {
                        "One answer is waiting for you"
                    } else {
                        "$waiting answers are waiting for you"
                    },
                )
            }
            items(view.pinnedAnswers, key = { "pending:${it.taskId}" }) { exchange ->
                val approvalId = exchange.approval?.id.orEmpty()
                PrivacyReviewCard(
                    exchange = exchange,
                    busy = state.resolving
                        ?.takeIf { it.startsWith("$approvalId:") }
                        ?.substringAfterLast(':'),
                    error = state.approvalErrors[approvalId],
                    onApprove = { onApprove(approvalId) },
                    onDeny = { onDeny(approvalId) },
                    catalog = catalog,
                )
            }
        }

        val watchesWaiting = view.pinnedWatches.size + view.pinnedInstructionChanges.size
        if (watchesWaiting > 0) {
            item("watch-requests-heading") {
                PrivacySectionHeading(
                    pluralStringResource(R.plurals.privacy_watches_waiting, watchesWaiting, watchesWaiting),
                )
            }
            items(view.pinnedInstructionChanges, key = { "instruction-change:${it.id}" }) { watch ->
                PendingInstructionChangeCard(watch) { onOpenWatch(watch.id) }
            }
            items(view.pinnedWatches, key = { "watch-request:${it.id}" }) { approval ->
                PendingWatchCard(approval) { onOpenSubscriptionApproval(approval.id) }
            }
        }

        item("controls") {
            AuditTimelineControls(
                view = view,
                agent = agent,
                outcome = outcome,
                onKind = { kind = it },
                onAgent = { agent = it },
                onOutcome = { outcome = it },
            )
        }

        view.errors.forEach { ledger ->
            val error = ledger.error ?: return@forEach
            item("error:${ledger.source}") {
                PrivacyBanner(
                    message = "Could not load ${auditSourceLabel(ledger.source)}: ${privacyErrorMessage(error)}",
                    kind = PrivacyBannerKind.ERROR,
                    action = { PrivacyTextLink("Retry", { onRetrySource(ledger.source) }) },
                )
            }
        }

        if (!view.loaded && view.errors.isEmpty()) {
            item("loading") { LoadingRows(style = LoadingStyle.List, label = "Loading audit activity…") }
        } else if (view.feed.isEmpty()) {
            item("feed-empty") {
                val (title, hint) = auditTimelineEmptyCopy(
                    view.kind,
                    olderToLoad = view.window.next.isNotEmpty(),
                    narrowed = agent != null || (view.kind == AuditKind.ANSWERS && outcome != PrivacyFeedFilter.ALL),
                )
                PrivacyEmptyState(title = title, message = hint)
            }
        } else {
            // Day boundaries are part of the chronology, unlike workflow headings, and make the
            // trailing clock column useful at a glance.
            item("feed-rows") {
                Column {
                    auditTimelineDays(view.feed, zone).forEachIndexed { dayIndex, day ->
                        PrivacyFeedDayHeading(privacyDayHeading(day.date, currentDay, locale), first = dayIndex == 0, locale = locale)
                        day.entries.forEachIndexed { index, entry ->
                            AuditTimelineRow(
                                entry = entry,
                                locale = locale,
                                use24HourClock = use24HourClock,
                                onOpenExchange = onOpenExchange,
                                onOpenSubscriptionApproval = onOpenSubscriptionApproval,
                                onOpenDirectSession = onOpenDirectSession,
                                onOpenWatch = onOpenWatch,
                            )
                            if (index < day.entries.lastIndex) {
                                HorizontalDivider(thickness = Dp.Hairline, color = OmTheme.colors.borderLight)
                            }
                        }
                    }
                }
            }
        }

        if (view.window.next.isNotEmpty()) {
            item("load-older") {
                LoadOlderFooter(
                    loading = view.loadingOlder,
                    error = view.olderError,
                    onLoad = { onLoadOlder(view.window.next) },
                )
            }
        }
        if (view.cappedDirect && view.window.boundary.isFinite()) {
            item("direct-limit") {
                AuditFootnote(
                    "Direct history is limited to its $DIRECT_AUDIT_SESSION_LIMIT most recent sessions. " +
                        "The timeline shows activity newer than " +
                        formatPrivacyFeedDateTime(view.window.boundary.toLong(), locale = locale, use24HourClock = use24HourClock) +
                        ".",
                )
            }
        }
        if (view.stalled) {
            item("stalled") { AuditFootnote("Older activity could not be paged completely. Refresh to try again.") }
        }
        item("tail") { Spacer(Modifier.height(OmSpacing.lg)) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AuditTimelineControls(
    view: AuditTimelineView,
    agent: String?,
    outcome: PrivacyFeedFilter,
    onKind: (AuditKind) -> Unit,
    onAgent: (String?) -> Unit,
    onOutcome: (PrivacyFeedFilter) -> Unit,
) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (view.options.size > 1) {
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                view.options.forEachIndexed { i, option ->
                    SegmentedButton(
                        selected = option == view.kind,
                        onClick = { onKind(option) },
                        shape = SegmentedButtonDefaults.itemShape(i, view.options.size),
                        icon = {},
                        colors = SegmentedButtonDefaults.colors(
                            activeContainerColor = c.bgSecondary,
                            activeContentColor = c.textPrimary,
                            activeBorderColor = c.border,
                            inactiveContainerColor = Color.Transparent,
                            inactiveContentColor = c.textSecondary,
                            inactiveBorderColor = c.border,
                        ),
                    ) {
                        Text(
                            option.label,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
            }
        }
        AgentFilterMenu(agents = view.agents, selected = agent, onSelect = onAgent)
        if (view.kind == AuditKind.ANSWERS) {
            PrivacyFeedFilterPills(selected = outcome, counts = view.outcomeCounts, onSelect = onOutcome)
        }
    }
}

/** "Agent: All agents ▾" — every agent named by a loaded row, the way the portal's menu offers them. */
@Composable
private fun AgentFilterMenu(agents: Map<String, AuditCaller>, selected: String?, onSelect: (String?) -> Unit) {
    val c = OmTheme.colors
    var open by remember { mutableStateOf(false) }
    val current = selected?.takeIf { it in agents }
    Box {
        Row(
            Modifier
                .sizeIn(minHeight = 40.dp)
                .clip(RoundedCornerShape(OmRadius.medium))
                .clickable(onClickLabel = "Filter audit by agent") { open = true }
                .padding(horizontal = OmSpacing.xs),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Agent", fontSize = 13.sp, color = c.textMuted)
            current?.let { AgentMark(agents.getValue(it)) }
            Text(
                current ?: "All agents",
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = c.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 220.dp),
            )
            Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            (listOf<String?>(null) + agents.keys).forEach { name ->
                DropdownMenuItem(
                    text = {
                        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
                            if (name != null) AgentMark(agents.getValue(name))
                            Text(
                                name ?: "All agents",
                                fontWeight = if (name == current) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        }
                    },
                    onClick = {
                        open = false
                        onSelect(name)
                    },
                )
            }
        }
    }
}

@Composable
private fun LoadOlderFooter(loading: Boolean, error: Throwable?, onLoad: () -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        if (error != null) {
            Text(
                "Couldn't load older activity: ${privacyErrorMessage(error)}",
                fontSize = 12.sp,
                color = c.warning,
                textAlign = TextAlign.Center,
            )
        }
        OutlinedButton(onClick = onLoad, enabled = !loading) {
            Text(if (loading) "Loading older activity…" else "Load older activity", fontSize = 13.sp)
        }
    }
}

@Composable
private fun AuditFootnote(text: String) {
    Text(
        text,
        fontSize = 12.sp,
        lineHeight = 17.sp,
        color = OmTheme.colors.textMuted,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(horizontal = OmSpacing.md),
    )
}

@Composable
private fun PrivacyFeedFilterPills(
    selected: PrivacyFeedFilter,
    counts: Map<PrivacyFeedFilter, Int>,
    onSelect: (PrivacyFeedFilter) -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        PrivacyFeedFilter.entries.forEach { option ->
            val active = option == selected
            val shape = RoundedCornerShape(percent = 50)
            Box(
                Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .selectable(
                        selected = active,
                        onClick = { onSelect(option) },
                        role = Role.RadioButton,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    "${option.label} ${counts[option] ?: 0}",
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                    color = if (active) c.accent else c.textSecondary,
                    maxLines = 1,
                    modifier = Modifier
                        .clip(shape)
                        .background(if (active) c.accent.copy(alpha = 0.10f) else c.bgSecondary)
                        .border(
                            1.dp,
                            if (active) c.accent.copy(alpha = 0.55f) else c.border,
                            shape,
                        )
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun PrivacyFeedDayHeading(heading: String, first: Boolean, locale: Locale) {
    val c = OmTheme.colors
    Column(Modifier.padding(top = if (first) 0.dp else OmSpacing.md)) {
        Text(
            heading.uppercase(locale),
            color = c.textMuted,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.8.sp,
            modifier = Modifier
                .padding(horizontal = OmSpacing.sm, vertical = 7.dp)
                .semantics { heading() },
        )
        HorizontalDivider(thickness = Dp.Hairline, color = c.borderLight)
    }
}

/* ── Rows ─────────────────────────────────────────────────────────────────── */

@Composable
private fun AuditTimelineRow(
    entry: AuditTimelineEntry,
    locale: Locale,
    use24HourClock: Boolean,
    onOpenExchange: (String, String) -> Unit,
    onOpenSubscriptionApproval: (String) -> Unit,
    onOpenDirectSession: (String) -> Unit,
    onOpenWatch: (String) -> Unit,
) {
    when (entry) {
        is AuditTimelineEntry.Answer -> PrivacyFeedRow(entry.exchange, locale, use24HourClock) {
            onOpenExchange(entry.exchange.conversationId, entry.exchange.taskId)
        }
        is AuditTimelineEntry.Direct -> AuditRow(
            caller = auditCaller(entry),
            title = actorSentence(entry.agent, entry.agent),
            status = DirectAuditStatus,
            detail = directAuditDetail(entry.session),
            at = entry.at,
            locale = locale,
            use24HourClock = use24HourClock,
            onClick = { onOpenDirectSession(entry.session.id) },
        )
        is AuditTimelineEntry.Review -> AuditRow(
            caller = auditCaller(entry),
            title = actorSentence(entry.agent, watchReviewSentence(entry.approval), quote = watchReviewQuote(entry.approval)),
            status = watchReviewStatus(entry.approval),
            detail = null,
            at = entry.at,
            locale = locale,
            use24HourClock = use24HourClock,
            onClick = { onOpenSubscriptionApproval(entry.approval.id) },
        )
        is AuditTimelineEntry.Activity -> {
            val display = watchActivityDisplay(entry.item)
            AuditRow(
                caller = auditCaller(entry),
                title = actorSentence(entry.agent, display.sentence),
                status = display.status,
                detail = display.detail,
                at = entry.at,
                locale = locale,
                use24HourClock = use24HourClock,
                onClick = display.watchId?.let { id -> { onOpenWatch(id) } },
            )
        }
    }
}

/** What a Direct row adds under its agent: how its calls were grouped, and how many there were. */
private fun directAuditDetail(session: DirectAuditSession): String = listOfNotNull(
    directAuditSessionLabel(session),
    if (session.eventCount == 1) "1 call" else "${session.eventCount} calls",
    if (session.explicitKey == null) "heuristic" else null,
).joinToString(" · ")

/**
 * A row's sentence, with the agent in bold where the sentence starts with it, then an optional
 * quote in the muted tone.
 */
@Composable
private fun actorSentence(agent: String, sentence: String, quote: String? = null): AnnotatedString {
    val c = OmTheme.colors
    val actor = if (agent.isNotEmpty() && sentence.startsWith(agent)) agent else ""
    return buildAnnotatedString {
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = c.textPrimary)) { append(actor) }
        withStyle(SpanStyle(color = c.textPrimary)) { append(sentence.removePrefix(actor)) }
        if (quote != null) {
            withStyle(SpanStyle(color = c.textSecondary)) { append(" “$quote”") }
        }
    }
}

/**
 * One exchange, one row. The question is the row's identity; the outcome and the time say what
 * became of it.
 */
@Composable
internal fun PrivacyFeedRow(
    exchange: PrivacyExchangePresentation,
    locale: Locale,
    use24HourClock: Boolean,
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    // Who asked and what they asked are one sentence, not two stacked labels: the emphasis
    // carries the difference, so two lines preserve more of the question without letting one
    // row dominate the chronology.
    val question = buildAnnotatedString {
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = c.textPrimary)) {
            append("${externalAgentNarrativeName(exchange.externalAgent)} asked ")
        }
        withStyle(SpanStyle(color = c.textSecondary)) {
            append("“${exchange.question}”")
        }
    }
    AuditRow(
        caller = auditCaller(exchange.externalAgent),
        title = question,
        status = answerAuditStatus(exchange),
        detail = answerAuditDetail(exchange),
        at = exchange.createdAt,
        locale = locale,
        use24HourClock = use24HourClock,
        onClick = onClick,
        working = privacyExchangeNeedsPolling(exchange),
    )
}

/** The shape every timeline row shares: mark, sentence, quiet status, detail, time, chevron. */
@Composable
private fun AuditRow(
    caller: AuditCaller,
    title: AnnotatedString,
    status: AuditStatus?,
    detail: String?,
    at: Long,
    locale: Locale,
    use24HourClock: Boolean,
    onClick: (() -> Unit)?,
    working: Boolean = false,
) {
    val c = OmTheme.colors
    val instant = at.takeIf { it > 0 }
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(vertical = OmSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AgentMark(caller, Modifier.align(Alignment.Top).padding(top = 2.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(
                title,
                fontSize = 14.sp,
                lineHeight = 19.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (status != null || working) {
                AuditStatusLine(status, working)
            }
            if (detail != null) {
                Text(
                    detail,
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    color = c.textMuted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Text(
            formatPrivacyFeedTime(instant, locale = locale, use24HourClock = use24HourClock),
            fontSize = 12.sp,
            color = c.textMuted,
            maxLines = 1,
            textAlign = TextAlign.End,
            modifier = Modifier
                .widthIn(min = 48.dp)
                .semantics {
                    contentDescription = formatPrivacyFeedDateTime(
                        instant,
                        locale = locale,
                        use24HourClock = use24HourClock,
                    )
                },
        )
        Box(Modifier.size(11.dp)) {
            if (onClick != null) {
                Icon(
                    Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                    contentDescription = null,
                    tint = c.textMuted,
                    modifier = Modifier.size(11.dp),
                )
            }
        }
    }
}

/** A quiet dot and a few muted words — never a filled pill, so the rows read as a record. */
@Composable
private fun AuditStatusLine(status: AuditStatus?, working: Boolean) {
    val c = OmTheme.colors
    val t = privacyTones()
    Row(
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (working) {
            WorkingDots(contentDescription = "Answer in progress")
        } else if (status != null) {
            val dot = Modifier.size(6.dp).clip(CircleShape)
            Box(
                when (status.tone) {
                    AuditTone.DONE -> dot.background(t.released)
                    AuditTone.KEPT -> dot.background(t.review)
                    AuditTone.FAILED -> dot.background(t.failed)
                    AuditTone.WAITING -> dot.border(1.5.dp, t.waiting, CircleShape)
                    AuditTone.NEUTRAL -> dot.background(c.textMuted)
                },
            )
        }
        if (status != null) {
            Text(
                status.label,
                color = c.textSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** A watch an agent asked for and nobody has decided yet: a card, pinned above the timeline. */
@Composable
private fun PendingWatchCard(
    approval: PrivacySubscriptionApprovalSummary,
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    val status = watchReviewStatus(approval)
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgSecondary)
            .clickable(onClick = onClick)
            .padding(OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AgentMark(auditCaller(approval.integration), size = 18.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(
                watchReviewSentence(approval),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = c.textPrimary,
            )
            Text(
                "“${watchReviewQuote(approval)}”",
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            AuditStatusLine(status, working = false)
        }
        Icon(
            Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = c.textMuted,
        )
    }
}

/**
 * A watch whose agent asked to change what it does when it fires. The change is decided on the
 * watch's page, which the card opens.
 */
@Composable
private fun PendingInstructionChangeCard(
    watch: WatchRecordDto,
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgSecondary)
            .clickable(onClick = onClick)
            .padding(OmSpacing.md)
            .testTag("privacy-watch-instruction-change"),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.EditNote, contentDescription = null, tint = c.warning, modifier = Modifier.size(18.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(
                stringResource(
                    if (watch.awaitingTaskConfirmation) R.string.watch_task_request else R.string.privacy_watch_instruction_change_title,
                    watchInstructionsAgentLabel(watchInstructionsAgentName(watch.disclosure)),
                ),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = c.textPrimary,
            )
            Text(
                watch.request?.takeIf { it.isNotBlank() } ?: watch.name,
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            AuditStatusLine(
                AuditStatus(stringResource(R.string.privacy_watch_waiting_for_you), AuditTone.KEPT),
                working = false,
            )
        }
        Icon(
            Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = c.textMuted,
        )
    }
}
