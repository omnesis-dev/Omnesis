// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeNestedScroll
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.AgentDocRef
import dev.omnesis.android.transport.dto.AgentPlanItem
import dev.omnesis.android.transport.dto.AgentToolResult
import dev.omnesis.android.transport.dto.ConversationSummary
import dev.omnesis.android.transport.dto.DailyBriefMessageRef
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.LandingBackdrop
import dev.omnesis.android.ui.common.OmnesisMarkGlyph
import dev.omnesis.android.ui.common.LandingMarkBox
import dev.omnesis.android.ui.common.LANDING_MARK_CENTRE_Y
import dev.omnesis.android.ui.common.landingPalette
import dev.omnesis.android.ui.common.ListPagingFooter
import dev.omnesis.android.ui.common.rememberPrependPagingAnchor
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

@Composable
fun AgentScreen(
    onOpenMenu: () -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenWatch: ((String) -> Unit)? = null,
    onOpenSettings: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    onOpenTask: (String) -> Unit = {},
    vm: AgentViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val experimental by vm.experimentalEnabled.collectAsStateWithLifecycle()
    // This composable is the only thing that knows a transcript is actually
    // rendered. Scoped to the session so switching conversations withdraws the
    // old claim before making the new one, and torn down when the user moves
    // to another surface — the coordinator's session id outlives both.
    val shownSessionId = state.sessionId
    if (shownSessionId != null) {
        DisposableEffect(shownSessionId) {
            vm.conversationSurfaceVisible(shownSessionId, true)
            onDispose { vm.conversationSurfaceVisible(shownSessionId, false) }
        }
    }
    AgentContent(
        state = state,
        catalog = vm.catalog,
        onOpenMenu = onOpenMenu,
        onSend = { text, command -> vm.send(text, command?.deepResearch ?: false) },
        onStop = vm::cancelTurn,
        onRetry = vm::retry,
        onNewConversation = vm::newConversation,
        onTogglePin = vm::togglePin,
        onDeleteConversation = vm::deleteConversation,
        onRetryLiveSession = vm::retryLiveSession,
        onAckSendRejected = vm::ackSendRejected,
        onDismissActionError = vm::ackLastTurnError,
        onDismissConversationActionError = vm::ackConversationActionError,
        onFlushEphemeral = vm::flushEphemeralTail,
        onOpenDocument = onOpenDocument,
        onOpenWatch = onOpenWatch,
        onOpenSettings = onOpenSettings,
        onOpenModels = onOpenModels,
        experimental = experimental,
        onLoadOlderMessages = vm::loadOlderMessages,
        onOpenTask = onOpenTask,
        dailyBrief = remember(vm) {
            DailyBriefContext(
                loader = DailyBriefItemsLoader { id, day -> vm.dailyBriefItems(id, day) },
                reactions = DailyBriefReactionSender { id, day, observationId, reaction, note ->
                    vm.reactToBriefItem(id, day, observationId, reaction, note)
                },
                noteCapture = { capture, onClose -> DailyBriefNoteCapture(capture, onClose) },
            )
        },
        onDraftChanged = vm::updateDraft,
        onDraftSubmitted = vm::finishDraftSubmission,
        onCancelPromptEdit = vm::cancelPromptEdit,
        onAnswerClarification = vm::answerClarification,
        onRetrySubmission = vm::retrySubmission,
        onEditPendingSubmission = vm::editPendingSubmission,
        onEditPrompt = vm::editPrompt,
        onSendQueuedNow = vm::sendQueuedNow,
    )
}

