// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Checklist
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.RecordVoiceOver
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ConversationSummary
import dev.omnesis.android.ui.agent.AgentActionErrorBanner
import dev.omnesis.android.ui.agent.ConversationSearchState
import dev.omnesis.android.ui.common.CursorPagingState
import dev.omnesis.android.ui.common.ListPagingFooter
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.tasks.tasksMenuLabel

/**
 * The app's primary navigation menu — the layer that sits *under* the app and is
 * revealed when `MenuRevealContainer` slides the app aside. The Android port of the iOS
 * `MainMenuDrawer`.
 *
 * A single scroll context spans the wordmark, one continuous list of navigation
 * destinations, a "Conversations" header, and an inline list of recent agent sessions
 * driven by the singleton AgentCoordinator. There is no separate "Agent" nav item — the
 * agent IS the home surface, reached from the action bar or by tapping a conversation.
 *
 * A bar held across the foot carries the two actions that are never a destination: start
 * a conversation, and open Settings. They are deliberately not rows — everything in the
 * scrolling list answers "where do I want to be", these answer "do the thing" and "change
 * how the app behaves", and both have to stay reachable however far the history has been
 * scrolled. The list scrolls under the bar and rests clear of it.
 */
@Composable
fun MainMenuDrawer(
    currentRoute: String?,
    conversations: List<ConversationSummary>,
    conversationsLoading: Boolean,
    /** Conversations whose answer is being written. */
    answeringConversations: Set<String> = emptySet(),
    conversationsPaging: CursorPagingState = CursorPagingState(),
    conversationsError: String? = null,
    conversationActionError: String? = null,
    conversationSearch: ConversationSearchState = ConversationSearchState(),
    onSearchConversations: (String) -> Unit = {},
    onNewConversation: () -> Unit,
    onNavigate: (String) -> Unit,
    onTellBrain: () -> Unit = {},
    queuedNotesNeedAttention: Boolean = false,
    onQueuedNotesWarning: () -> Unit = {},
    onResumeConversation: (String) -> Unit,
    onDeleteConversation: (String) -> Unit,
    onTogglePin: (String, Boolean) -> Unit = { _, _ -> },
    onDismissConversationActionError: () -> Unit = {},
    onOpenSettings: () -> Unit,
    modelsNeedAttention: Boolean = false,
    onOpenModelWarnings: () -> Unit = {},
    onRefreshConversations: () -> Unit = {},
    onLoadMoreConversations: () -> Unit = {},
    experimental: Boolean = false,
    /** Whether the paired gateway takes conversations recorded on this phone (experimental). */
    recordingsVisible: Boolean = false,
    /** Whether the paired gateway serves the Tasks journal. */
    tasksAvailable: Boolean = false,
    /** Today's open tasks, named on the Tasks row as "Tasks (n)". */
    tasksTodayCount: Int = 0,
    /** Everything waiting for the owner's decision, which the first row counts. */
    waitingApprovals: Int = 0,
    onOpenApprovals: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val colors = OmTheme.colors
    val listState = rememberLazyListState()
    // Measured, not a hand-kept constant: the bar's height moves with its padding and with
    // the user's font scale, and a stale number would strand the last conversation behind it.
    var actionBarHeightPx by remember { mutableIntStateOf(0) }
    val actionBarHeight = with(LocalDensity.current) { actionBarHeightPx.toDp() }
    Surface(color = colors.bgDrawer, modifier = modifier.fillMaxSize()) {
      Box(Modifier.fillMaxSize()) {
        // Pull-to-refresh the conversation list, mirroring the iOS `.refreshable`. The
        // indicator follows the coordinator's own in-flight flag, so it retires when the fetch
        // settles whether or not the list came back different.
        PullToRefresh(
            refreshing = conversationsLoading && conversations.isNotEmpty(),
            enabled = !conversationsLoading || conversations.isNotEmpty(),
            onRefresh = onRefreshConversations,
            modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars),
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                state = listState,
                // The list scrolls *under* the bar but comes to rest clear of it.
                contentPadding = PaddingValues(bottom = actionBarHeight),
            ) {
            // --- header: the wordmark. Settings lives on the action bar at the foot. ---
            item {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Omnesis",
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary,
                    )
                    Spacer(Modifier.weight(1f))
                }
            }

            // --- menu rows ---
            // Every row here is a place to go, which is why starting a conversation is
            // not among them and lives on the action bar instead. What waits for the owner's
            // decision comes first, and only while something waits.
            if (waitingApprovals > 0) {
                item {
                    MenuRow(
                        id = "approvals",
                        icon = Icons.Outlined.Inbox,
                        label = stringResource(R.string.approvals_waiting),
                        active = currentRoute == APPROVALS_ROUTE,
                        onClick = onOpenApprovals,
                        badge = waitingApprovals,
                    )
                }
            }
            item {
                MenuRow(
                    id = "search",
                    icon = Icons.Outlined.Search,
                    label = "Search",
                    active = currentRoute == "search",
                    onClick = { onNavigate("search") },
                )
            }

            // Tasks — the user's journal. Every current gateway serves it, with or without a
            // model, so it is never an experimental entry.
            if (tasksAvailable) {
                item {
                    MenuRow(
                        id = "tasks",
                        icon = Icons.Outlined.Checklist,
                        label = tasksMenuLabel(tasksTodayCount),
                        active = currentRoute == "tasks",
                        onClick = { onNavigate("tasks") },
                    )
                }
            }
            item {
                MenuRow(
                    id = "notes",
                    icon = Icons.Outlined.History,
                    label = "Notes",
                    active = currentRoute == "notes" || currentRoute?.startsWith("capture") == true,
                    onClick = { onNavigate("notes") },
                    warning = if (queuedNotesNeedAttention) {
                        MenuRowWarning("Show notes waiting to sync", onQueuedNotesWarning)
                    } else null,
                    trailingAction = MenuRowAction("tellOmnesis", Icons.Outlined.Mic, "Tell Omnesis", onTellBrain),
                )
            }
            item {
                MenuRow(
                    id = "sources",
                    icon = Icons.Outlined.GridView,
                    label = "Sources",
                    active = currentRoute == "sources",
                    onClick = { onNavigate("sources") },
                )
            }
            item {
                MenuRow(
                    id = "people",
                    icon = Icons.Outlined.People,
                    label = "People",
                    active = currentRoute == "people",
                    onClick = { onNavigate("people") },
                )
            }
            // Privacy is a standard control surface, not an experimental one: an Answer
            // integration can require an operator decision in normal operation, and a
            // decision nobody can reach is a decision that never gets made.
            item {
                MenuRow(
                    id = "audit",
                    icon = Icons.Outlined.Shield,
                    label = "Audit",
                    active = currentRoute?.startsWith("privacy") == true,
                    onClick = { onNavigate("privacy") },
                )
            }

            // Experimental rows come last. Watches is the runtime: what is being watched
            // for, and what it has said; Audit, just above, is the record of which
            // integration asked and what it is allowed to be told.
            if (experimental) {
                item {
                    MenuRow(
                        id = "watches",
                        icon = Icons.Outlined.Visibility,
                        label = "Watches",
                        active = currentRoute?.startsWith("watches") == true,
                        onClick = { onNavigate("watches") },
                    )
                }
            }
            if (recordingsVisible) {
                item {
                    MenuRow(
                        id = "recordings",
                        icon = Icons.Outlined.RecordVoiceOver,
                        label = "Recordings",
                        active = currentRoute == "recordings",
                        onClick = { onNavigate("recordings") },
                    )
                }
            }

            // --- conversations section header ---
            item { SectionHeader("Conversations") }
            if (conversations.isNotEmpty() || conversationSearch.isActive) {
                item("conversation-search") {
                    ConversationSearchField(conversationSearch.query, onSearchConversations)
                }
            }

            conversationActionError?.let { message ->
                item("conversation-action-error") {
                    AgentActionErrorBanner(
                        message = message,
                        onDismiss = onDismissConversationActionError,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }

            // --- conversations body ---
            val shown = if (conversationSearch.isActive) conversationSearch.results else conversations
            when {
                conversationSearch.isActive && shown.isEmpty() -> item("conversation-search-status") {
                    ConversationSearchStatus(conversationSearch)
                }
                conversations.isEmpty() && !conversationSearch.isActive && conversationsLoading -> item { LoadingRows(Modifier.padding(16.dp)) }
                shown.isEmpty() && conversationsError != null -> item {
                    ConversationLoadError(
                        message = conversationsError,
                        onRetry = onRefreshConversations,
                    )
                }
                shown.isEmpty() -> item { ConvEmptyState() }
                else -> items(shown, key = { it.sessionId }) { c ->
                    ConversationDrawerRow(
                        title = c.title.ifBlank { "(untitled)" },
                        snippet = c.match?.snippet?.takeIf { conversationSearch.isActive && it.isNotBlank() },
                        pinned = c.pinned,
                        unread = c.unread,
                        answering = c.sessionId in answeringConversations,
                        onClick = { onResumeConversation(c.sessionId) },
                        onDelete = if (c.deletable) {
                            { onDeleteConversation(c.sessionId) }
                        } else {
                            null
                        },
                        onTogglePin = { onTogglePin(c.sessionId, !c.pinned) },
                    )
                }
            }
            if (!conversationSearch.isActive && conversations.isNotEmpty() && conversationsError != null) {
                item("conversations-error") {
                    ConversationLoadError(
                        message = conversationsError,
                        onRetry = onRefreshConversations,
                    )
                }
            }
            // The gateway answers a search with every match it has; only the plain list pages.
            if (!conversationSearch.isActive) {
                item("conversations-paging") {
                    ListPagingFooter(
                        listState = listState,
                        boundaryKey = "conversations-paging",
                        paging = conversationsPaging,
                        loadAction = "more conversations",
                        onLoadMore = onLoadMoreConversations,
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                }
            }
            }
        }
        MenuActionBar(
            onNewConversation = onNewConversation,
            onOpenSettings = onOpenSettings,
            modelsNeedAttention = modelsNeedAttention,
            onOpenModelWarnings = onOpenModelWarnings,
            modifier = Modifier
                .align(Alignment.BottomStart)
                .onSizeChanged { actionBarHeightPx = it.height },
        )
      }
    }
}

