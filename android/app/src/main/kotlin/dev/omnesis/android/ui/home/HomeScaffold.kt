// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import dev.omnesis.android.feature.recording.ui.RecordingRestoreNotice
import dev.omnesis.android.feature.recording.ui.recordingRestoreNotice
import dev.omnesis.android.session.ReconnectedNotice
import dev.omnesis.android.notifications.NotificationApprovalKind
import android.net.Uri
import dev.omnesis.android.BuildConfig
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.Modifier
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.omnesis.android.ui.agent.AgentScreen
import dev.omnesis.android.access.AccessAuthorizationPairingIdentity
import dev.omnesis.android.ui.access.AccessAuthorizationScreen
import dev.omnesis.android.access.PairingPendingRequests
import dev.omnesis.android.ui.access.AccessPendingRequestBanner
import dev.omnesis.android.ui.access.PairingRequestBanner
import dev.omnesis.android.ui.common.GlobalHealthWarningBanner
import dev.omnesis.android.ui.common.NotificationSetupIssue
import dev.omnesis.android.ui.common.showsNotificationIssueGlobally
import dev.omnesis.android.ui.common.NotificationWarningDismissal
import dev.omnesis.android.ui.common.notificationSetupIssue
import dev.omnesis.android.ui.capture.CaptureScreen
import dev.omnesis.android.ui.capture.CaptureSurface
import dev.omnesis.android.ui.devannotate.DevAnnotationDialog
import dev.omnesis.android.ui.devannotate.ShakeToAnnotate
import dev.omnesis.android.ui.devannotate.devTargetForRoute
import dev.omnesis.android.ui.devices.DevicesScreen
import dev.omnesis.android.ui.devices.DeviceApprovalsSheet
import dev.omnesis.android.ui.devices.TailscaleJoinRequestsViewModel
import dev.omnesis.android.ui.document.DocumentAccessScreen
import dev.omnesis.android.ui.document.DOCUMENT_ITEM_ARGUMENT
import dev.omnesis.android.ui.document.DocumentDetailScreen
import dev.omnesis.android.ui.document.documentRoute
import dev.omnesis.android.ui.models.BackendDetailScreen
import dev.omnesis.android.ui.models.BackendsScreen
import dev.omnesis.android.ui.models.ClaudeCodeScreen
import dev.omnesis.android.ui.models.CodexScreen
import dev.omnesis.android.ui.models.ProviderKeyScreen
import dev.omnesis.android.ui.models.ModelsScreen
import dev.omnesis.android.ui.notes.NotesHistoryScreen
import dev.omnesis.android.ui.notes.PendingNotesSheet
import dev.omnesis.android.notes.PENDING_WARNING_AGE
import dev.omnesis.android.notes.pendingNoteNeedsAttention
import dev.omnesis.android.ui.people.MergeCandidatesScreen
import dev.omnesis.android.ui.people.MergeRulesScreen
import dev.omnesis.android.ui.people.PeopleScreen
import dev.omnesis.android.ui.people.PersonDetailScreen
import dev.omnesis.android.ui.privacy.DirectAuditDetailScreen
import dev.omnesis.android.ui.privacy.PrivacyApprovalScreen
import dev.omnesis.android.ui.privacy.PrivacyExchangeDetailScreen
import dev.omnesis.android.ui.privacy.ApprovalHookScreen
import dev.omnesis.android.ui.privacy.PoliciesListScreen
import dev.omnesis.android.ui.privacy.PrivacyPolicyScreen
import dev.omnesis.android.feature.recording.ui.RecordingRestoreReviewScreen
import dev.omnesis.android.feature.recording.ui.RecordingScreen
import dev.omnesis.android.feature.recording.ui.RecordingSpeakersScreen
import dev.omnesis.android.feature.recording.ui.RecordingSpeakersViewModel
import dev.omnesis.android.feature.recording.ui.RecordingVoicesScreen
import dev.omnesis.android.ui.watches.WatchCompilingScreen
import dev.omnesis.android.ui.watches.WatchDetailScreen
import dev.omnesis.android.ui.watches.WatchesScreen
import dev.omnesis.android.ui.privacy.PrivacyScreen
import dev.omnesis.android.ui.privacy.PrivacySubscriptionApprovalScreen
import dev.omnesis.android.ui.search.SearchScreen
import dev.omnesis.android.ui.tasks.TasksScreen
import dev.omnesis.android.ui.settings.CloudAccountScreen
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsHomeScreen
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsNavigation
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScreen
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScreenHost
import dev.omnesis.android.ui.settings.SettingsScreen
import dev.omnesis.android.setup.flow.PhoneSetupEntry
import dev.omnesis.android.ui.phonesetup.PhoneSetupScreen
import dev.omnesis.android.ui.sources.SourceAboutScreen
import dev.omnesis.android.ui.sources.SourceDetailScreen
import dev.omnesis.android.ui.sources.SourceRecentScreen
import dev.omnesis.android.ui.sources.SourceSettingsScreen
import dev.omnesis.android.ui.sources.WebCaptureScreen
import dev.omnesis.android.ui.sources.SourcesScreen
import dev.omnesis.android.ui.sources.add.ADD_SOURCE_TYPE
import dev.omnesis.android.ui.sources.add.AddSourceScreen
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.Instant

/**
 * Paired-state shell. A full-screen, scrim-less main menu drawer (the iOS
 * `MainMenuDrawer` port) slides in from the leading edge over the destination nav graph.
 * The agent is the start destination; the drawer's "New conversation" / conversation rows
 * drive the singleton AgentCoordinator and bring the agent surface forward.
 */