@Composable
fun AgentContent(
    state: AgentCoordinator.UiState,
    catalog: SourceCatalog,
    onOpenMenu: () -> Unit,
    onSend: (String, SlashCommand?) -> Unit,
    onStop: () -> Unit,
    onRetry: () -> Unit,
    onNewConversation: () -> Unit,
    onFlushEphemeral: (String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenWatch: ((String) -> Unit)? = null,
    onOpenSettings: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    onAckSendRejected: () -> Unit = {},
    onDismissActionError: () -> Unit = {},
    experimental: Boolean = false,
    onLoadOlderMessages: () -> Unit = {},
    onRetryLiveSession: () -> Unit = {},
    onTogglePin: (String, Boolean) -> Unit = { _, _ -> },
    onDeleteConversation: (String) -> Unit = {},
    onDismissConversationActionError: () -> Unit = {},
    onOpenTask: (String) -> Unit = {},
    dailyBrief: DailyBriefContext = DailyBriefContext(),
    onDraftChanged: (String, String?) -> Unit = { _, _ -> },
    onDraftSubmitted: () -> Unit = {},
    onCancelPromptEdit: () -> Unit = {},
    onAnswerClarification: (String) -> Unit = {},
    onRetrySubmission: (String) -> Unit = {},
    onEditPendingSubmission: (String) -> Unit = {},
    onEditPrompt: (String) -> Unit = {},
    onSendQueuedNow: (List<String>) -> Unit = {},
) {
    var showCitations by remember { mutableStateOf(false) }
    var conversationMenuOpen by remember(state.sessionId) {
        mutableStateOf(false)
    }
    var pendingDeleteId by remember(state.sessionId) { mutableStateOf<String?>(null) }
    val busy = state.chat.busy
    // Enabled as soon as a client exists — including the fresh/empty state (no session yet;
    // send() mints one lazily), so a new conversation and a cold start are typable immediately;
    // disabled only while a transcript loads or a fatal error owns the surface.
    val enabled = state.canCompose
    // The reference drawer surfaces only annotate-recorded citations — never the
    // merged Deep Research set (that lives in the report-artifact card) — so it stays
    // untouched during a Deep Research run, matching iOS + the portal.
    // The Morning brief conversation's timeline is the latest day's; every other thread's is
    // the whole conversation.
    val scope = state.timelineScope
    val drawerCitations = AgentReducer.drawerCitations(state.chat).let { scope?.citations(it) ?: it }
    val drawerRecords = state.chat.records.let { scope?.records(it) ?: it }
    val hasReferences = drawerCitations.isNotEmpty() || drawerRecords.isNotEmpty()
    // Which branch of the `when` below owns the surface: the landing screen, or something
    // with content in it. Read by the top fade strip, which has nothing to dissolve on the
    // landing screen. Kept in step with that `when`.
    val showsLanding = !state.transcriptLoading &&
        state.fatalError == null &&
        state.chat.turns.isEmpty() &&
        state.terminalFailure == null

    // Top-level overlay container: the conversation shell sits below, the citations drawer
    // slides in over it from the right.
    Box(Modifier.fillMaxSize()) {
        // Full-bleed shell: the transcript fills edge-to-edge on bgPrimary; floating chrome
        // (top fade strip + glass circle buttons) layers over it. No Scaffold / TopAppBar.
        Box(
            Modifier
                .fillMaxSize()
                .background(OmTheme.colors.bgPrimary),
        ) {
            // The floating composer pill (+ pinned plan panel) is a bottom-aligned
            // overlay in this Box, not a Column sibling — so the edge-to-edge
            // transcript scrolls visibly through the area behind it (the trailing
            // content padding keeps the last message clear of the pill). Mirrors
            // the iOS floating-glass-composer layout.
            val composer: @Composable () -> Unit = {
                Column {
                    state.conversationActionError
                        ?.takeIf { state.conversationActionErrorSessionId == state.sessionId }
                        ?.let { error ->
                        AgentActionErrorBanner(
                            message = error,
                            onDismiss = onDismissConversationActionError,
                            modifier = Modifier.padding(
                                start = OmTheme.spacing.md,
                                end = OmTheme.spacing.md,
                                bottom = OmTheme.spacing.xs,
                            ),
                        )
                    }
                    state.chat.lastTurnError?.let { error ->
                        AgentActionErrorBanner(
                            message = error,
                            onDismiss = onDismissActionError,
                            modifier = Modifier.padding(
                                start = OmTheme.spacing.md,
                                end = OmTheme.spacing.md,
                                bottom = OmTheme.spacing.xs,
                            ),
                        )
                    }
                    if (state.terminalFailure != null) {
                        ContextWindowExceededCard(onNewConversation)
                    } else if (state.liveSessionMissingReason != null) {
                        // The transcript above came from storage because no session could be
                        // minted. Take the composer's place rather than greying it out: a
                        // disabled input invites tapping and says nothing about why it will
                        // not answer.
                        ReadOnlyConversationCard(state.liveSessionMissingReason, onRetryLiveSession)
                    } else {
                        ConversationControlsPanel(state, onAnswerClarification, onRetrySubmission, onEditPendingSubmission)
                        if (state.composer.editingPrompt) {
                            Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text("Edited prompt · sends as a new message", style = MaterialTheme.typography.labelSmall,
                                    color = OmTheme.colors.textSecondary, modifier = Modifier.weight(1f))
                                androidx.compose.material3.TextButton(onClick = onCancelPromptEdit) { Text("Cancel edit") }
                            }
                        }
                        AgentComposer(
                            busy = busy,
                            enabled = enabled,
                            onSend = onSend,
                            onStop = onStop,
                            experimental = experimental,
                            // A send the gateway never accepted (failed mint, local Stop, refused POST)
                            // hands its text back here so the composer restores it instead of dropping it.
                            pendingRestore = state.sendRejectedText,
                            pendingRestoreCommandId = state.sendRejectedCommandId,
                            onRestoreConsumed = onAckSendRejected,
                            requestFocus = composerTakesFocus(state),
                            composerGeneration = state.composerGeneration,
                            idlePlaceholder = DailyBriefCopy.composerPrompt(state.conversationOrigin),
                            initialText = state.composer.text,
                            initialArmedCommand = SlashCommand.byId(state.composer.commandId),
                            onDraftChanged = onDraftChanged,
                            onDraftSubmitted = onDraftSubmitted,
                            allowFollowUps = state.controlsAvailable,
                        )
                    }
                }
            }

            val fatal = state.fatalError
            when {
                // A resumed conversation whose transcript is still loading: the surface already
                // switched to the target (id + title); show a skeleton until the messages land
                // rather than the previous conversation or a blank empty state.
                state.transcriptLoading -> Column(Modifier.fillMaxSize()) {
                    AgentTranscriptSkeleton(Modifier.weight(1f))
                    composer()
                }

                // Nothing can be asked in a conversation that is gone, so there is no composer.
                state.conversationMissing -> MissingConversation(onNewConversation)

                // The fatal-error placeholder pins the composer below it (a Column),
                // since there is no transcript to scroll behind it.
                fatal != null -> Column(Modifier.fillMaxSize()) {
                    GatewayErrorView(
                        context = "start the agent",
                        error = fatal,
                        onRetry = onRetry,
                        onOpenSettings = onOpenSettings,
                        modifier = Modifier.weight(1f),
                        onOpenModels = onOpenModels,
                    )
                    composer()
                }

                // The landing backdrop still owns the whole surface. Only the foreground
                // responds to the IME, keeping the mark and headline above the keyboard-raised
                // composer without interrupting the wash behind the translucent pill.
                //
                // A freshly opened anchored thread has no visible turns — the seeded prefix is
                // the whole transcript and is hidden — but it is not a blank chat: it must show
                // the card it is a reply to, so it takes the transcript branch instead.
                state.chat.turns.isEmpty() &&
                    state.terminalFailure == null &&
                    !hasContextCard(state.conversationOrigin) -> {
                    var landingComposerHeightPx by remember { mutableStateOf(0) }
                    val density = LocalDensity.current
                    val imeBottomPx = WindowInsets.ime.getBottom(density)
                    val composerHeightTarget = with(density) {
                        if (imeBottomPx > 0) {
                            (landingComposerHeightPx - imeBottomPx).coerceAtLeast(0).toDp()
                        } else {
                            0.dp
                        }
                    }
                    val composerHeight by animateDpAsState(
                        targetValue = composerHeightTarget,
                        animationSpec = if (composerHeightTarget > 0.dp) snap() else spring(),
                        label = "landingComposerClearance",
                    )
                    LandingBackdrop(Modifier.matchParentSize())
                    AgentEmptyState(
                        Modifier
                            .fillMaxSize()
                            .windowInsetsPadding(WindowInsets.ime)
                            .padding(bottom = composerHeight),
                    )
                    Column(
                        Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .onSizeChanged { landingComposerHeightPx = it.height },
                    ) {
                        composer()
                    }
                }

                else -> {
                    // Measure the floating bottom bar (live research workspace + plan +
                    // composer) so the transcript reserves exactly its height. When the
                    // workspace is live the bar is far taller than the composer alone, and
                    // a static clearance would bury the last messages behind it.
                    var barHeightPx by remember { mutableStateOf(0) }
                    val barInset = with(LocalDensity.current) { barHeightPx.toDp() }
                    Transcript(
                        state = state,
                        onEditPrompt = onEditPrompt,
                        onSendQueuedNow = onSendQueuedNow,
                        catalog = catalog,
                        onFlushEphemeral = onFlushEphemeral,
                        onOpenDocument = onOpenDocument,
                        onOpenWatch = onOpenWatch,
                        modifier = Modifier.fillMaxSize(),
                        bottomInset = (barInset + 16.dp).coerceAtLeast(72.dp),
                        onLoadOlderMessages = onLoadOlderMessages,
                        onOpenTask = onOpenTask,
                        dailyBrief = dailyBrief,
                        onOpenModels = onOpenModels,
                    )
                    Column(
                        Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            // Opaque so the transcript scrolls cleanly behind the bar
                            // instead of bleeding through it (the workspace's own faint
                            // tint sits on top of this).
                            .background(OmTheme.colors.bgPrimary)
                            .onSizeChanged { barHeightPx = it.height },
                    ) {
                        AgentPlanPanel(state.chat.planItems)
                        composer()
                    }
                }
            }

            // Top fade strip: a solid→transparent gradient so the transcript dissolves into the
            // status-bar zone instead of hard-cutting under a nav bar. Suppressed on the
            // landing screen — there is no transcript to dissolve, and left up it would slab
            // flat bgPrimary across the backdrop's gradient.
            if (!showsLanding) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(90.dp)
                        .align(Alignment.TopStart)
                        .background(
                            Brush.verticalGradient(
                                listOf(OmTheme.colors.bgPrimary, OmTheme.colors.bgPrimary.copy(alpha = 0f)),
                            ),
                        ),
                )
            }

            // Floating top buttons: leading menu (hamburger), trailing new-conversation
            // (pencil) and overflow (...) merged into one capsule — new conversation
            // leads, overflow trails, no divider. Each icon keeps an independent
            // 46-dp tap target. Over the fade strip.
            Row(
                Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopStart)
                    .windowInsetsPadding(WindowInsets.statusBars)
                    .padding(start = OmTheme.spacing.sm, end = 10.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                GlassCircleButton(onClick = onOpenMenu, contentDescription = "Menu", modifier = Modifier.testTag("menu.toggle")) {
                    Icon(Icons.Outlined.Menu, contentDescription = null, tint = OmTheme.colors.textPrimary, modifier = Modifier.size(20.dp))
                }
                Spacer(Modifier.weight(1f))
                val showOverflow = state.sessionId != null
                val showNewChat = !isBlankNewConversation(state)
                if (showOverflow || showNewChat) {
                    GlassCapsuleGroup {
                        // Nothing to offer on a conversation that is already blank and new.
                        if (showNewChat) {
                            CapsuleIconButton(onClick = onNewConversation, contentDescription = "New conversation") {
                                Icon(Icons.Outlined.EditNote, contentDescription = null, tint = OmTheme.colors.textPrimary, modifier = Modifier.size(22.dp))
                            }
                        }
                        state.sessionId?.let { conversationId ->
                            val summary = state.conversations.firstOrNull { it.sessionId == conversationId }
                            val pinned = summary?.pinned ?: state.activeConversationPinned
                            // The Morning brief conversation is permanent; the gateway refuses
                            // to delete it, so the menu does not offer to.
                            val deletable = state.conversationOrigin?.isDailyBrief != true &&
                                summary?.deletable != false
                            ConversationActionsMenu(
                                expanded = conversationMenuOpen,
                                pinned = pinned,
                                enabled = conversationId !in state.conversationActionsInFlight,
                                onOpen = { conversationMenuOpen = true },
                                onDismiss = { conversationMenuOpen = false },
                                onTogglePin = {
                                    conversationMenuOpen = false
                                    onTogglePin(conversationId, !pinned)
                                },
                                onDelete = if (deletable) {
                                    {
                                        conversationMenuOpen = false
                                        pendingDeleteId = conversationId
                                    }
                                } else {
                                    null
                                },
                            )
                        }
                    }
                }
            }
        }

        // Right-side reference drawer. Renders its own scrim + slide animation; mounts only
        // once there is something to reference (or while it's animating closed).
        if (hasReferences || showCitations) {
            CitationsDrawer(
                open = showCitations,
                citations = drawerCitations,
                catalog = catalog,
                onClose = { showCitations = false },
                onOpen = { showCitations = true },
                onOpenDocument = { showCitations = false; onOpenDocument(it) },
                records = drawerRecords,
            )
        }
    }

    pendingDeleteId?.let { conversationId ->
        AlertDialog(
            onDismissRequest = { pendingDeleteId = null },
            title = { Text("Delete this chat?") },
            text = { Text("This chat will be permanently deleted.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingDeleteId = null
                        onDeleteConversation(conversationId)
                    },
                ) {
                    Text("Delete", color = OmTheme.colors.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteId = null }) {
                    Text("Cancel")
                }
            },
        )
    }
}