/**
 * The two actions that are not destinations, held across the foot of the menu so neither
 * scrolls away. Settings is a quiet round target on the leading side; "Ask" is the app's
 * one primary action, carries the accent fill, and sits trailing — under the thumb, and on
 * the side the app itself is on.
 *
 * The list passes behind this bar, so the fade is what keeps the last row legible as it
 * goes under. It reaches above the bar's own box and past the navigation bar below.
 *
 * The ramp runs the full height of that box rather than finishing half way down it:
 * completing early leaves a flat slab from the buttons' waistline to the bottom of the
 * screen, and the eye reads that hard line as the edge of the menu. It also stops short of
 * opaque, so a row passing behind the very bottom is still faintly there instead of being
 * cut off mid-word.
 */
@Composable
private fun MenuActionBar(
    onNewConversation: () -> Unit,
    onOpenSettings: () -> Unit,
    modelsNeedAttention: Boolean,
    onOpenModelWarnings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = OmTheme.colors
    Box(
        modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    0.00f to colors.bgDrawer.copy(alpha = 0f),
                    0.45f to colors.bgDrawer.copy(alpha = 0.55f),
                    1.00f to colors.bgDrawer.copy(alpha = 0.82f),
                ),
            ),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .padding(start = OmSpacing.md, end = OmSpacing.md, top = OmSpacing.xl, bottom = OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(44.dp)) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .clip(CircleShape)
                        .background(colors.bgSecondary)
                        .testTag("menu.settings")
                        .clickable(onClick = onOpenSettings)
                        .semantics { contentDescription = "Settings" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.Settings,
                        contentDescription = null,
                        tint = colors.textPrimary,
                        modifier = Modifier.size(20.dp),
                    )
                }
                if (modelsNeedAttention) {
                    IconButton(
                        onClick = onOpenModelWarnings,
                        modifier = Modifier.align(Alignment.TopEnd).size(20.dp),
                    ) {
                        Icon(
                            Icons.Outlined.WarningAmber,
                            contentDescription = "Show model capability errors",
                            tint = colors.warning,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            Row(
                Modifier
                    .clip(CircleShape)
                    .background(colors.accent)
                    .clickable(onClick = onNewConversation)
                    .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)
                    .semantics { contentDescription = "New conversation" },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            ) {
                Icon(
                    Icons.Outlined.Edit,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    "Ask",
                    style = MaterialTheme.typography.labelLarge,
                    color = Color.White,
                )
            }
        }
    }
}