@Composable
fun HomeScaffold(
    vm: HomeViewModel = hiltViewModel(),
    nav: NavHostController = rememberNavController(),
    tailscaleJoins: TailscaleJoinRequestsViewModel = hiltViewModel(),
    /** A re-pair that just landed here; shown above every screen until dismissed. */
    reconnectedNotice: ReconnectedNotice? = null,
    onDismissReconnectedNotice: () -> Unit = {},
) {
    if (reconnectedNotice != null) {
        LaunchedEffect(reconnectedNotice) {
            delay(RECONNECTED_BANNER_MILLIS)
            onDismissReconnectedNotice()
        }
    }
    val connection by vm.connection.collectAsStateWithLifecycle()
    val agentState by vm.agentState.collectAsStateWithLifecycle()
    val modelHealth by vm.modelHealth.collectAsStateWithLifecycle()
    val lab by vm.lab.collectAsStateWithLifecycle()
    val labAvailable by vm.labAvailable.collectAsStateWithLifecycle()
    val recordingsVisible by vm.recordingsVisible.collectAsStateWithLifecycle()
    val tasksAvailable by vm.tasksAvailable.collectAsStateWithLifecycle()
    val noteAgent by vm.noteAgent.collectAsStateWithLifecycle()
    val tasksTodayCount by vm.tasksTodayCount.collectAsStateWithLifecycle()
    val pendingDecisions by vm.pendingDecisions.collectAsStateWithLifecycle()
    val pendingApprovalToPresent by vm.pendingApprovalToPresent.collectAsStateWithLifecycle()
    val captureRequest by vm.captureRequest.collectAsStateWithLifecycle()
    val searchRequest by vm.searchRequest.collectAsStateWithLifecycle()
    val taskWidgetRequest by vm.taskWidgetRequest.collectAsStateWithLifecycle()
    val privacyApprovalRequest by vm.privacyApprovalRequest.collectAsStateWithLifecycle()
    val accessAuthorizationRequest by vm.accessAuthorizationRequest.collectAsStateWithLifecycle()
    val agentConversationRequest by vm.agentConversationRequest.collectAsStateWithLifecycle()
    val watchFiringRequest by vm.watchFiringRequest.collectAsStateWithLifecycle()
    val documentItemRequest by vm.documentItemRequest.collectAsStateWithLifecycle()
    val sourcePermissionRequest by vm.sourcePermissionRequest.collectAsStateWithLifecycle()
    val remoteSourcePermissionRequest by vm.remoteSourcePermissionRequest.collectAsStateWithLifecycle()
    val devicesRequest by vm.devicesRequest.collectAsStateWithLifecycle()
    val pairingRequestsRequest by vm.pairingRequestsRequest.collectAsStateWithLifecycle()
    val pairingPending by vm.pairingPending.collectAsStateWithLifecycle()
    val pairingPendingNudge by vm.pairingPendingNudge.collectAsStateWithLifecycle()
    var showDeviceApprovals by rememberSaveable { mutableStateOf(false) }
    val tailscaleJoinRequest by vm.tailscaleJoinRequestsRequest.collectAsStateWithLifecycle()
    // The sign-in request a notification named, listed first when the sheet opens.
    var pairingFocus by rememberSaveable { mutableStateOf<String?>(null) }
    val pendingNotes by vm.pendingNotes.collectAsStateWithLifecycle()
    val permissionHealth by vm.permissionHealthState.collectAsStateWithLifecycle()
    val notificationHealth by vm.notificationHealth.collectAsStateWithLifecycle()
    val pushPlan by vm.pushPlan.collectAsStateWithLifecycle()
    val pushRegistrationFailed by vm.pushRegistrationFailed.collectAsStateWithLifecycle()
    val accessPending by vm.accessPending.collectAsStateWithLifecycle()
    val developerMode by vm.developerEnabled.collectAsStateWithLifecycle()
    // While phone setup presents (opened from Settings), every launch and offer below waits for it.
    val setupPresenting by vm.setupPresenting.collectAsStateWithLifecycle()
    val backStackEntry = nav.currentBackStackEntryAsState().value
    val currentRoute = backStackEntry?.destination?.route
    // Reading the policy named by a review is part of deciding that review.
    val approvalContextEntry = when {
        currentRoute == ANSWER_APPROVAL_ROUTE || currentRoute == WATCH_REQUEST_ROUTE -> backStackEntry
        currentRoute == POLICY_ROUTE_PATTERN &&
            nav.previousBackStackEntry?.destination?.route in setOf(ANSWER_APPROVAL_ROUTE, WATCH_REQUEST_ROUTE) ->
            nav.previousBackStackEntry
        else -> null
    }
    // The decision in front, by its key: an approval (or the policy it names), or a compiling
    // request's page, which opens its own decision when it settles.
    val reviewingKey = decisionScreenKey(approvalContextEntry?.destination?.route ?: currentRoute) { name ->
        (approvalContextEntry ?: backStackEntry)?.arguments?.getString(name)
    }
    LaunchedEffect(currentRoute, tasksAvailable, lab.watches) {
        if ((currentRoute == "tasks" && !tasksAvailable) ||
            (currentRoute?.startsWith("watches") == true && !lab.watches)) {
            nav.navigate("agent") { popUpTo("agent") { inclusive = false }; launchSingleTop = true }
        }
    }


    // Dismissible notification warning: one visible epoch per disabled spell.
    // Persisted so a relaunch does not resurface it; cleared when the app
    // observes healthy delivery again. Only the disabled-delivery issue is
    // dismissible — setup problems keep showing until fixed.
    val appContext = LocalContext.current
    var notificationWarningDismissed by remember {
        mutableStateOf(NotificationWarningDismissal.isDismissed(appContext))
    }
    LaunchedEffect(notificationHealth) {
        if (NotificationWarningDismissal.shouldResetDismissal(notificationHealth) &&
            notificationWarningDismissed
        ) {
            NotificationWarningDismissal.setDismissed(appContext, false)
            notificationWarningDismissed = false
        }
    }
    val notificationIssue = notificationSetupIssue(
        vm.pushConfigured,
        pushPlan,
        notificationHealth,
        pushRegistrationFailed,
    )
    val notificationNeedsAttention =
        showsNotificationIssueGlobally(notificationIssue, notificationWarningDismissed)
    val dismissNotificationWarning: (() -> Unit)? =
        if (notificationIssue == NotificationSetupIssue.PERMISSION && !notificationWarningDismissed) {
            {
                NotificationWarningDismissal.setDismissed(appContext, true)
                notificationWarningDismissed = true
            }
        } else {
            null
        }

    var drawerOpen by remember { mutableStateOf(false) }
    var pendingSheetOpen by remember { mutableStateOf(false) }
    var focusedSourcePermissionId by rememberSaveable { mutableStateOf<String?>(null) }
    var focusedDeviceId by rememberSaveable { mutableStateOf<String?>(null) }
    var attentionNow by remember { mutableStateOf(Instant.now()) }
    // Shake-to-annotate (developer mode only): shaking the phone opens a
    // composer targeting whatever is on screen — the iOS gesture's Android
    // analogue.
    var devAnnotationOpen by rememberSaveable { mutableStateOf(false) }
    ShakeToAnnotate(enabled = developerMode) { devAnnotationOpen = true }
    if (devAnnotationOpen) {
        // Snapshot the target when the dialog opens (not on every
        // recomposition) so navigation underneath can't retarget the note —
        // and its label — while the operator types.
        val devTarget = remember {
            devTargetForRoute(
                route = currentRoute,
                documentId = backStackEntry?.arguments?.getString("id"),
                agentSessionId = agentState.sessionId,
            )
        }
        DevAnnotationDialog(
            target = devTarget,
            fileNote = { note -> vm.fileDevAnnotation(devTarget, note) },
            onClose = { devAnnotationOpen = false },
        )
    }

    fun openDrawer() {
        drawerOpen = true
        // Pull a fresh conversation list and unread count each time the menu is shown:
        // neither is pushed, so revealing the menu is the moment to ask.
        vm.refreshConversations()
        vm.refreshGatewayStatus()
        vm.refreshPrivacyPending()
        vm.refreshAccessPending()
        vm.refreshPairingPending()
        vm.refreshTasksCount()
    }
    fun closeDrawer() {
        drawerOpen = false
    }

    fun navigateTo(route: String) {
        closeDrawer()
        if (currentRoute != route) {
            nav.navigate(route) {
                popUpTo(nav.graph.startDestinationId) { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        }
    }

    fun openSettingsChild(route: String) {
        closeDrawer()
        nav.navigateToSettingsChild(route)
    }

    fun bringAgentForward() {
        if (currentRoute != "agent") {
            nav.navigate("agent") {
                popUpTo(nav.graph.startDestinationId) { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        }
    }

    // Reachable from the "Open Settings" affordance on any full-screen gateway error.
    val openSettings: () -> Unit = {
        focusedSourcePermissionId = null
        focusedDeviceId = null
        nav.navigate("settings") { launchSingleTop = true }
    }

    // Reachable from the agent's first-run "no model assigned" state. Preserve Settings as
    // the Models screen's parent so both toolbar and system Back return to the expected place.
    val openModels: () -> Unit = {
        openSettingsChild(MODELS_ROUTE)
    }
    val openPrivacyExchange: (String, String) -> Unit = { conversationId, taskId ->
        val route = privacyExchangeRoute(conversationId, taskId)
        if (!nav.popBackStack(route, inclusive = false)) nav.navigate(route)
    }
    // The policy an exchange was reviewed under opens on top of that exchange, so Back
    // returns to the exchange rather than to Settings.
    val openPolicy: (String, String?) -> Unit = { familyId, name ->
        nav.navigate(policyRoute(familyId, name)) { launchSingleTop = true }
    }

    fun openCapture(surface: String) {
        closeDrawer()
        nav.navigate("capture?surface=$surface") {
            // External launches own a fresh listening session; keep an existing draft underneath.
            launchSingleTop = !CaptureSurface.unified(surface)
        }
    }

    // Central app lifecycle policy. This lives above the nav graph rather than in AgentScreen:
    // foregrounding from Settings/Search still restores the exact recent agent surface, while a
    // missing, future, or hour-old snapshot starts a focused blank conversation. Explicit launch
    // intents are already represented by the buses below and always own navigation.
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                vm.refreshGatewayStatus()
                delay(30_000)
            }
        }
    }
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            vm.observePrivacyApprovals()
        }
    }
    val latestHasExplicitLaunch by rememberUpdatedState(
        captureRequest != null || searchRequest != null || taskWidgetRequest != null || privacyApprovalRequest != null ||
            accessAuthorizationRequest != null ||
            agentConversationRequest != null || watchFiringRequest != null || documentItemRequest != null ||
            sourcePermissionRequest != null || remoteSourcePermissionRequest != null || devicesRequest != null ||
            pairingRequestsRequest != null || tailscaleJoinRequest != null,
    )
    val latestAgentRouteActive by rememberUpdatedState(currentRoute == "agent")
    val latestApprovalRouteActive by rememberUpdatedState(approvalContextEntry != null)
    val latestRestoreForeground by rememberUpdatedState(
        newValue = {
            val destination = vm.foregroundDestination()
            when (destination) {
                is AppForegroundDestination.Conversation ->
                    vm.resumeConversation(destination.id, automatic = true)
                AppForegroundDestination.FreshConversation -> vm.newConversation()
                AppForegroundDestination.PreserveCurrent -> Unit
            }
            if (destination != AppForegroundDestination.PreserveCurrent) {
                bringAgentForward()
            }
        },
    )
    // Set when the app came to the foreground while phone setup presented; the restore runs once it closes.
    var foregroundRestoreDeferred by remember { mutableStateOf(false) }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    // Becoming active reads the decision queue, so the menu badge is current
                    // however the app was opened. Unless the launch names its own destination
                    // it also offers the held answer: a decision nobody has made is the one
                    // thing worth interrupting for. The read is asynchronous, so the agent
                    // surface is still restored underneath and the approval, when there is
                    // one, is navigated to on top of it.
                    vm.onForegroundStarted(explicitLaunchPending = latestHasExplicitLaunch)
                    if (!latestHasExplicitLaunch && !latestApprovalRouteActive) {
                        if (vm.setupPresenting.value) foregroundRestoreDeferred = true else latestRestoreForeground()
                    }
                    vm.onForeground()
                }
                Lifecycle.Event.ON_STOP -> {
                    vm.onForegroundStopped()
                    vm.recordAppBackgrounded(latestAgentRouteActive)
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(setupPresenting) {
        if (!vm.setupPresenting.value && foregroundRestoreDeferred) {
            foregroundRestoreDeferred = false
            if (!latestHasExplicitLaunch) latestRestoreForeground()
        }
    }

    // Each presenter below reads the gate's live value when it runs: a flow restored with the
    // activity takes the gate while composing, before the value collected above has caught up.

    // Tile / app-shortcut launches land in MainActivity as an intent and are
    // relayed here through the CaptureLaunchBus.
    LaunchedEffect(captureRequest, setupPresenting) {
        if (vm.setupPresenting.value) return@LaunchedEffect
        captureRequest?.let { request ->
            vm.recordExplicitLaunch()
            openCapture(request.surface)
            vm.consumeCaptureRequest()
        }
    }

    LaunchedEffect(taskWidgetRequest, setupPresenting) {
        if (vm.setupPresenting.value) return@LaunchedEffect
        val request = taskWidgetRequest ?: return@LaunchedEffect
        vm.recordExplicitLaunch()
        closeDrawer()
        vm.openTaskWidget(request)
        nav.navigate("tasks") { launchSingleTop = true }
    }

    LaunchedEffect(searchRequest, setupPresenting) {
        if (searchRequest != null && !vm.setupPresenting.value) {
            vm.recordExplicitLaunch()
            closeDrawer()
            nav.navigate("search") { launchSingleTop = true }
        }
    }

    LaunchedEffect(reviewingKey) {
        vm.setReviewing(reviewingKey)
    }

    // Opens one decision screen: a second decision of the same kind replaces the first rather
    // than reusing its screen, which would keep showing the first.
    fun openDecision(pattern: String, argument: String, id: String, route: String, firingKey: String? = null, offer: Boolean = false) {
        val entry = nav.currentBackStackEntry
        val arguments = entry?.arguments
        val navigation = decisionNavigation(
            entry?.destination?.route, arguments?.getString(argument), pattern, id,
            currentFiring = arguments?.getString("firingKey"), targetFiring = firingKey,
            offeringChange = arguments?.getString(WATCH_OFFER_ARGUMENT) == "true", targetOffersChange = offer,
        )
        when (navigation) {
            DecisionNavigation.STAY -> Unit
            DecisionNavigation.REPLACE -> nav.navigate(route) {
                popUpTo(checkNotNull(entry).destination.id) { inclusive = true }
            }
            DecisionNavigation.PUSH -> nav.navigate(route) { launchSingleTop = true }
        }
    }

    fun openWatchRequest(approvalId: String) =
        openDecision(WATCH_REQUEST_ROUTE, "subscriptionApprovalId", approvalId, "privacy/subscription-approvals/${Uri.encode(approvalId)}")

    fun openWatch(watchId: String, firingKey: String? = null, offer: Boolean = false) {
        openDecision(WATCH_DETAIL_ROUTE, "watchId", watchId, watchDetailPath(watchId, firingKey, offer, Uri::encode), firingKey, offer)
    }

    // A tapped privacy notification always lands on the decision it names. Not gated on
    // experimental mode: an Answer integration can require an operator decision in normal
    // operation, and a banner the user can tap must always land somewhere.
    LaunchedEffect(privacyApprovalRequest, setupPresenting) {
        val request = privacyApprovalRequest
        if (request != null && !vm.setupPresenting.value) {
            vm.recordExplicitLaunch()
            closeDrawer()
            if (request.approvalKind == NotificationApprovalKind.WATCH) {
                openWatchRequest(request.approvalId)
            } else {
                openDecision(ANSWER_APPROVAL_ROUTE, "approvalId", request.approvalId, "privacy/approvals/${Uri.encode(request.approvalId)}")
            }
            vm.consumePrivacyApprovalRequest()
        }
    }

    // The queue read on becoming active, once it has an answer. An explicit launch names its
    // own destination and fences reads started before it. Capture keeps its microphone and
    // unsaved draft, and a source being added keeps its place, above all on the way back from its
    // sign-in in the browser; the waiting offer is handled as soon as either closes.
    // Known bug: #2504 — the composer's keyboard can stay up over a decision opened at launch.
    val isSettingUpSource = vm.isSettingUpSource
    val offerProbe = LocalPendingOfferProbe.current
    offerProbe?.composed(pendingApprovalToPresent, setupPresenting, isSettingUpSource, currentRoute)
    LaunchedEffect(pendingApprovalToPresent, setupPresenting, isSettingUpSource, currentRoute) {
        val gated = vm.setupPresenting.value || pendingApprovalToPresent == null ||
            isSettingUpSource || currentRoute?.startsWith("capture") == true
        offerProbe?.effectRan(pendingApprovalToPresent, setupPresenting, isSettingUpSource, currentRoute, took = !gated)
        if (gated) return@LaunchedEffect
        val offer = vm.takePendingApprovalToPresent(
            explicitLaunchPending = latestHasExplicitLaunch,
        ) ?: return@LaunchedEffect
        closeDrawer()
        when (offer) {
            is PendingDecisionOffer.Answer -> openDecision(
                ANSWER_APPROVAL_ROUTE,
                "approvalId",
                offer.approvalId,
                "privacy/approvals/${Uri.encode(offer.approvalId)}",
            )
            is PendingDecisionOffer.WatchRequest -> openWatchRequest(offer.approvalId)
            is PendingDecisionOffer.InstructionChange -> openWatch(offer.watchId, offer = true)
        }
    }

    LaunchedEffect(accessAuthorizationRequest, setupPresenting) {
        if (vm.setupPresenting.value) return@LaunchedEffect
        accessAuthorizationRequest?.let { request ->
            vm.recordExplicitLaunch()
            if (!vm.accessAuthorizationRequestIsCurrent(request)) {
                vm.consumeAccessAuthorizationRequest()
                return@let
            }
            closeDrawer()
            nav.navigate(
                accessAuthorizationRoute(request.code, request.nonce, request.pairingIdentity),
            ) {
                launchSingleTop = true
            }
            vm.consumeAccessAuthorizationRequest()
        }
    }

    LaunchedEffect(sourcePermissionRequest, setupPresenting) {
        if (vm.setupPresenting.value) return@LaunchedEffect
        sourcePermissionRequest?.let { request ->
            vm.recordExplicitLaunch()
            focusedSourcePermissionId = request.sourceId
            focusedDeviceId = null
            nav.navigate(SETTINGS_ROUTE) { launchSingleTop = true }
            vm.consumeSourcePermissionRequest()
        }
    }

    // The devices waiting for approval are read while the app is in front, every half minute,
    // and at once when a pairing or Tailscale join notification arrives: sign-in requests, and
    // Tailscale joins while the gateway advertises them. A phone that is not an administrator
    // never asks.
    val tailscaleEmbed by vm.tailscaleEmbed.collectAsStateWithLifecycle()
    LaunchedEffect(lifecycleOwner, pairingPendingNudge, tailscaleEmbed) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                vm.refreshPairingPending()
                delay(PairingPendingRequests.POLL_MILLIS)
            }
        }
    }
    // A gateway that stops advertising Tailscale joins takes them off the banner.
    LaunchedEffect(tailscaleEmbed) { if (!tailscaleEmbed) vm.tailscalePendingListed(emptyList()) }

    // Devices waiting for approval open over the devices they add to: Settings → Devices, with
    // the approvals sheet on top.
    fun openPairingRequests() {
        closeDrawer()
        focusedSourcePermissionId = null
        focusedDeviceId = null
        openSettingsChild(DEVICES_ROUTE)
        // A phone that may not review either kind still lands on Devices.
        showDeviceApprovals = vm.pairingApprovalClient() != null || vm.canReviewTailscaleJoins()
    }

    fun openAccessRequest(requestId: String) {
        closeDrawer()
        nav.navigate(
            accessAuthorizationRoute(
                code = null,
                nonce = System.nanoTime(),
                pairing = vm.accessAuthorizationPairing(),
                requestId = requestId,
            ),
        ) { launchSingleTop = true }
    }

    val waitingApprovals = WaitingApprovals(
        devices = pairingPending.waitingCount,
        access = accessPending.waiting.size,
        decisions = pendingDecisions,
        failed = pairingPending.failed || accessPending.failed || pendingDecisions.failed,
    )

    // Where each kind of waiting decision is made. Requests to connect are decided one at a time,
    // the newest first; the rest stay counted.
    fun openApproval(kind: WaitingApprovalKind) = when (kind) {
        WaitingApprovalKind.DEVICES -> openPairingRequests()
        WaitingApprovalKind.ACCESS ->
            accessPending.waiting.maxByOrNull { it.createdAt }?.let { openAccessRequest(it.id) } ?: navigateTo(APPROVALS_ROUTE)
        WaitingApprovalKind.ANSWERS -> navigateTo("privacy")
        WaitingApprovalKind.WATCHES, WaitingApprovalKind.CHANGES, WaitingApprovalKind.TASKS -> navigateTo("watches")
    }

    // A tap on a pairing-request notification.
    LaunchedEffect(pairingRequestsRequest, setupPresenting) {
        if (vm.setupPresenting.value || pairingRequestsRequest == null) return@LaunchedEffect
        vm.recordExplicitLaunch()
        pairingFocus = pairingRequestsRequest?.requestId
        openPairingRequests()
        vm.consumePairingRequestsRequest()
    }

    // A tap on a Tailscale join notification opens the same sheet; it names no request. Only a
    // gateway with its own Tailscale device sends one, so it counts as the feature being on.
    LaunchedEffect(tailscaleJoinRequest, setupPresenting) {
        if (vm.setupPresenting.value || tailscaleJoinRequest == null) return@LaunchedEffect
        vm.recordExplicitLaunch()
        vm.noteTailscaleJoinNotification()
        pairingFocus = null
        openPairingRequests()
        vm.consumeTailscaleJoinRequestsRequest()
    }

    LaunchedEffect(devicesRequest, setupPresenting) {
        if (vm.setupPresenting.value) return@LaunchedEffect
        devicesRequest?.let { request ->
            vm.recordExplicitLaunch()
            focusedDeviceId = request.deviceId
            openSettingsChild(DEVICES_ROUTE)
            vm.consumeDevicesRequest()
        }
    }

    LaunchedEffect(remoteSourcePermissionRequest, setupPresenting) {
        if (remoteSourcePermissionRequest != null && !vm.setupPresenting.value) vm.recordExplicitLaunch()
    }

    remoteSourcePermissionRequest?.takeUnless { setupPresenting }?.let { request ->
        val sourceName = request.sourceName ?: "Mobile source"
        val deviceName = request.deviceName ?: "Another paired device"
        AlertDialog(
            onDismissRequest = { vm.consumeRemoteSourcePermissionRequest() },
            title = { Text("$deviceName needs attention") },
            text = {
                Text(
                    "$sourceName needs permission attention on $deviceName. " +
                        "Open Omnesis on that device to review and restore access.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    focusedSourcePermissionId = null
                    focusedDeviceId = request.deviceId
                    vm.consumeRemoteSourcePermissionRequest()
                    openSettingsChild(DEVICES_ROUTE)
                }) { Text("View paired devices") }
            },
            dismissButton = {
                TextButton(onClick = vm::consumeRemoteSourcePermissionRequest) { Text("Done") }
            },
        )
    }

    // A tapped conversation notification opens that conversation. Not gated on
    // experimental mode: unread conversations are an ordinary surface, and a
    // banner the user can tap must always land somewhere.
    LaunchedEffect(agentConversationRequest, setupPresenting) {
        val request = agentConversationRequest
        if (request != null && !vm.setupPresenting.value) {
            vm.recordExplicitLaunch()
            closeDrawer()
            vm.resumeConversation(request.conversationId)
            bringAgentForward()
            vm.consumeAgentConversationRequest()
        }
    }

    LaunchedEffect(watchFiringRequest, setupPresenting, lab.watches) {
        val request = watchFiringRequest
        if (request != null && !vm.setupPresenting.value) {
            val allowed = vm.watchLaunchAllowed()
            if (request != vm.watchFiringRequest.value || vm.setupPresenting.value) return@LaunchedEffect
            if (!allowed) { vm.consumeWatchFiringRequest(); return@LaunchedEffect }
            vm.recordExplicitLaunch()
            closeDrawer()
            openWatch(request.watchId, request.firingKey)
            vm.consumeWatchFiringRequest()
        }
    }

    // A watch notification about one item lands on that item. Reading a document is
    // not a Lab feature, so the launch is not gated on the gateway's watch flag.
    LaunchedEffect(documentItemRequest, setupPresenting) {
        val request = documentItemRequest
        if (request != null && !vm.setupPresenting.value) {
            vm.recordExplicitLaunch()
            closeDrawer()
            nav.navigate(documentRoute(request.documentId, request.itemId))
            vm.consumeDocumentItemRequest()
        }
    }

    BackHandler(enabled = drawerOpen) { closeDrawer() }

    // A fresh failed capture becomes noteworthy after five minutes even if the
    // drawer remains open and nothing else causes a recomposition.
    LaunchedEffect(drawerOpen, pendingNotes) {
        attentionNow = Instant.now()
        if (drawerOpen && pendingNotes.none { pendingNoteNeedsAttention(it, attentionNow) }) {
            val nextDeadline = pendingNotes.mapNotNull { note ->
                runCatching { Instant.parse(note.capturedAt).plus(PENDING_WARNING_AGE) }.getOrNull()
            }.minOrNull()
            if (nextDeadline != null) {
                val waitMillis = Duration.between(attentionNow, nextDeadline).toMillis().coerceAtLeast(0L)
                if (waitMillis > 0) delay(waitMillis)
                attentionNow = Instant.now()
            }
        }
    }

    LaunchedEffect(pendingNotes, pendingSheetOpen) {
        if (pendingSheetOpen && pendingNotes.isEmpty()) pendingSheetOpen = false
    }

    // The menu is the layer underneath; the app is what moves. The container owns the whole
    // choreography, including the drag — which is why no edge strip appears here: the reveal
    // starts from anywhere in the leading `MenuReveal.GESTURE_FRACTION` of the screen.
    MenuRevealContainer(
        isOpen = drawerOpen,
        onOpenChange = { open -> if (open) openDrawer() else closeDrawer() },
        menu = {
            MainMenuDrawer(
                currentRoute = currentRoute,
                conversations = agentState.conversations,
                conversationsLoading = agentState.conversationsLoading,
                answeringConversations = agentState.answeringConversations,
                conversationsPaging = agentState.conversationsPaging,
                conversationsError = agentState.conversationsError,
                conversationActionError = agentState.conversationActionError,
                conversationSearch = agentState.conversationSearch,
                onSearchConversations = vm::searchConversations,
                onNewConversation = {
                    closeDrawer()
                    vm.newConversation()
                    bringAgentForward()
                },
                onNavigate = { navigateTo(it) },
                onTellBrain = { openCapture(CaptureSurface.APP) },
                queuedNotesNeedAttention = pendingNotes.any { pendingNoteNeedsAttention(it, attentionNow) },
                onQueuedNotesWarning = { pendingSheetOpen = true },
                onResumeConversation = { id ->
                    closeDrawer()
                    vm.resumeConversation(id)
                    bringAgentForward()
                },
                onDeleteConversation = { vm.deleteConversation(it) },
                onTogglePin = { id, pinned -> vm.togglePin(id, pinned) },
                onDismissConversationActionError = vm::ackConversationActionError,
                onOpenSettings = {
                    closeDrawer()
                    nav.navigate("settings") { launchSingleTop = true }
                },
                modelsNeedAttention = modelHealth.needsAttention,
                onOpenModelWarnings = openModels,
                onRefreshConversations = { vm.refreshConversations() },
                onLoadMoreConversations = { vm.loadMoreConversations() },
                experimental = lab.watches,
                recordingsVisible = recordingsVisible,
                tasksAvailable = tasksAvailable,
                tasksTodayCount = tasksTodayCount,
                waitingApprovals = waitingApprovals.total,
                onOpenApprovals = { waitingApprovals.onlyKind?.let(::openApproval) ?: navigateTo(APPROVALS_ROUTE) },
            )
        },
    ) {
      // Everything there is to say over whichever screen is in front, the most urgent first. A request says nothing
      // on the page that decides it or on the one that lists every request, and phone setup is left alone.
      val restoreNotice = if (BuildConfig.CONVERSATION_RECORDING_ENABLED) recordingRestoreNotice() else null
      val notices = if (currentRoute == PHONE_SETUP_ROUTE_PATTERN) emptyList() else buildList {
          accessPending.banner?.takeIf { currentRoute != ACCESS_AUTHORIZATION_ROUTE_PATTERN && currentRoute != APPROVALS_ROUTE }?.let { offer ->
              add(HomeNotice("access") {
                  AccessPendingRequestBanner(
                      offer = offer,
                      onReview = { openAccessRequest(offer.newest.id) },
                      onDismiss = vm::dismissAccessPending,
                  )
              })
          }
          // One banner however many devices wait.
          pairingPending.banner?.takeIf { !showDeviceApprovals && currentRoute != APPROVALS_ROUTE }?.let { offer ->
              add(HomeNotice("pairing") {
                  PairingRequestBanner(offer = offer, onReview = ::openPairingRequests, onDismiss = vm::dismissPairingPending)
              })
          }
          if (restoreNotice != null && currentRoute != RECORDING_RESTORE_ROUTE) {
              add(HomeNotice("recordings") {
                  RecordingRestoreNotice(
                      onReview = {
                          closeDrawer()
                          nav.navigate(RECORDING_RESTORE_ROUTE) { launchSingleTop = true }
                      },
                      onDismiss = restoreNotice,
                  )
              })
          }
          // Settings lists each of these itself.
          val permissionIssues = permissionHealth.sumOf { it.actionable.size }
          if (permissionIssues > 0 && currentRoute != SETTINGS_ROUTE) {
              add(HomeNotice("permissions") {
                  GlobalHealthWarningBanner(
                      notificationNeedsAttention = false,
                      permissionIssueCount = permissionIssues,
                      onOpenSettings = openSettings,
                  )
              })
          }
          if (notificationNeedsAttention && currentRoute != SETTINGS_ROUTE) {
              add(HomeNotice("notifications") {
                  GlobalHealthWarningBanner(
                      notificationNeedsAttention = true,
                      permissionIssueCount = 0,
                      onOpenSettings = openSettings,
                      onDismissNotification = dismissNotificationWarning,
                  )
              })
          }
          reconnectedNotice?.let { notice ->
              add(HomeNotice("reconnected") { ReconnectedBanner(notice, onDismiss = onDismissReconnectedNotice) })
          }
      }
      Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
        HomeNotices(notices)
        NavHost(
            navController = nav,
            startDestination = "agent",
            // The notices already sit below the status bar, so the screen under them must not clear it again.
            modifier = Modifier.weight(1f)
                .then(if (notices.isEmpty()) Modifier else Modifier.consumeWindowInsets(WindowInsets.statusBars)),
        ) {
            composable("agent") {
                AgentScreen(
                    onOpenMenu = { openDrawer() },
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenWatch = { nav.navigate("watches/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                    onOpenModels = openModels,
                    onOpenTask = { taskId ->
                        vm.focusTask(taskId)
                        nav.navigate("tasks") { launchSingleTop = true }
                    },
                )
            }
            composable(APPROVALS_ROUTE) {
                WaitingApprovalsScreen(
                    waiting = waitingApprovals,
                    onOpenMenu = { openDrawer() },
                    onOpen = ::openApproval,
                    onRefresh = vm::reloadWaitingApprovals,
                )
            }
            composable("search") {
                SearchScreen(
                    connection = connection,
                    onOpenMenu = { openDrawer() },
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenPerson = { id, name -> nav.navigate(personRoute(id, name)) },
                    onOpenModels = openModels,
                )
            }
            composable("sources") { entry ->
                val hasChanged by entry.savedStateHandle.getStateFlow(SOURCES_CHANGED, false).collectAsStateWithLifecycle()
                SourcesScreen(
                    connection = connection,
                    onOpenMenu = { openDrawer() },
                    onOpenSource = { nav.navigate("source/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                    onAddSource = { nav.navigate("sources/add") { launchSingleTop = true } },
                    hasChanged = hasChanged,
                    onChangeSeen = { entry.savedStateHandle[SOURCES_CHANGED] = false },
                )
            }
            composable(
                route = "sources/add?$ADD_SOURCE_TYPE={$ADD_SOURCE_TYPE}",
                arguments = listOf(navArgument(ADD_SOURCE_TYPE) { type = NavType.StringType; nullable = true; defaultValue = null }),
            ) {
                AddSourceScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = openSettings,
                    onOpenSource = { nav.navigate("source/${Uri.encode(it)}") },
                    onOpenPhoneSources = { nav.navigate(PHONE_SETUP_ROUTE) { launchSingleTop = true } },
                    onOpenDevices = { nav.navigate(DEVICES_ROUTE) { launchSingleTop = true } },
                    onChange = {
                        val list = runCatching { nav.getBackStackEntry("sources") }.getOrNull()
                        setOfNotNull(nav.previousBackStackEntry, list).forEach { it.savedStateHandle[SOURCES_CHANGED] = true }
                    },
                )
            }
            composable("people") {
                PeopleScreen(
                    onOpenMenu = { openDrawer() },
                    onOpenPerson = { id, name -> nav.navigate(personRoute(id, name)) },
                    onOpenMergeCandidates = { nav.navigate("people/merge-candidates") },
                    onOpenMergeRules = { nav.navigate("people/merge-rules") },
                    onOpenSettings = openSettings,
                )
            }
            composable("people/merge-candidates") {
                MergeCandidatesScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = openSettings,
                    onOpenPerson = { id, name -> nav.navigate(personRoute(id, name)) },
                )
            }
            composable("people/merge-rules") {
                MergeRulesScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = openSettings,
                    onOpenPerson = { id, name -> nav.navigate(personRoute(id, name)) },
                )
            }
            composable(DEVICES_ROUTE) {
                DevicesScreen(
                    focusedDeviceId = focusedDeviceId,
                    onBack = {
                        focusedDeviceId = null
                        nav.returnToSettings()
                    },
                    onOpenSettings = {
                        focusedDeviceId = null
                        nav.returnToSettings()
                    },
                )
            }
            composable(
                route = ACCESS_AUTHORIZATION_ROUTE_PATTERN,
                arguments = listOf(
                    navArgument("code") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                    navArgument("request") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                    navArgument("launch") {
                        type = NavType.LongType
                        defaultValue = 0L
                    },
                    navArgument("gateway") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                    navArgument("device") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                    navArgument("generation") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) { entry ->
                val gatewayUrl = entry.arguments?.getString("gateway")
                AccessAuthorizationScreen(
                    onClose = { nav.popBackStack() },
                    initialCode = entry.arguments?.getString("code"),
                    initialRequestId = entry.arguments?.getString("request"),
                    launchNonce = entry.arguments?.getLong("launch") ?: 0L,
                    expectedPairing = gatewayUrl?.let {
                        AccessAuthorizationPairingIdentity(
                            gatewayUrl = it,
                            deviceId = entry.arguments?.getString("device"),
                            pairingGeneration = entry.arguments?.getString("generation"),
                        )
                    },
                )
            }
            composable(OMNESIS_ACCOUNT_ROUTE) {
                CloudAccountScreen(onBack = { nav.returnToSettings() })
            }
            composable(GATEWAY_SETTINGS_ROUTE) {
                GatewaySettingsHomeScreen(
                    onBack = { nav.returnToSettings() },
                    onOpen = { nav.navigate("$GATEWAY_SETTINGS_ROUTE/${it.route}") { launchSingleTop = true } },
                )
            }
            composable(GATEWAY_SETTINGS_ROUTE_PATTERN) { entry ->
                val page = entry.arguments?.getString("page")
                val screen = GatewaySettingsScreen.entries.firstOrNull { it.route == page }
                if (screen == null) {
                    LaunchedEffect(Unit) { nav.returnToSettings() }
                } else {
                    GatewaySettingsScreenHost(
                        screen,
                        GatewaySettingsNavigation(
                            onBack = { nav.popBackStack() },
                            onOpenSettings = { nav.returnToSettings() },
                            onOpenDevices = {
                                focusedDeviceId = null
                                openSettingsChild(DEVICES_ROUTE)
                            },
                            onOpenAccount = { openSettingsChild(OMNESIS_ACCOUNT_ROUTE) },
                        ),
                    )
                }
            }
            composable(ACCESS_HOME_ROUTE) {
                dev.omnesis.android.ui.access.AccessHomeScreen(
                    onClose = { nav.returnToSettings() },
                    onOpenApprovalHook = { nav.navigate(APPROVAL_HOOK_ROUTE) { launchSingleTop = true } },
                    onOpenPolicy = openPolicy,
                    onOpenConnectivity = {
                        nav.navigate("$GATEWAY_SETTINGS_ROUTE/${GatewaySettingsScreen.CONNECTIVITY.route}") { launchSingleTop = true }
                    },
                    // Pushed over Access, so that closing the request returns to the page that opened it.
                    onReview = { requestId ->
                        nav.navigate(
                            accessAuthorizationRoute(
                                code = null,
                                nonce = System.nanoTime(),
                                pairing = vm.accessAuthorizationPairing(),
                                requestId = requestId,
                            ),
                        ) { launchSingleTop = true }
                    },
                )
            }
            composable(POLICIES_ROUTE) {
                PoliciesListScreen(
                    onBack = { nav.returnToSettings() },
                    onOpenPolicy = openPolicy,
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(APPROVAL_HOOK_ROUTE) {
                ApprovalHookScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(
                route = POLICY_ROUTE_PATTERN,
                arguments = listOf(
                    navArgument("familyId") { type = NavType.StringType },
                    navArgument("name") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) {
                PrivacyPolicyScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(MODELS_ROUTE) {
                ModelsScreen(
                    connection = connection,
                    onBack = { nav.returnToSettings() },
                    onOpenSettings = { nav.returnToSettings() },
                    onOpenBackends = { nav.navigate("models/backends") },
                )
            }
            composable("tasks") {
                TasksScreen(
                    noteProcessingNotice = noteAgent?.notice,
                    onOpenAgentSettings = openModels,
                    onOpenMenu = { openDrawer() },
                    onOpenSettings = openSettings,
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onTellOmnesis = { openCapture(CaptureSurface.APP) },
                    onOpenConversation = { id ->
                        vm.resumeConversation(id)
                        // The new conversation belongs in the menu's list from now on.
                        vm.refreshConversations()
                        bringAgentForward()
                    },
                    experimental = lab.brain,
                )
            }
            // Keep old destinations resolvable when restoring a back stack after an edition update.
            composable("recordings") {
                if (BuildConfig.CONVERSATION_RECORDING_ENABLED) {
                    RecordingScreen(
                        onOpenMenu = { openDrawer() },
                        onOpenRecording = { id, title ->
                            nav.navigate("recordings/${Uri.encode(id)}/speakers?title=${Uri.encode(title)}")
                        },
                        onOpenVoices = { nav.navigate("recordings/voices") },
                    )
                } else {
                    LeaveForAgent(nav)
                }
            }
            composable(
                route = "recordings/{${RecordingSpeakersViewModel.ARG_RECORDING_ID}}/speakers" +
                    "?title={${RecordingSpeakersViewModel.ARG_TITLE}}",
                arguments = listOf(
                    navArgument(RecordingSpeakersViewModel.ARG_RECORDING_ID) { type = NavType.StringType },
                    navArgument(RecordingSpeakersViewModel.ARG_TITLE) {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) {
                if (BuildConfig.CONVERSATION_RECORDING_ENABLED) {
                    RecordingSpeakersScreen(
                        onBack = { nav.popBackStack() },
                        onOpenDocument = { nav.navigate(documentRoute(it)) },
                    )
                } else {
                    LeaveForAgent(nav)
                }
            }
            composable("recordings/voices") {
                if (BuildConfig.CONVERSATION_RECORDING_ENABLED) {
                    RecordingVoicesScreen(onBack = { nav.popBackStack() })
                } else {
                    LeaveForAgent(nav)
                }
            }
            composable(RECORDING_RESTORE_ROUTE) {
                if (BuildConfig.CONVERSATION_RECORDING_ENABLED) {
                    RecordingRestoreReviewScreen(
                        onBack = { nav.popBackStack() },
                        onOpenModels = { nav.navigate(MODELS_ROUTE) { launchSingleTop = true } },
                    )
                } else {
                    LeaveForAgent(nav)
                }
            }
            composable("watches") {
                WatchesScreen(
                    onOpenMenu = { openDrawer() },
                    onOpenWatch = { nav.navigate("watches/${Uri.encode(it)}") },
                    onOpenApproval = { nav.navigate("privacy/subscription-approvals/${Uri.encode(it)}") },
                    onOpenCompiling = { nav.navigate("watches/compiling/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                    onOpenModels = openModels,
                )
            }
            // A connected app's request while it compiles. When it settles, the page is replaced
            // by what it became, so going back returns to the list rather than to a finished compile.
            composable(
                route = WATCH_COMPILING_ROUTE,
                arguments = listOf(navArgument("watchId") { type = NavType.StringType }),
            ) { entry ->
                val replaceWith = { route: String ->
                    nav.navigate(route) { popUpTo(entry.destination.id) { inclusive = true } }
                }
                WatchCompilingScreen(
                    onBack = { nav.popBackStack() },
                    onOpenApproval = { replaceWith("privacy/subscription-approvals/${Uri.encode(it)}") },
                    onOpenWatch = { replaceWith("watches/${Uri.encode(it)}") },
                )
            }
            composable(
                route = WATCH_DETAIL_ROUTE,
                arguments = listOf(
                    navArgument("watchId") { type = NavType.StringType },
                    navArgument("firingKey") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                    navArgument(WATCH_OFFER_ARGUMENT) {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) {
                WatchDetailScreen(
                    onBack = { nav.popBackStack() },
                    onAudit = { id, subscription ->
                        nav.navigate("privacy/watch/${Uri.encode(id)}?subscription=${Uri.encode(subscription.orEmpty())}")
                    },
                    onOpenApproval = { nav.navigate("privacy/subscription-approvals/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                    onOpenDocument = { id, item -> nav.navigate(documentRoute(id, item)) },
                    onOpenExchange = openPrivacyExchange,
                )
            }
            composable(
                "privacy/watch/{auditWatchId}?subscription={auditSubscription}",
                arguments = listOf(
                    navArgument("auditWatchId") { type = NavType.StringType },
                    navArgument("auditSubscription") { type = NavType.StringType; defaultValue = "" },
                ),
            ) {
                PrivacyScreen(
                    onOpenMenu = { nav.popBackStack() },
                    onOpenExchange = openPrivacyExchange,
                    onOpenSubscriptionApproval = { nav.navigate("privacy/subscription-approvals/${Uri.encode(it)}") },
                    onOpenDirectSession = {},
                    onOpenWatch = { nav.popBackStack() },
                    onOpenSettings = openSettings,
                )
            }
            composable("privacy") {
                PrivacyScreen(
                    onOpenMenu = { openDrawer() },
                    onOpenExchange = openPrivacyExchange,
                    onOpenSubscriptionApproval = {
                        nav.navigate("privacy/subscription-approvals/${Uri.encode(it)}")
                    },
                    onOpenDirectSession = { nav.navigate(directAuditSessionRoute(it)) },
                    onOpenWatch = { nav.navigate("watches/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                )
            }
            // One Direct transcript session, opened from a Direct row of the Audit timeline.
            composable(
                route = "privacy/direct/sessions/{sessionId}",
                arguments = listOf(navArgument("sessionId") { type = NavType.StringType }),
            ) {
                DirectAuditDetailScreen(
                    onBack = { nav.popBackStack() },
                    onDeleted = {
                        returnToPrivacyAfterDeletion(
                            popToPrivacy = { nav.popBackStack("privacy", inclusive = false) },
                            navigateToTopLevelPrivacy = { navigateTo("privacy") },
                        )
                    },
                    onOpenSettings = openSettings,
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenPerson = { id, name ->
                        nav.navigate(personRoute(id, name))
                    },
                )
            }
            composable(
                route = WATCH_REQUEST_ROUTE,
                arguments = listOf(
                    navArgument("subscriptionApprovalId") { type = NavType.StringType },
                ),
            ) {
                PrivacySubscriptionApprovalScreen(
                    onBack = { nav.popBackStack() },
                    onOpenSettings = openSettings,
                    onOpenPolicy = openPolicy,
                )
            }
            // The whole audit conversation, every exchange stacked.
            composable(
                route = "privacy/conversations/{conversationId}",
                arguments = listOf(navArgument("conversationId") { type = NavType.StringType }),
            ) {
                PrivacyExchangeDetailScreen(
                    onBack = { nav.popBackStack() },
                    onDeleted = {
                        returnToPrivacyAfterDeletion(
                            popToPrivacy = { nav.popBackStack("privacy", inclusive = false) },
                            navigateToTopLevelPrivacy = { navigateTo("privacy") },
                        )
                    },
                    onOpenPolicy = openPolicy,
                    onOpenSettings = openSettings,
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenPerson = { id, name ->
                        nav.navigate(personRoute(id, name))
                    },
                )
            }
            // One exchange, which is what a feed row opens.
            composable(
                route = "privacy/conversations/{conversationId}/exchanges/{taskId}",
                arguments = listOf(
                    navArgument("conversationId") { type = NavType.StringType },
                    navArgument("taskId") { type = NavType.StringType },
                ),
            ) {
                PrivacyExchangeDetailScreen(
                    onBack = { nav.popBackStack() },
                    onDeleted = {
                        returnToPrivacyAfterDeletion(
                            popToPrivacy = { nav.popBackStack("privacy", inclusive = false) },
                            navigateToTopLevelPrivacy = { navigateTo("privacy") },
                        )
                    },
                    onOpenConversation = { nav.navigate(privacyConversationRoute(it)) },
                    onOpenPolicy = openPolicy,
                    onOpenSettings = openSettings,
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenPerson = { id, name ->
                        nav.navigate(personRoute(id, name))
                    },
                )
            }
            composable(
                route = ANSWER_APPROVAL_ROUTE,
                arguments = listOf(navArgument("approvalId") { type = NavType.StringType }),
            ) {
                PrivacyApprovalScreen(
                    onBack = { nav.popBackStack() },
                    onOpenExchange = { conversationId, taskId ->
                        nav.navigate(privacyExchangeRoute(conversationId, taskId))
                    },
                    onOpenPolicy = openPolicy,
                    onOpenSettings = openSettings,
                )
            }
            composable("models/backends") { backStackEntry ->
                // The list and the pages it opens share one BackendsViewModel, scoped
                // to the list's nav entry, so what a page found out is still there
                // when it is opened again.
                val parentEntry = remember(backStackEntry) { nav.getBackStackEntry("models/backends") }
                BackendsScreen(
                    vm = hiltViewModel(parentEntry),
                    onBack = { nav.popBackStack() },
                    onOpenDetail = { nav.navigate("models/backends/${Uri.encode(it)}") },
                    onOpenCodex = { nav.navigate("models/codex") },
                    onOpenClaudeCode = { nav.navigate("models/claude-code") },
                    onOpenProviderKey = { nav.navigate("models/provider-keys/${Uri.encode(it)}") },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(
                route = "models/backends/{key}",
                arguments = listOf(navArgument("key") { type = NavType.StringType }),
            ) { backStackEntry ->
                val key = backStackEntry.arguments?.getString("key").orEmpty()
                val parentEntry = remember(backStackEntry) { nav.getBackStackEntry("models/backends") }
                BackendDetailScreen(
                    backendKey = key,
                    vm = hiltViewModel(parentEntry),
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable("models/codex") { backStackEntry ->
                val parentEntry = remember(backStackEntry) { nav.getBackStackEntry("models/backends") }
                CodexScreen(
                    vm = hiltViewModel(parentEntry),
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable("models/claude-code") { backStackEntry ->
                val parentEntry = remember(backStackEntry) { nav.getBackStackEntry("models/backends") }
                ClaudeCodeScreen(
                    vm = hiltViewModel(parentEntry),
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(
                route = "models/provider-keys/{key}",
                arguments = listOf(navArgument("key") { type = NavType.StringType }),
            ) { backStackEntry ->
                val parentEntry = remember(backStackEntry) { nav.getBackStackEntry("models/backends") }
                ProviderKeyScreen(
                    fileKey = backStackEntry.arguments?.getString("key").orEmpty(),
                    vm = hiltViewModel(parentEntry),
                    onBack = { nav.popBackStack() },
                    onOpenSettings = { nav.returnToSettings() },
                )
            }
            composable(
                route = "person/{id}?name={name}",
                arguments = listOf(
                    navArgument("id") { type = NavType.StringType },
                    // Optional preset canonicalName so the header + title populate instantly
                    // during load (the iOS presetName). Absent when opened from a graph row.
                    navArgument("name") {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) {
                PersonDetailScreen(
                    onBack = { nav.popBackStack() },
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenPerson = { id, name -> nav.navigate(personRoute(id, name)) },
                    onOpenSettings = openSettings,
                )
            }
            composable(
                route = "source/{id}",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) { entry ->
                val hasChanged by entry.savedStateHandle.getStateFlow(SOURCES_CHANGED, false).collectAsStateWithLifecycle()
                SourceDetailScreen(
                    onBack = { nav.popBackStack() },
                    onOpenRecent = { nav.navigate("source/${Uri.encode(it)}/recent") },
                    onOpenSettings = openSettings,
                    onOpenSourceSettings = { nav.navigate("source/${Uri.encode(it)}/settings") },
                    onOpenPageCapture = { nav.navigate("source/${Uri.encode(it)}/capture") },
                    onOpenAbout = { nav.navigate("source/${Uri.encode(it)}/about") },
                    onSetUp = { nav.navigate("sources/add?$ADD_SOURCE_TYPE=${Uri.encode(it)}") { launchSingleTop = true } },
                    hasChanged = hasChanged,
                    onChangeSeen = { entry.savedStateHandle[SOURCES_CHANGED] = false },
                )
            }
            composable(
                route = "source/{id}/about",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) {
                SourceAboutScreen(onBack = { nav.popBackStack() }, onOpenSettings = openSettings)
            }
            composable(
                route = "source/{id}/capture",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) {
                WebCaptureScreen(onBack = { nav.popBackStack() }, onOpenSettings = openSettings)
            }
            composable(
                route = "source/{id}/settings",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) {
                SourceSettingsScreen(onBack = { nav.popBackStack() }, onOpenSettings = openSettings)
            }
            composable(
                route = "source/{id}/recent",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) {
                SourceRecentScreen(
                    onBack = { nav.popBackStack() },
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                    onOpenSettings = openSettings,
                )
            }
            composable(
                route = "document/{id}?$DOCUMENT_ITEM_ARGUMENT={$DOCUMENT_ITEM_ARGUMENT}",
                arguments = listOf(
                    navArgument("id") { type = NavType.StringType },
                    navArgument(DOCUMENT_ITEM_ARGUMENT) { type = NavType.StringType; nullable = true; defaultValue = null },
                ),
            ) {
                DocumentDetailScreen(
                    onBack = { nav.popBackStack() },
                    onOpenDocument = { nav.navigate(documentRoute(it)) },
                    onOpenDocumentItem = { documentId, itemId -> nav.navigate(documentRoute(documentId, itemId)) },
                    onOpenPerson = { nav.navigate(personRoute(it)) },
                    onOpenSettings = openSettings,
                    onOpenAccess = { nav.navigate("document/${Uri.encode(it)}/access") },
                )
            }
            composable(
                route = "document/{id}/access",
                arguments = listOf(navArgument("id") { type = NavType.StringType }),
            ) {
                DocumentAccessScreen(onBack = { nav.popBackStack() })
            }
            composable("notes") {
                NotesHistoryScreen(
                    onBack = { nav.popBackStack() },
                    onOpenMenu = { openDrawer() },
                    onCapture = { openCapture(CaptureSurface.APP) },
                    onOpenTask = { taskId -> vm.focusTask(taskId); nav.navigate("tasks") { launchSingleTop = true } },
                    onOpenConversation = { id ->
                        vm.resumeConversation(id)
                        vm.refreshConversations()
                        bringAgentForward()
                    },
                    onOpenSettings = openSettings,
                    pendingNotes = pendingNotes,
                    onOpenPendingNotes = {
                        attentionNow = Instant.now()
                        pendingSheetOpen = true
                    },
                    onOpenDocument = { nav.navigate("document/${Uri.encode(it)}") },
                )
            }
            composable(
                route = "capture?surface={surface}",
                arguments = listOf(
                    navArgument("surface") {
                        type = NavType.StringType
                        defaultValue = CaptureSurface.APP
                    },
                ),
            ) {
                CaptureScreen(
                    onOpenDocument = { nav.navigate(documentRoute(it)) },
                    noteProcessingNotice = noteAgent?.notice,
                    onOpenAgentSettings = openModels,
                    onClose = { nav.popBackStack() },
                    onOpenConversation = { id ->
                        vm.resumeConversation(id)
                        vm.refreshConversations()
                        bringAgentForward()
                    },
                    onAsk = { question ->
                        val accepted = vm.askFromCapture(question)
                        if (accepted) {
                            nav.popBackStack()
                            nav.navigate("agent") { launchSingleTop = true }
                        }
                        accepted
                    },
                    onOpenSettings = openSettings,
                    onOpenTask = { taskId -> vm.focusTask(taskId); nav.navigate("tasks") { launchSingleTop = true } },
                )
            }
            composable(route = PHONE_SETUP_ROUTE_PATTERN, arguments = phoneSetupArguments(PhoneSetupEntry.SETTINGS)) {
                PhoneSetupScreen(onClose = { nav.popBackStack() })
            }
            composable(LAB_ROUTE) {
                if (labAvailable) dev.omnesis.android.ui.settings.LabScreen(onBack = { nav.returnToSettings() })
                else LaunchedEffect(Unit) { nav.returnToSettings() }
            }
            composable(SETTINGS_ROUTE) {
                SettingsScreen(
                    focusedSourceId = focusedSourcePermissionId,
                    onClose = {
                        focusedSourcePermissionId = null
                        nav.popBackStack()
                    },
                    // unpair()/repair() flip SessionManager to Unpaired; RootScreen then swaps
                    // the whole shell out for onboarding, so nothing extra is needed here.
                    onUnpaired = {},
                    onRepair = {},
                    onOpenLab = { openSettingsChild(LAB_ROUTE) },
                    onOpenModels = { openSettingsChild(MODELS_ROUTE) },
                    onOpenDevices = {
                        focusedSourcePermissionId = null
                        focusedDeviceId = null
                        openSettingsChild(DEVICES_ROUTE)
                    },
                    onOpenPolicies = { openSettingsChild(POLICIES_ROUTE) },
                    onOpenOmnesisAccount = { openSettingsChild(OMNESIS_ACCOUNT_ROUTE) },
                    onOpenGatewaySettings = { openSettingsChild(GATEWAY_SETTINGS_ROUTE) },
                    onOpenAccessHome = { openSettingsChild(ACCESS_HOME_ROUTE) },
                    onOpenAccessAuthorization = {
                        openSettingsChild(ACCESS_AUTHORIZATION_ROUTE)
                    },
                    onOpenPhoneSetup = { nav.navigate(PHONE_SETUP_ROUTE) { launchSingleTop = true } },
                    onOpenPhoneSetupStep = { stepId -> nav.navigate(phoneSetupStepRoute(stepId)) { launchSingleTop = true } },
                )
            }
        }
        }

        if (showDeviceApprovals) {
            val approvals = vm.pairingApprovalClient()
            val joins = tailscaleJoins.takeIf { vm.canReviewTailscaleJoins() }
            if (approvals == null && joins == null) {
                showDeviceApprovals = false
            } else {
                DeviceApprovalsSheet(
                    client = approvals,
                    onOpenSettings = openSettings,
                    onRequests = vm::pairingPendingListed,
                    focus = pairingFocus,
                    tailscale = joins,
                    onTailscaleRequests = vm::tailscalePendingListed,
                    onDismiss = {
                        showDeviceApprovals = false
                        pairingFocus = null
                        vm.refreshPairingPending()
                    },
                )
            }
        }

        if (pendingSheetOpen && pendingNotes.isNotEmpty()) {
            PendingNotesSheet(
                notes = pendingNotes,
                now = attentionNow,
                onDismiss = { pendingSheetOpen = false },
                onRetry = vm::retryPendingNotes,
                onDiscard = vm::discardPendingNote,
            )
        }
      }
    }
}

/** Where a screen this build does not carry sends a restored back stack. */
@Composable
private fun LeaveForAgent(nav: NavHostController) {
    LaunchedEffect(Unit) {
        nav.navigate("agent") {
            popUpTo(nav.graph.id) { inclusive = true }
            launchSingleTop = true
        }
    }
}

internal fun directAuditSessionRoute(sessionId: String): String =
    "privacy/direct/sessions/${Uri.encode(sessionId)}"

internal fun privacyConversationRoute(conversationId: String): String =
    "privacy/conversations/${Uri.encode(conversationId)}"

internal fun privacyExchangeRoute(conversationId: String, taskId: String): String =
    "${privacyConversationRoute(conversationId)}/exchanges/${Uri.encode(taskId)}"

internal fun returnToPrivacyAfterDeletion(
    popToPrivacy: () -> Boolean,
    navigateToTopLevelPrivacy: () -> Unit,
) {
    if (!popToPrivacy()) navigateToTopLevelPrivacy()
}

/**
 * Build a `person/{id}` route, appending the optional `?name=` preset canonicalName so the
 * detail header + title can populate before the fetch resolves (the iOS presetName). Both
 * segments are URL-encoded so names containing `/`, `?`, `&`, or spaces round-trip cleanly.
 */
private fun personRoute(id: String, name: String? = null): String {
    val base = "person/${Uri.encode(id)}"
    return name?.takeIf { it.isNotBlank() }?.let { "$base?name=${Uri.encode(it)}" } ?: base
}