@Composable
private fun ConversationActionsMenu(
    expanded: Boolean,
    pinned: Boolean,
    enabled: Boolean,
    onOpen: () -> Unit,
    onDismiss: () -> Unit,
    onTogglePin: () -> Unit,
    /** Null when the conversation cannot be deleted, which leaves the item out. */
    onDelete: (() -> Unit)?,
) {
    val colors = OmTheme.colors
    Box {
        CapsuleIconButton(
            onClick = onOpen,
            contentDescription = "Conversation options",
            enabled = enabled,
        ) {
            Icon(
                Icons.Outlined.MoreHoriz,
                contentDescription = null,
                tint = colors.textPrimary,
                modifier = Modifier.size(22.dp),
            )
        }
        DropdownMenu(expanded = expanded, onDismissRequest = onDismiss) {
            DropdownMenuItem(
                text = { Text(if (pinned) "Unpin this chat" else "Pin this chat") },
                leadingIcon = { Icon(Icons.Outlined.PushPin, contentDescription = null) },
                onClick = onTogglePin,
            )
            if (onDelete != null) {
                DropdownMenuItem(
                    text = { Text("Delete this chat", color = colors.danger) },
                    leadingIcon = {
                        Icon(Icons.Outlined.Delete, contentDescription = null, tint = colors.danger)
                    },
                    onClick = onDelete,
                )
            }
        }
    }
}