@Composable
private fun ConversationSearchField(query: String, onChange: (String) -> Unit) {
    val colors = OmTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val placeholder = stringResource(R.string.conversations_search)
    // The coordinator's copy arrives a beat after each key; the field keeps its own so fast typing
    // never loses a character, and follows the coordinator when it clears the search.
    var text by remember { mutableStateOf(query) }
    LaunchedEffect(query) { if (query.isEmpty()) text = "" }
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(CircleShape)
            .background(colors.bgSecondary)
            .heightIn(min = 44.dp)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Icons.Outlined.Search, contentDescription = null, tint = colors.textMuted, modifier = Modifier.size(16.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            BasicTextField(
                value = text,
                onValueChange = {
                    text = it
                    onChange(it)
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                cursorBrush = SolidColor(colors.accent),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("menu.conversations.search")
                    .semantics { contentDescription = placeholder },
            )
            if (text.isEmpty()) {
                Text(
                    placeholder,
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textMuted,
                    modifier = Modifier.clearAndSetSemantics {},
                )
            }
        }
        if (text.isNotEmpty()) {
            IconButton(
                onClick = {
                    text = ""
                    onChange("")
                },
                modifier = Modifier.size(32.dp),
            ) {
                Icon(
                    Icons.Filled.Cancel,
                    contentDescription = stringResource(R.string.conversations_search_clear),
                    tint = colors.textMuted,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
private fun ConversationSearchStatus(search: ConversationSearchState) {
    val colors = OmTheme.colors
    Text(
        search.error ?: stringResource(
            if (search.searching) R.string.conversations_searching else R.string.conversations_no_match,
        ),
        style = MaterialTheme.typography.bodySmall,
        color = if (search.error != null) colors.warning else colors.textSecondary,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
    )
}

@Composable
private fun ConversationLoadError(
    message: String,
    onRetry: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            message,
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.warning,
        )
        OutlinedButton(
            onClick = onRetry,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Retry loading conversations")
        }
    }
}

/**
 * A group label separating the navigation rows from conversations.
 */
@Composable
private fun SectionHeader(title: String) {
    val colors = OmTheme.colors
    Text(
        title.uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = colors.textMuted,
        letterSpacing = 0.8.sp,
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 12.dp, top = 16.dp, bottom = 4.dp),
    )
}

/**
 * A row's attention marker: an amber triangle at the trailing edge. It is its own tap target,
 * separate from the row, because it leads somewhere the row does not — unsent notes open
 * delivery details while the row opens saved notes.
 *
 * Both fields are required. An unlabelled triangle is a visible warning no screen reader can
 * announce, and one without a destination is a control that does nothing.
 */
private data class MenuRowWarning(val description: String, val onClick: () -> Unit)

/** A sibling control whose action is independent of the row's navigation. */
private data class MenuRowAction(val id: String, val icon: ImageVector, val description: String, val onClick: () -> Unit)

/**
 * A single navigation row. The active row paints a full-bleed accent@14% band (zero
 * radius, no inset) and turns its icon accent + label weight semibold — the iOS treatment.
 * The label colour stays `textPrimary` in both states; only the icon tint and weight change.
 *
 * [warning] is the drawer's single way to say "this destination needs attention" — an amber
 * triangle at the trailing edge, and never a sentence of diagnostics.
 */
@Composable
private fun MenuRow(
    /** Names the destination for UI tests (`menu.<id>`); stable across label changes. */
    id: String,
    icon: ImageVector,
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    warning: MenuRowWarning? = null,
    trailingAction: MenuRowAction? = null,
    /** How many of what [label] names, shown as a pill. */
    badge: Int = 0,
) {
    val colors = OmTheme.colors
    Row(
        Modifier.fillMaxWidth()
            .background(if (active) colors.accent.copy(alpha = 0.14f) else Color.Transparent),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).testTag("menu.$id").clickable(onClick = onClick)
                .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null,
                    tint = if (active) colors.accent else colors.textPrimary, modifier = Modifier.size(18.dp))
            }
            Text(label, modifier = Modifier.weight(1f),
                style = TextStyle(fontSize = 18.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal),
                color = colors.textPrimary)
            if (badge > 0) MenuBadge(badge)
        }
        if (warning != null) {
            IconButton(onClick = warning.onClick, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Outlined.WarningAmber, contentDescription = warning.description,
                    tint = colors.warning, modifier = Modifier.size(20.dp))
            }
        }
        trailingAction?.let { action ->
            IconButton(onClick = action.onClick, modifier = Modifier.size(48.dp).testTag("menu.${action.id}")) {
                Icon(action.icon, contentDescription = action.description, tint = colors.accent, modifier = Modifier.size(20.dp))
            }
        }
    }
}