/** Compact, dismissible feedback for a send/stop action that the gateway rejected. */
@Composable
internal fun AgentActionErrorBanner(
    message: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = OmTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .semantics {
                liveRegion = LiveRegionMode.Assertive
                error(message)
            }
            .clip(RoundedCornerShape(12.dp))
            .background(colors.danger.copy(alpha = 0.12f))
            .border(0.5.dp, colors.danger.copy(alpha = 0.45f), RoundedCornerShape(12.dp))
            .padding(start = 12.dp, top = 9.dp, end = 8.dp, bottom = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = message,
            color = colors.danger,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = onDismiss, modifier = Modifier.size(40.dp)) {
            Icon(
                imageVector = Icons.Filled.Close,
                contentDescription = "Dismiss error",
                tint = colors.danger,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

/** The page of a conversation the gateway no longer has, with the way on to a new one. */
@Composable
private fun MissingConversation(onStartNew: () -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxSize().padding(OmTheme.spacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmTheme.spacing.md, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            stringResource(R.string.agent_conversation_missing_title),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
            textAlign = TextAlign.Center,
        )
        Text(
            stringResource(R.string.agent_conversation_missing_detail),
            style = MaterialTheme.typography.bodySmall,
            color = c.textSecondary,
            textAlign = TextAlign.Center,
        )
        Button(onClick = onStartNew) { Text(stringResource(R.string.agent_conversation_missing_start_new)) }
    }
}

@Composable
private fun ContextWindowExceededCard(onNewConversation: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .background(OmTheme.colors.bgSecondary, RoundedCornerShape(16.dp))
            .border(
                1.dp,
                OmTheme.colors.accent.copy(alpha = 0.32f),
                RoundedCornerShape(16.dp),
            )
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = "Context window reached",
            style = MaterialTheme.typography.titleSmall,
            color = OmTheme.colors.textPrimary,
        )
        Text(
            text = "This conversation no longer fits in the selected model's context window. " +
                "Start a new conversation to continue.",
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary,
        )
        Button(onClick = onNewConversation) {
            Text("New conversation")
        }
    }
}

/**
 * Takes the composer's place when a conversation was read from storage because no session could
 * be minted. The transcript above it is complete and scrollable — only continuing the thread is
 * withheld, which is what this says. Retry re-attempts the mint, so the composer returns as soon
 * as the model does, without the reader losing their place.
 *
 * Shaped like [ContextWindowExceededCard] on purpose: both are the same situation to a reader —
 * a conversation they can read but not continue — and they should not look like two different
 * kinds of problem.
 */
@Composable
private fun ReadOnlyConversationCard(reason: String, onRetry: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .background(OmTheme.colors.bgSecondary, RoundedCornerShape(16.dp))
            .border(
                1.dp,
                OmTheme.colors.warning.copy(alpha = 0.32f),
                RoundedCornerShape(16.dp),
            )
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = "Read-only",
            style = MaterialTheme.typography.titleSmall,
            color = OmTheme.colors.textPrimary,
        )
        Text(
            text = reason,
            style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary,
        )
        Button(onClick = onRetry) {
            Text("Retry")
        }
    }
}

/**
 * One shared translucent capsule behind the merged trailing chat actions — the
 * new-conversation button and the overflow menu stay two independent 46-dp tap
 * targets with their own actions. Same fill and rim as the round buttons, drawn
 * as a pill. A single visible action collapses it back toward a circle.
 */
@Composable
private fun GlassCapsuleGroup(
    content: @Composable () -> Unit,
) {
    Row(
        Modifier
            .clip(CircleShape)
            .background(landingPalette.composerFill)
            .border(0.6.dp, landingPalette.composerRim, CircleShape),
        verticalAlignment = Alignment.CenterVertically,
    ) { content() }
}

/** A bare 46-dp tap target for one half of the trailing capsule — the glass lives on the group. */
@Composable
private fun CapsuleIconButton(
    onClick: () -> Unit,
    contentDescription: String,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Box(
        Modifier
            .size(46.dp)
            .semantics { this.contentDescription = contentDescription }
            .clickable(
                enabled = enabled,
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClickLabel = contentDescription,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) { content() }
}

/** A 40-dp translucent glass circle behind a tappable icon — the iOS `GlassCircleButton`. */
@Composable
private fun GlassCircleButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Box(
        modifier
            .size(46.dp)
            .clip(CircleShape)
            .background(landingPalette.composerFill)
            // The same fine blue-gray rim as the composer, so the round chrome and the
            // pill read as one family rather than two borrowed styles.
            .border(0.6.dp, landingPalette.composerRim, CircleShape)
            .semantics { this.contentDescription = contentDescription }
            .clickable(
                enabled = enabled,
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClickLabel = contentDescription,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) { content() }
}

/**
 * A cheap content signature that changes on every streamed token or tool beat, so the working
 * indicator's reveal debounce re-arms during streaming and settles only in a genuine gap. Covers
 * turn/part counts plus the trailing part's growth (text length, tool children/result), which is
 * everything that mutates while a turn is in flight.
 */
private fun agentWorkingRevision(turns: List<AgentTurn>): Int {
    val assistant = turns.lastOrNull() as? AgentTurn.Assistant ?: return turns.size
    var h = turns.size * 31 + assistant.parts.size
    h = h * 31 + when (val tail = assistant.parts.lastOrNull()) {
        is AgentPart.Text -> tail.text.length
        is AgentPart.Thinking -> tail.text.length
        is AgentPart.Tool -> tail.call.children.size * 2 + if (tail.call.result != null) 1 else 0
        else -> 0
    }
    return h
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Modifier.transcriptKeyboardDismissal(): Modifier {
    // Previews, screenshots and the Robolectric interaction tests have no keyboard to drive, and
    // the platform never hands them an insets-animation controller: `imeNestedScroll` would keep
    // requesting one and swallow every backward scroll meanwhile, so a semantics "scroll
    // backward" there never moves the list.
    if (LocalInspectionMode.current) return this
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return imeNestedScroll()

    val keyboardController = LocalSoftwareKeyboardController.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val imeVisible = WindowInsets.isImeVisible
    val connection = remember(keyboardController, touchSlop, imeVisible) {
        KeyboardDismissNestedScrollConnection(touchSlop) {
            if (imeVisible) keyboardController?.hide()
        }
    }
    return nestedScroll(connection)
}

@Composable
private fun Transcript(
    state: AgentCoordinator.UiState,
    onEditPrompt: (String) -> Unit,
    onSendQueuedNow: (List<String>) -> Unit,
    catalog: SourceCatalog,
    onFlushEphemeral: (String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenWatch: ((String) -> Unit)?,
    onOpenModels: () -> Unit,
    modifier: Modifier = Modifier,
    bottomInset: Dp = 140.dp,
    onLoadOlderMessages: () -> Unit = {},
    onOpenTask: (String) -> Unit = {},
    dailyBrief: DailyBriefContext = DailyBriefContext(),
) {
    val turns = state.chat.turns
    // An anchored thread pins its origin card above the pagination sentinel, so the number of
    // rows ahead of the first turn is not fixed. Everything that indexes into the list — the
    // initial scroll position and the prepend anchor — counts from here.
    val originCard = state.conversationOrigin.takeIf { hasContextCard(it) }
    val leadingItemCount = if (originCard != null) 2 else 1

    // The Morning brief conversation groups its turns by day under each brief; every other
    // conversation lists them as bubbles.
    val briefOrigin = state.conversationOrigin?.takeIf { it.isDailyBrief }
    val briefConversationId = state.sessionId.takeIf { briefOrigin != null }
    val brief = briefConversationId?.let { id ->
        rememberDailyBriefHolder(id, dailyBrief.loader, dailyBrief.preloaded, dailyBrief.reactions)
            .also { holder -> if (holder.view.latestId == null) holder.observeLatest(briefOrigin?.latestDailyBrief) }
    }
    LaunchedEffect(brief, briefOrigin?.latestDailyBrief) { brief?.observeLatest(briefOrigin?.latestDailyBrief) }
    val briefRows = if (brief != null && briefOrigin != null) {
        DailyBriefRow.of(DailyBriefTranscript.of(turns, briefOrigin.briefs), brief.view)
    } else {
        null
    }
    val rowKeys = briefRows?.map { it.key } ?: turns.map { it.id }

    // A finished reply opens at its own top (TranscriptReadingAnchor); anything else opens on
    // the newest row and follows the bottom from there. Opening on a late row also keeps initial
    // composition from being mistaken for a reader reaching the older-history boundary. An
    // anchored thread nobody has replied to yet has no turns at all, and its card is the whole
    // screen — so that one starts at the top rather than one row past it.
    val foreground = LocalLifecycleOwner.current.lifecycle.currentStateAsState().value
        .isAtLeast(Lifecycle.State.STARTED)
    fun anchorRowIndex(turnId: String): Int? {
        val row = if (briefRows != null) {
            TranscriptReadingAnchor.briefRowIndex(briefRows, turnId)
        } else {
            turns.indexOfFirst { it.id == turnId }.takeIf { it >= 0 }
        }
        return row?.plus(leadingItemCount)
    }
    val opening = remember {
        TranscriptReadingAnchor.step(turns, state.chat.busy, foreground, TranscriptReadingAnchor.Memory())
    }
    val openingIndex = (opening.placement as? TranscriptReadingAnchor.Placement.Reply)?.let { anchorRowIndex(it.turnId) }
    var anchorMemory by remember { mutableStateOf(opening.memory) }
    // True while the reader sits at the top of a reply with more of it below: bottom-following
    // stays off until they reach the end themselves.
    var holdingAnchor by remember { mutableStateOf(openingIndex != null) }
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = when {
            openingIndex != null -> openingIndex
            turns.isEmpty() -> 0
            else -> rowKeys.size + leadingItemCount - 1
        },
    )
    val scope = rememberCoroutineScope()
    val prependAnchor = rememberPrependPagingAnchor()
    // Frozen to "stuck" under a Preview/Roborazzi capture so the scroll-chevron's
    // AnimatedVisibility can't flip as layout settles (an in-flight enter/exit animation
    // never idles and hangs the native capture).
    val inInspection = LocalInspectionMode.current

    // Whether the transcript is "stuck to the bottom" — the user is reading the latest
    // content. Derived from the list state: we are stuck when the last item is within a
    // couple of slots of the viewport's last visible item. While stuck, new tokens scroll
    // the view down to follow; once the user scrolls up, following stops (and the chevron
    // appears). Mirrors the iOS BottomStickController.
    val stickToBottom by remember(inInspection) {
        derivedStateOf {
            if (inInspection) return@derivedStateOf true
            val info = listState.layoutInfo
            val total = info.totalItemsCount
            if (total == 0) return@derivedStateOf true
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            lastVisible >= total - 2
        }
    }
    val followingBottom = stickToBottom && (!holdingAnchor || inInspection)

    // One effect places the transcript after every change, so a reply being placed and the
    // bottom-follow never race. A reload (the app returning to the foreground) can bring a reply
    // the reader has not been placed on; it is placed like an opening one. A send or a busy agent
    // hands the transcript back to bottom-following, which follows while stuck to the bottom and
    // not held at a reply's top: once per new turn, streamed part or queued message.
    val lastAssistantParts = (turns.lastOrNull() as? AgentTurn.Assistant)?.parts?.size ?: 0
    val followKey = Triple(turns.size, lastAssistantParts, queuedConversationText(state.visibleQueuedMessages))
    var followedKey by remember { mutableStateOf<Any?>(null) }
    LaunchedEffect(turns.lastOrNull(), state.chat.busy, foreground, followKey) {
        val step = TranscriptReadingAnchor.step(turns, state.chat.busy, foreground, anchorMemory)
        anchorMemory = step.memory
        val contentChanged = followKey != followedKey
        followedKey = followKey
        when (val placement = step.placement) {
            is TranscriptReadingAnchor.Placement.Reply -> {
                val index = anchorRowIndex(placement.turnId)
                if (index != null && !inInspection) {
                    listState.scrollToItem(index)
                    holdingAnchor = listState.canScrollForward
                }
                return@LaunchedEffect
            }
            TranscriptReadingAnchor.Placement.FollowBottom -> holdingAnchor = false
            TranscriptReadingAnchor.Placement.Keep -> Unit
        }
        if (contentChanged && stickToBottom && !holdingAnchor && !inInspection) {
            // Outside this effect, so the next streamed token does not cut the scroll short, and a
            // frame on, so the list has laid out the rows that just arrived.
            scope.launch {
                withFrameNanos { }
                val last = listState.layoutInfo.totalItemsCount - 1
                if (last >= 0) listState.animateScrollToItem(last)
            }
        }
    }
    // The hold ends once the reader reaches the end of the transcript, which is at once when
    // the reply fits on screen.
    LaunchedEffect(holdingAnchor) {
        if (!holdingAnchor) return@LaunchedEffect
        snapshotFlow { listState.layoutInfo.totalItemsCount > 0 && !listState.canScrollForward }.first { it }
        holdingAnchor = false
    }

    LaunchedEffect(state.transcriptPrependVersion) {
        if (!inInspection) {
            prependAnchor.restore(
                completedVersion = state.transcriptPrependVersion,
                listState = listState,
                orderedKeys = rowKeys,
                leadingItemCount = leadingItemCount,
            )
        }
    }

    /** Open or fold an earlier day; an opened day is brought up to its separator. */
    fun toggleDay(ref: DailyBriefMessageRef) {
        val holder = brief ?: return
        val opening = !holder.view.isOpen(ref)
        holder.toggleDay(ref)
        if (!opening) return
        scope.launch {
            withFrameNanos { }
            val index = DailyBriefRow.of(DailyBriefTranscript.of(state.chat.turns, briefOrigin?.briefs.orEmpty()), holder.view)
                .indexOfFirst { it.key == DailyBriefRow.separatorKey(ref) }
            if (index >= 0) listState.animateScrollToItem(index + leadingItemCount)
        }
    }

    @Composable
    fun Bubble(turn: AgentTurn) {
        when (turn) {
            is AgentTurn.User -> ConversationMessageActions(
                text = turn.text,
                actionLabel = "Edit and resend",
                alignMenuEnd = true,
                onAction = if (state.canCompose) ({ onEditPrompt(turn.text) }) else null,
            ) { UserBubble(turn.text) }
            is AgentTurn.Assistant -> {
                val presented = clarificationPresentation(turn, state.controls.pendingClarification?.id.takeIf { state.terminalFailure == null && state.liveSessionMissingReason == null })
                ConversationMessageActions(
                    text = turn.parts.filterIsInstance<AgentPart.Text>().joinToString("\n\n") { it.text },
                ) {
                    AssistantTurn(
                        presented, catalog, onFlushEphemeral, onOpenDocument,
                        citations = state.chat.citations,
                        isStreaming = state.chat.isTurnStreaming(turn),
                        onOpenModels = onOpenModels,
                    )
                }
            }
        }
    }

    // Turn-level "still working" dots: eligible when the turn is in flight with a static trailing
    // part (no per-item spinner/shimmer of its own). The revision changes on every streamed token,
    // so the reveal debounce re-arms mid-stream and settles only in a real gap — always composed
    // here (not gated) so the debounce runs continuously, and its `revealed` result gates the
    // LazyColumn item below. Mirrors the iOS AgentWorkingIndicator wiring.
    val workingActive = AgentReducer.workingIndicatorActive(state.chat)
    val workingRevision = agentWorkingRevision(turns)
    val workingRevealed = rememberWorkingDotsRevealed(active = workingActive, revision = workingRevision)

    Box(modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .transcriptKeyboardDismissal(),
            contentPadding = PaddingValues(
                start = OmTheme.spacing.lg,
                end = OmTheme.spacing.lg,
                top = 108.dp,
                // Clearance so the last message scrolls fully above the floating
                // bottom bar (composer + plan + the live research workspace) instead of
                // resting behind it — measured by the caller so it grows with the bar.
                bottom = bottomInset,
            ),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (originCard != null) {
                item(key = "transcript-origin") {
                    ConversationOriginCard(originCard, onOpenWatch = onOpenWatch, onOpenTask = onOpenTask)
                }
            }
            item(key = "transcript-pagination") {
                if (!state.chat.busy) {
                    ListPagingFooter(
                        listState = listState,
                        boundaryKey = "transcript-pagination",
                        paging = state.transcriptPaging,
                        loadAction = "earlier messages",
                        onLoadMore = {
                            prependAnchor.capture(
                                currentVersion = state.transcriptPrependVersion,
                                listState = listState,
                                eligibleKeys = rowKeys.toHashSet(),
                            )
                            onLoadOlderMessages()
                        },
                    )
                }
            }
            if (briefRows != null && brief != null && briefConversationId != null) {
                items(briefRows, key = { it.key }, contentType = { it::class }) { row ->
                    DailyBriefRowContent(
                        row = row,
                        holder = brief,
                        context = dailyBrief,
                        catalog = catalog,
                        onToggleDay = ::toggleDay,
                        onRetry = { day -> scope.launch { brief.retry(day) } },
                        onOpenDocument = onOpenDocument,
                        onOpenTask = onOpenTask,
                        bubble = { Bubble(it) },
                    )
                }
            } else {
                items(turns, key = { it.id }) { turn -> Bubble(turn) }
            }
            if (state.visibleQueuedMessages.any { it.status == "queued" }) {
                item(key = "queued-messages") { QueuedConversationBubble(state, onSendQueuedNow) }
            }
            // The item is added only once the dots have actually revealed (a genuine quiet gap),
            // so a hidden/debouncing indicator never leaves an empty inter-item slot.
            if (workingRevealed) {
                item(key = "working") { AgentSwing() }
            }
        }

        // Floating scroll-to-bottom chevron, centred above the composer. Shown whenever the
        // transcript is not following the bottom — scrolled away, or held at a reply's top;
        // tapping it re-arms the stick flag by jumping to the end of the last item. Mirrors the
        // iOS scrollToBottom chevron.
        AnimatedVisibility(
            visible = !followingBottom,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 96.dp),
            enter = fadeIn(),
            exit = fadeOut(),
        ) {
            GlassCircleButton(
                onClick = {
                    scope.launch {
                        holdingAnchor = false
                        listState.animateScrollToItem((listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0))
                        // A last item taller than the viewport is shown to its end, not its top.
                        val info = listState.layoutInfo
                        val last = info.visibleItemsInfo.lastOrNull() ?: return@launch
                        val overflow = last.offset + last.size - (info.viewportEndOffset - info.afterContentPadding)
                        if (overflow > 0) listState.animateScrollBy(overflow.toFloat())
                    }
                },
                contentDescription = "Scroll to latest",
            ) {
                Icon(
                    Icons.Outlined.KeyboardArrowDown,
                    contentDescription = null,
                    tint = OmTheme.colors.textPrimary,
                    modifier = Modifier.size(22.dp),
                )
            }
        }
    }
}