/**
 * A single inline conversation row: single-line ellipsized title (preceded by a
 * pin glyph when pinned), tap to resume, long-press for a "Pin/Unpin" + "Delete"
 * context menu. Press feedback tints the row to `bgSecondary`, mirroring the iOS
 * `DrawerRowButtonStyle`.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ConversationDrawerRow(
    title: String,
    /** The passage a search matched; null outside a search. */
    snippet: String?,
    pinned: Boolean,
    unread: Boolean,
    /** Its answer is being written, which the row shows in place of the unread dot. */
    answering: Boolean,
    onClick: () -> Unit,
    /** Null for a conversation the gateway will not delete, which leaves the item out. */
    onDelete: (() -> Unit)?,
    onTogglePin: () -> Unit,
) {
    val colors = OmTheme.colors
    var menuOpen by remember { mutableStateOf(false) }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .background(if (pressed) colors.bgSecondary else Color.Transparent)
                .combinedClickable(
                    interactionSource = interaction,
                    indication = null,
                    onClick = onClick,
                    onLongClick = { menuOpen = true },
                )
                .heightIn(min = 40.dp)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // An indicator gutter, present on every row so the titles share one
            // left edge whether or not the row is unread.
            Box(Modifier.width(14.dp), contentAlignment = Alignment.CenterStart) {
                if (answering) {
                    val label = stringResource(R.string.conversations_answering)
                    OmSpinner(
                        Modifier.size(10.dp).semantics { contentDescription = label },
                        color = colors.accent,
                        strokeWidth = 1.5.dp,
                    )
                } else if (unread) {
                    Box(
                        Modifier
                            .size(6.dp)
                            .background(colors.accent, CircleShape)
                            .semantics { contentDescription = "Unread" },
                    )
                }
            }
            if (pinned) {
                Icon(
                    Icons.Outlined.PushPin,
                    contentDescription = null,
                    tint = colors.textMuted,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(6.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (unread) FontWeight.SemiBold else null,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (snippet != null) {
                    Text(
                        snippet,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(
                text = { Text(if (pinned) "Unpin" else "Pin") },
                leadingIcon = { Icon(Icons.Outlined.PushPin, contentDescription = null) },
                onClick = {
                    menuOpen = false
                    onTogglePin()
                },
            )
            if (onDelete != null) {
                DropdownMenuItem(
                    text = { Text("Delete", color = colors.danger) },
                    leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null, tint = colors.danger) },
                    onClick = {
                        menuOpen = false
                        onDelete()
                    },
                )
            }
        }
    }
}

@Composable
private fun ConvEmptyState() {
    val colors = OmTheme.colors
    Column(
        Modifier.fillMaxWidth().heightIn(min = 200.dp).padding(top = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            Icons.Outlined.ChatBubbleOutline,
            contentDescription = null,
            tint = colors.textMuted,
            modifier = Modifier.size(40.dp),
        )
        Spacer(Modifier.height(12.dp))
        Text(
            "No prior conversations",
            style = TextStyle(fontSize = 14.sp),
            color = colors.textSecondary,
        )
        Spacer(Modifier.height(12.dp))
        Text(
            "Send a message in the Agent tab to start one.",
            style = TextStyle(fontSize = 12.sp),
            color = colors.textMuted,
            textAlign = TextAlign.Center,
        )
    }
}

/**
 * The number on a menu row. In-app attention only, on a surface the owner already opened: never an
 * OS app-icon badge or a push. Caps at `99+` so a backlog never widens the row.
 */
@Composable
private fun MenuBadge(count: Int) {
    val colors = OmTheme.colors
    Box(
        Modifier
            .clip(CircleShape)
            .background(colors.accent)
            .padding(horizontal = 7.dp, vertical = 2.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            if (count > 99) "99+" else "$count",
            style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
            color = Color.White,
        )
    }
}