/**
 * The landing screen: the Omnesis mark over a layered wash, a short headline, nothing else.
 *
 * The mark aims for [LANDING_MARK_CENTRE_Y], then the whole block shifts up and the mark scales
 * down only when the available height requires it. Measuring the headline first keeps both
 * elements inside the height left above the composer without a layout-mode discontinuity. The
 * caller owns the full-screen backdrop, so the wash remains continuous behind the composer.
 */
@Composable
private fun AgentEmptyState(modifier: Modifier = Modifier) {
    Layout(
        modifier = modifier,
        content = {
            OmnesisMarkGlyph(Modifier.testTag("agentLandingMark"))
            Text(
                "Ask Omnesis about your corpus",
                style = MaterialTheme.typography.titleLarge.copy(
                    fontSize = 21.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = OmTheme.colors.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 2,
            )
        },
    ) { measurables, constraints ->
        val horizontalInset = 28.dp.roundToPx() * 2
        val headline = measurables[1].measure(
            Constraints(
                maxWidth = (constraints.maxWidth - horizontalInset).coerceAtLeast(0),
                maxHeight = constraints.maxHeight,
            ),
        )
        val preferredGap = 22.dp.roundToPx()
        val gap = preferredGap.coerceAtMost(
            (constraints.maxHeight - headline.height).coerceAtLeast(0),
        )
        val mark = measurables[0].measure(
            Constraints(
                maxWidth = constraints.maxWidth,
                maxHeight = (constraints.maxHeight - headline.height - gap).coerceAtLeast(0),
            ),
        )
        val blockHeight = mark.height + gap + headline.height
        val desiredTop =
            (constraints.maxHeight * LANDING_MARK_CENTRE_Y - mark.height / 2f).toInt()
        val top = desiredTop.coerceIn(0, (constraints.maxHeight - blockHeight).coerceAtLeast(0))

        layout(constraints.maxWidth, constraints.maxHeight) {
            mark.placeRelative((constraints.maxWidth - mark.width) / 2, top)
            headline.placeRelative(
                (constraints.maxWidth - headline.width) / 2,
                top + mark.height + gap,
            )
        }
    }
}

// --- previews ---

private fun previewState(): AgentCoordinator.UiState {
    val ref = AgentDocRef(documentId = "d1", sourceId = "notes:local", title = "Q4 budget review")
    val turns = listOf(
        AgentTurn.User("u1", "What did we decide about the Q4 budget?"),
        AgentTurn.Assistant(
            id = "a1",
            parts = listOf(
                AgentPart.Thinking("Searching the corpus for budget notes…"),
                AgentPart.Tool(
                    AgentToolCall(
                        toolCallId = "t1", tool = "search_documents", argsSummary = "Q4 budget", argsKnown = true,
                        result = AgentToolResult.SearchResults(query = "Q4 budget", results = listOf(ref)),
                        tailDismissed = true,
                    ),
                ),
                AgentPart.Text("You agreed to hold spend flat and revisit headcount in **January**. The note is here:"),
                AgentPart.Tool(
                    AgentToolCall(
                        toolCallId = "t2", tool = "fetch_document", argsSummary = "d1", argsKnown = true,
                        result = AgentToolResult.DocumentResult(ref = ref),
                    ),
                ),
            ),
            citationCount = 1,
        ),
    )
    return AgentCoordinator.UiState(
        chat = AgentChatState(turns = turns, busy = false),
        sessionId = "s1",
        title = "Q4 budget review",
        model = "claude (haiku)",
        hasClient = true,
        conversations = listOf(
            ConversationSummary(sessionId = "s1", title = "Q4 budget review", messageCount = 4),
            ConversationSummary(sessionId = "s2", title = "Marathon training plan", messageCount = 8),
        ),
    )
}

@Preview(name = "Agent · transcript · dark")
@Composable
private fun AgentPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        AgentContent(
            state = previewState().copy(
                chat = previewState().chat.copy(
                    busy = true,
                    planItems = listOf(
                        AgentPlanItem("p1", "Search budget notes", "done"),
                        AgentPlanItem("p2", "Summarise the decision", "in_progress"),
                        AgentPlanItem("p3", "Cite the source", "pending"),
                    ),
                ),
            ),
            catalog = SourceCatalog(),
            onOpenMenu = {}, onSend = { _, _ -> }, onStop = {}, onRetry = {}, onNewConversation = {},
            onFlushEphemeral = {}, onOpenDocument = {},
        )
    }
}

@Preview(name = "Agent · empty · dark")
@Composable
private fun AgentPreviewEmpty() {
    OmnesisTheme(darkTheme = true) {
        AgentContent(
            state = AgentCoordinator.UiState(sessionId = "s1", hasClient = true),
            catalog = SourceCatalog(),
            onOpenMenu = {}, onSend = { _, _ -> }, onStop = {}, onRetry = {}, onNewConversation = {},
            onFlushEphemeral = {}, onOpenDocument = {},
        )
    }
}

// Live thinking indicator: an in-flight turn whose trailing part is a thinking
// block. Renders the animated "Thinking" row (chevron + shimmer + dots).
private val previewThinkingLiveTurn = AgentTurn.Assistant(
    id = "a-think-live",
    parts = listOf(
        AgentPart.Thinking(
            "The user wants the Q4 audit vendor. Let me search the engagement letter, then cross-check the invoice dates before answering.",
        ),
    ),
    stopReason = null,
)

// Completed turn that reasoned first: the thinking block is no longer live, so
// only the answer remains.
private val previewThinkingDoneTurn = AgentTurn.Assistant(
    id = "a-think-done",
    parts = listOf(
        AgentPart.Thinking("Let me search the engagement letter first."),
        AgentPart.Text("The Q4 audit was handled by **Studio Northstar**."),
    ),
    stopReason = "end_turn",
)

@Composable
private fun ThinkingTurnPreview(turn: AgentTurn.Assistant, dark: Boolean) {
    OmnesisTheme(darkTheme = dark) {
        Box(Modifier.background(OmTheme.colors.bgPrimary).padding(16.dp)) {
            AssistantTurn(turn, catalog = SourceCatalog(), onFlushEphemeral = {}, onOpenDocument = {})
        }
    }
}

@Preview(name = "Agent · thinking live · dark")
@Composable
private fun AgentThinkingLivePreviewDark() {
    ThinkingTurnPreview(previewThinkingLiveTurn, dark = true)
}

@Preview(name = "Agent · thinking live · light")
@Composable
private fun AgentThinkingLivePreviewLight() {
    ThinkingTurnPreview(previewThinkingLiveTurn, dark = false)
}

@Preview(name = "Agent · thinking done · dark")
@Composable
private fun AgentThinkingDonePreviewDark() {
    ThinkingTurnPreview(previewThinkingDoneTurn, dark = true)
}

@Preview(name = "Agent · thinking done · light")
@Composable
private fun AgentThinkingDonePreviewLight() {
    ThinkingTurnPreview(previewThinkingDoneTurn, dark = false)
}
