// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.AppVersionInfo
import dev.omnesis.android.notes.NotesRepository
import dev.omnesis.android.access.AccessAuthorizationPairingIdentity
import dev.omnesis.android.access.AccessPendingRequests
import dev.omnesis.android.access.AccessPendingRequestsState
import dev.omnesis.android.access.PairingPendingRequests
import dev.omnesis.android.access.PairingPendingRequestsState
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.GatewayPairingApprovalRequest
import dev.omnesis.android.transport.dto.TailscaleJoinRequest
import dev.omnesis.android.ui.devices.tailscaleJoinClient
import dev.omnesis.android.transport.dto.GatewayPairingApproving
import dev.omnesis.android.access.accessAuthorizationIdentity
import dev.omnesis.android.access.accessAuthorizationPairingMatches
import dev.omnesis.android.notes.PendingNote
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.notifications.FcmPushManager
import dev.omnesis.android.notifications.NotificationLaunchBus
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.transport.PermissionHealthCoordinator
import dev.omnesis.android.transport.PermissionHealthEntry
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.setup.flow.PhoneSetupGate
import dev.omnesis.android.ui.agent.AgentCoordinator
import dev.omnesis.android.ui.capture.CaptureLaunchBus
import dev.omnesis.android.ui.devannotate.DevAnnotationTarget
import dev.omnesis.android.ui.privacy.privacyApprovalIsTerminal
import dev.omnesis.android.ui.privacy.PrivacyResolutionBus
import dev.omnesis.android.ui.privacy.PrivacySubscriptionResolutionBus
import dev.omnesis.android.ui.search.SearchLaunchBus
import dev.omnesis.android.ui.sources.add.SetupKeeper
import dev.omnesis.android.ui.tasks.TaskCountsStore
import dev.omnesis.android.ui.tasks.TaskFocusBus
import dev.omnesis.android.ui.watches.WatchSignalBus
import dev.omnesis.android.ui.watches.watchNeedsDecision
import dev.omnesis.android.transport.client.PrivacySignal
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import javax.inject.Inject

/**
 * Drives the app shell. Re-exposes the device connection state plus the singleton
 * [AgentCoordinator]'s surface so the main menu drawer can render the inline list of
 * recent conversations and start/resume/delete them. Since [AgentCoordinator] is a
 * `@Singleton`, this is the SAME instance the agent screen observes — the drawer list
 * and the agent transcript stay in sync.
 */
@HiltViewModel
class HomeViewModel @Inject constructor(
    private val session: SessionManager,
    private val coordinator: AgentCoordinator,
    private val captureLaunchBus: CaptureLaunchBus,
    private val searchLaunchBus: SearchLaunchBus,
    private val notificationLaunchBus: NotificationLaunchBus,
    private val pushManager: FcmPushManager,
    private val notesRepository: NotesRepository,
    private val foregroundStore: AppForegroundStore,
    private val permissionHealth: PermissionHealthCoordinator,
    private val sourceCatalog: SourceCatalog,
    private val accessPendingRequests: AccessPendingRequests,
    private val pairingPendingRequests: PairingPendingRequests,
    private val taskCounts: TaskCountsStore,
    private val taskFocus: TaskFocusBus,
    phoneSetupGate: PhoneSetupGate,
    private val privacyResolutionBus: PrivacyResolutionBus,
    privacySubscriptionResolutionBus: PrivacySubscriptionResolutionBus,
    private val watchSignals: WatchSignalBus,
    private val setupKeeper: SetupKeeper,
) : ViewModel() {

    private var backgroundedFreshInThisProcess = false

    private val current = session.requireSession()

    val connection: StateFlow<ConnectionState> = current.socket.state

    val agentState: StateFlow<AgentCoordinator.UiState> = coordinator.state

    /**
     * Whether the gateway runs in experimental mode — gates the Triggers nav
     * entry (hidden unless on, tagged "Experimental" when on) in the drawer.
     */
    val modelHealth = session.modelHealth
    val experimentalEnabled: StateFlow<Boolean> = session.experimentalEnabled
    val lab = session.lab
    suspend fun watchLaunchAllowed(): Boolean =
        awaitWatchLaunch({ lab.value.watches }, session::awaitStatusProbe)
    val labAvailable = session.labAvailable

    /** The experimental Recordings entry: shown whenever the gateway speaks the recordings capability. */
    val recordingsVisible: StateFlow<Boolean> = session.recordingAvailability
        .map { it != dev.omnesis.android.feature.recording.ui.RecordingAvailability.Availability.UNAVAILABLE }
        .stateIn(viewModelScope, SharingStarted.Eagerly, false)

    /**
     * Whether the gateway runs in developer mode — reveals the
     * shake-to-annotate capture affordance. Mirrors the iOS
     * `AppStore.developerEnabled`.
     */
    val developerEnabled: StateFlow<Boolean> = session.developerEnabled

    /**
     * File one developer annotation against [target]. Attaches this build's
     * version/build alongside the note so an engineer triaging with
     * `omnesis dev-annotations` can tell which binary produced it.
     */
    suspend fun fileDevAnnotation(target: DevAnnotationTarget, note: String) {
        val versions = AppVersionInfo.current()
        current.search.createDevAnnotation(
            targetType = target.targetType,
            targetId = target.targetId,
            note = note,
            contextLabel = target.label,
            deepLink = target.deepLink,
            appVersion = versions.version,
            appBuild = versions.build,
        )
    }

    /** Whether the menu offers Tasks: the paired gateway reports `tasks.available`. */
    val tasksAvailable: StateFlow<Boolean> = session.tasksAvailable
    val noteAgent = session.noteAgent

    /**
     * Today's open tasks, for the menu's "Tasks (n)". The Tasks screen keeps it current while
     * it is open; [refreshTasksCount] reads it when the menu is revealed and on becoming active.
     */
    val tasksTodayCount: StateFlow<Int> = taskCounts.counts
        .map { it.today }
        .stateIn(viewModelScope, SharingStarted.Eagerly, taskCounts.counts.value.today)

    private var tasksCountGeneration = 0L

    /**
     * Read `GET /tasks/counts` for the phone's local day. Best-effort like the privacy badge:
     * a failed read keeps the last count, and a gateway without Tasks counts nothing.
     */
    fun refreshTasksCount() {
        val generation = ++tasksCountGeneration
        if (!tasksAvailable.value) {
            taskCounts.clear()
            return
        }
        viewModelScope.launch {
            val counts = session.session?.tasks?.let { attempt { it.counts(LocalDate.now().toString()) } }
            if (generation != tasksCountGeneration || counts == null) return@launch
            taskCounts.publish(counts.counts)
        }
    }

    /** Ask the Tasks screen to show [taskId] with its details open (a brief's task chip). */
    fun focusTask(taskId: String) = taskFocus.post(taskId)

    /** Refresh feature readiness so model changes made by any client reach the drawer. */
    fun refreshGatewayStatus() {
        viewModelScope.launch { session.refreshStatus() }
    }

    private val _pendingDecisions = MutableStateFlow(PendingDecisions())

    /**
     * Decisions waiting on the owner, by kind: held answers always, and what waits on a watch
     * where the gateway offers Watches. Refreshed when the menu is revealed, on becoming active
     * and after any decision. Best-effort: a queue that could not be read counts as none, since a
     * failed read must not become a wrong number, and is marked as [PendingDecisions.failed].
     */
    val pendingDecisions: StateFlow<PendingDecisions> = _pendingDecisions.asStateFlow()

    /** Reads everything that waits for the owner again, and returns once each answer is in. */
    suspend fun reloadWaitingApprovals() {
        joinAll(refreshPrivacyPending(), refreshAccessPending(), refreshPairingPending())
    }

    private val _pendingApprovalToPresent = MutableStateFlow<PendingDecisionOffer?>(null)

    /**
     * The decision to open, once the queues have been read and something is waiting: a held
     * answer, a watch request or a change to a watch's instructions. Null whenever there is
     * nothing to present.
     */
    val pendingApprovalToPresent: StateFlow<PendingDecisionOffer?> = _pendingApprovalToPresent.asStateFlow()

    private val pendingApprovalPresentation = PendingApprovalPresentation()
    private var privacyPendingGeneration = 0L
    private var privacyPendingJob: Job? = null
    private var pendingApprovalOfferRevision = 0L
    private var requestedApprovalOfferRevision: Long? = null
    /** The [PendingDecisionOffer.key] of the decision on screen, which no offer covers. */
    private var reviewingKey: String? = null

    /** The held answer on screen, which the answer queue confirms before moving on from it. */
    private val reviewingApprovalId: String? get() = PendingDecisionOffer.answerId(reviewingKey)

    /**
     * The decision screen in front, by its key, or null when none is. Leaving one offers the next
     * waiting decision, which is how several queue up one after another.
     */
    fun setReviewing(key: String?) {
        val previous = reviewingKey
        reviewingKey = key
        if (key != null) pendingApprovalPresentation.markPresented(key)
        if (previous != null && key == null) refreshPrivacyPending(offerPendingApproval = true)
    }

    /**
     * Becoming active. [explicitLaunchPending] is whether the launch that brought the app
     * forward already names its own destination; only when it does not is a waiting held
     * answer offered for presentation.
     */
    fun onForegroundStarted(explicitLaunchPending: Boolean) {
        pendingApprovalPresentation.beginForeground()
        reviewingKey?.let(pendingApprovalPresentation::markPresented)
        refreshPrivacyPending(offerPendingApproval = !explicitLaunchPending)
        refreshAccessPending()
        refreshTasksCount()
    }

    /**
     * The authorization requests waiting on the owner, for the banner at the top of the main
     * screen. Read on becoming active, and refreshed by every access-overview read the app
     * makes; a failed read shows nothing rather than a request that may be gone, and is marked.
     */
    val accessPending: StateFlow<AccessPendingRequestsState> = accessPendingRequests.state

    private var accessPendingGeneration = 0L

    fun refreshAccessPending(): Job {
        val generation = ++accessPendingGeneration
        return viewModelScope.launch {
            val overview = session.session?.admin?.let { read { it.accessOverview() } }
            if (generation != accessPendingGeneration) return@launch
            if (overview?.failed == true) accessPendingRequests.readFailed()
            else accessPendingRequests.replace(overview?.value?.pendingRequests.orEmpty())
        }
    }

    fun dismissAccessPending() = accessPendingRequests.dismiss()

    /**
     * The devices that wait for approval, by signing in or through Tailscale, for the banner at
     * the top of the main screen. Read while the app is in front; a failed read shows nothing
     * rather than a request that may be gone.
     */
    val pairingPending: StateFlow<PairingPendingRequestsState> = pairingPendingRequests.state

    /** Bumped when a pairing or Tailscale join notification arrives, to read again at once. */
    val pairingPendingNudge: StateFlow<Int> = PairingPendingRequests.refreshRequests

    private var pairingPendingGeneration = 0L

    /** The gateway's pairing requests, for an administrator's phone. */
    fun pairingApprovalClient(): GatewayPairingApproving? =
        session.session?.takeIf { PairingPendingRequests.eligible(it.pairing.scopes) }?.admin

    /** Reads can overlap, and only the latest one started lands. Any other phone never asks. */
    fun refreshPairingPending(): Job {
        val tailscale = tailscaleJoinClient(session)
        return viewModelScope.launch {
            launch { refreshSignInPending() }
            pairingPendingRequests.refreshTailscale(tailscale)
        }
    }

    private suspend fun refreshSignInPending() {
        val generation = ++pairingPendingGeneration
        val client = pairingApprovalClient()
        if (client == null) {
            pairingPendingRequests.replace(emptyList())
            return
        }
        val requests = read { client.pairingApprovalRequests() }
        if (generation != pairingPendingGeneration) return
        if (requests.failed) pairingPendingRequests.signInReadFailed()
        else pairingPendingRequests.replace(requests.value.orEmpty())
    }

    /** The gateway advertises Tailscale joins: the banner polls for them, and a review sheet lists them. */
    val tailscaleEmbed: StateFlow<Boolean> = session.tailscaleEmbed

    /** A `tailscale-join` notification was opened: the gateway has the feature even if its status is not read yet. */
    fun noteTailscaleJoinNotification() = session.noteTailscaleJoinNotification()

    /** What the Pairing requests sheet last listed is what the banner counts. */
    fun pairingPendingListed(requests: List<GatewayPairingApprovalRequest>) {
        pairingPendingGeneration++
        pairingPendingRequests.replace(requests)
    }

    /** What the approvals sheet last listed of the Tailscale joins is what the banner counts. */
    fun tailscalePendingListed(requests: List<TailscaleJoinRequest>) = pairingPendingRequests.tailscaleListed(requests)

    fun dismissPairingPending() = pairingPendingRequests.dismiss()

    val pairingRequestsRequest: StateFlow<NotificationLaunchBus.PairingRequests?> = notificationLaunchBus.pairingRequests
    fun consumePairingRequestsRequest() = notificationLaunchBus.consumePairingRequests()

    val tailscaleJoinRequestsRequest: StateFlow<NotificationLaunchBus.TailscaleJoinRequests?> =
        notificationLaunchBus.tailscaleJoinRequests
    fun consumeTailscaleJoinRequestsRequest() = notificationLaunchBus.consumeTailscaleJoinRequests()

    /** Only an administrator's phone, on a gateway that advertises them, reads and decides Tailscale joins. */
    fun canReviewTailscaleJoins(): Boolean = tailscaleJoinClient(session) != null

    /** The pairing a banner tap opens the wizard for, so a re-pair in between is refused. */
    fun accessAuthorizationPairing(): AccessAuthorizationPairingIdentity? =
        session.session?.pairing?.accessAuthorizationIdentity()

    /** An explicit launch took the surface in this foreground episode. */
    fun recordExplicitLaunch() {
        pendingApprovalPresentation.recordExplicitLaunch()
        requestedApprovalOfferRevision = null
        _pendingApprovalToPresent.value = null
    }

    /**
     * Read the decision queues. [offerPendingApproval] additionally arms the first unseen held
     * answer for presentation, which is what becoming active does and what revealing the menu
     * does not. A slower earlier read never overwrites a newer one.
     */
    fun refreshPrivacyPending(offerPendingApproval: Boolean = false): Job {
        val generation = ++privacyPendingGeneration
        if (offerPendingApproval) requestedApprovalOfferRevision = pendingApprovalPresentation.revision
        val readRevision = requestedApprovalOfferRevision
        privacyPendingJob?.cancel()
        return viewModelScope.launch {
            val current = session.session ?: return@launch
            val answersRead = read { current.admin.privacyApprovals(limit = 50) }
            val approvals = answersRead.value
            if (generation != privacyPendingGeneration || session.session !== current) return@launch
            // Publish immediately: neither what waits on a watch nor walking a long queue is on
            // the critical path to the first decision. The watch counts keep until they are read.
            val watchesOn = lab.value.watches
            val answers = approvals?.totalCount ?: 0
            _pendingDecisions.update {
                if (watchesOn) it.copy(heldAnswers = answers, failed = it.failed || answersRead.failed)
                else PendingDecisions(heldAnswers = answers, failed = answersRead.failed)
            }
            val activeId = reviewingApprovalId
            if (activeId != null && approvals != null && approvals.approvals.none { it.id == activeId } &&
                !privacyResolutionBus.isResolving(activeId)
            ) {
                // A bounded queue cannot prove that an older request is decided. Confirm the
                // exact request before moving its controls or showing the next one.
                val active = attempt { current.admin.privacyApproval(activeId) }
                if (generation != privacyPendingGeneration || session.session !== current) return@launch
                if (reviewingApprovalId == activeId && active?.id == activeId && privacyApprovalIsTerminal(active.status) &&
                    !privacyResolutionBus.isResolving(activeId)
                ) {
                    reviewingKey = null
                    privacyResolutionBus.notifyApprovalUpdated(active)
                }
            }
            // A held answer is offered as soon as its queue is read: answers come first, so the
            // watch reads below can only add what follows them.
            val answerIds = approvals?.approvals.orEmpty().map { it.id }
            var offeredAnswer = false
            if (readRevision != null && readRevision == pendingApprovalPresentation.revision) {
                pendingApprovalOfferRevision = readRevision
                val offer = pendingApprovalPresentation.nextOffer(pendingDecisionQueue(answerIds))
                _pendingApprovalToPresent.value = offer
                offeredAnswer = offer != null
            }
            if (watchesOn) {
                val watchesRead = read { current.admin.privacySubscriptionApprovals(limit = 50) }
                val changesRead = read { current.watches.pendingDecisions() }
                val watches = watchesRead.value
                val changes = changesRead.value
                // Which watches carry a waiting change is on their own records; they are read only
                // when the count says there is one.
                val changed = if ((changes?.instructionChanges ?: 0) > 0 || (changes?.taskConfirmations ?: 0) > 0) {
                    attempt { current.watches.list() }?.filter(::watchNeedsDecision)?.map { it.id }
                } else {
                    null
                }
                if (generation == privacyPendingGeneration && session.session === current) {
                    _pendingDecisions.value = PendingDecisions(
                        heldAnswers = answers,
                        watchRequests = watches?.totalCount ?: 0,
                        instructionChanges = changes?.instructionChanges ?: 0,
                        taskConfirmations = changes?.taskConfirmations ?: 0,
                        failed = answersRead.failed || watchesRead.failed || changesRead.failed,
                    )
                    if (!offeredAnswer && readRevision != null && readRevision == pendingApprovalPresentation.revision) {
                        pendingApprovalOfferRevision = readRevision
                        _pendingApprovalToPresent.value = pendingApprovalPresentation.nextOffer(
                            pendingDecisionQueue(answerIds, watches?.approvals.orEmpty(), changed.orEmpty()),
                        )
                    }
                }
            }
        }.also { privacyPendingJob = it }
    }

    /** One stream only while visible. Ready re-reads after reconnect; no push permission needed. */
    suspend fun observePrivacyApprovals() {
        var observedSession = session.session
        // The first queue read can finish before status reveals Watches on a cold launch.
        combine(session.state, session.privacyRouteRevision, lab.map { it.watches }.distinctUntilChanged()) { _, revision, _ ->
            session.session to revision
        }
            .collectLatest { (current, _) ->
                if (observedSession !== current) {
                    observedSession = current
                    reviewingKey = null
                    _pendingDecisions.value = PendingDecisions()
                    _pendingApprovalToPresent.value = null
                    requestedApprovalOfferRevision = null
                    pendingApprovalPresentation.beginForeground()
                }
                if (current == null) return@collectLatest
                refreshPrivacyPending(offerPendingApproval = true)
                var retryMillis = 1_000L
                while (currentCoroutineContext().isActive && session.session === current) {
                    try {
                        current.privacySignals.changes().collect { signal ->
                            retryMillis = 1_000L
                            // Open watch screens re-read on their own; a reconnect may have
                            // missed a change, so it counts as one.
                            if (signal != PrivacySignal.ANSWERS) watchSignals.notifyChanged()
                            refreshPrivacyPending(offerPendingApproval = true)
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        // Old gateways and offline links still get a bounded foreground refresh.
                    }
                    delay(retryMillis)
                    refreshPrivacyPending(offerPendingApproval = true)
                    retryMillis = (retryMillis * 2).coerceAtMost(30_000L)
                }
            }
    }

    fun onForegroundStopped() {
        privacyPendingGeneration++
        privacyPendingJob?.cancel()
        requestedApprovalOfferRevision = null
        _pendingApprovalToPresent.value = null
    }

    /**
     * Settles the offered held answer: the id to open now, or null when an explicit launch
     * owns the surface or that request has already been presented in this foreground.
     */
    fun takePendingApprovalToPresent(explicitLaunchPending: Boolean): PendingDecisionOffer? {
        val offer = _pendingApprovalToPresent.value
        _pendingApprovalToPresent.value = null
        requestedApprovalOfferRevision = null
        if (reviewingKey != null) return null
        return offer?.takeIf { pendingApprovalPresentation.present(it.key, explicitLaunchPending, pendingApprovalOfferRevision) }
    }

    /** Whether a source is being added or signed in to again, as snapshot state. */
    val isSettingUpSource: Boolean get() = setupKeeper.isSettingUp

    /** Pending "open the capture screen" launch from the QS tile / app shortcut, if any. */
    val captureRequest: StateFlow<CaptureLaunchBus.Request?> = captureLaunchBus.request

    /** Pending App Actions GET_THING request; SearchViewModel consumes the payload. */
    val searchRequest: StateFlow<SearchLaunchBus.Request?> = searchLaunchBus.request

    val taskWidgetRequest: StateFlow<TaskFocusBus.Launch?> = taskFocus.launch

    fun openTaskWidget(request: TaskFocusBus.Launch) {
        taskFocus.postJournal(request.journal)
        taskFocus.consumeLaunch(request)
    }

    val privacyApprovalRequest: StateFlow<NotificationLaunchBus.PrivacyApproval?> =
        notificationLaunchBus.privacyApproval
    val accessAuthorizationRequest: StateFlow<NotificationLaunchBus.AccessAuthorization?> =
        notificationLaunchBus.accessAuthorization

    /** Pending "open this conversation" launch from a tapped notification, if any. */
    val agentConversationRequest: StateFlow<NotificationLaunchBus.AgentConversation?> =
        notificationLaunchBus.agentConversation
    val watchFiringRequest: StateFlow<NotificationLaunchBus.WatchFiring?> =
        notificationLaunchBus.watchFiring
    val documentItemRequest: StateFlow<NotificationLaunchBus.DocumentItem?> = notificationLaunchBus.documentItem
    val sourcePermissionRequest: StateFlow<NotificationLaunchBus.SourcePermission?> = notificationLaunchBus.sourcePermission
    val remoteSourcePermissionRequest: StateFlow<NotificationLaunchBus.RemoteSourcePermission?> =
        notificationLaunchBus.remoteSourcePermission

    val devicesRequest: StateFlow<NotificationLaunchBus.Devices?> = notificationLaunchBus.devices

    val pushConfigured: Boolean get() = pushManager.configured
    val pushPlan = session.pushPlan
    val pushRegistrationFailed = session.pushRegistrationFailed

    /**
     * Whether the phone setup flow is presenting. While it is, the shell holds
     * every launch and offer it would present on its own, and delivers them
     * once the flow closes.
     */
    val setupPresenting: StateFlow<Boolean> = phoneSetupGate.presenting

    /** Durable local captures that have not reached the gateway yet. */
    val pendingNotes: StateFlow<List<PendingNote>> = notesRepository.pending
    val permissionHealthState: StateFlow<List<PermissionHealthEntry>> = permissionHealth.state
    private val _notificationHealth = MutableStateFlow(pushManager.deliveryHealth())
    val notificationHealth: StateFlow<String> = _notificationHealth
    fun sourceLabel(sourceId: String): String = sourceCatalog.label(sourceId)

    init {
        // `drain()` intentionally no-ops while unpaired, so independently load
        // the disk snapshot to ensure an old queue is never invisible after a restart.
        viewModelScope.launch { notesRepository.refreshPending() }
        // A decision made anywhere in the app changes what the menu badge counts.
        viewModelScope.launch { privacyResolutionBus.resolved.collect {
            // A held answer decided: only a held answer on screen is done with. A watch request
            // in front stays in front.
            if (reviewingApprovalId != null) reviewingKey = null
            refreshPrivacyPending(offerPendingApproval = true)
        } }
        viewModelScope.launch {
            privacyResolutionBus.finishedApproval.collect { refreshPrivacyPending(offerPendingApproval = true) }
        }
        viewModelScope.launch { privacySubscriptionResolutionBus.changed.collect { refreshPrivacyPending() } }
        // Tasks appearing or going (a status read, a re-pair) changes what the menu can count.
        viewModelScope.launch { tasksAvailable.drop(1).collect { refreshTasksCount() } }
    }

    fun retryPendingNotes() {
        viewModelScope.launch { notesRepository.drain() }
    }

    fun discardPendingNote(id: Long) {
        viewModelScope.launch { notesRepository.deletePending(id) }
    }

    fun consumeCaptureRequest() = captureLaunchBus.consume()

    fun consumePrivacyApprovalRequest() = notificationLaunchBus.consumePrivacyApproval()
    fun consumeAccessAuthorizationRequest() = notificationLaunchBus.consumeAccessAuthorization()

    fun accessAuthorizationRequestIsCurrent(request: NotificationLaunchBus.AccessAuthorization): Boolean =
        accessAuthorizationPairingMatches(
            expected = request.pairingIdentity,
            current = session.session?.pairing?.accessAuthorizationIdentity(),
        )

    fun consumeAgentConversationRequest() = notificationLaunchBus.consumeAgentConversation()
    fun consumeWatchFiringRequest() = notificationLaunchBus.consumeWatchFiring()
    fun consumeDocumentItemRequest() = notificationLaunchBus.consumeDocumentItem()
    fun consumeSourcePermissionRequest() = notificationLaunchBus.consumeSourcePermission()
    fun consumeRemoteSourcePermissionRequest() = notificationLaunchBus.consumeRemoteSourcePermission()
    fun consumeDevicesRequest() = notificationLaunchBus.consumeDevices()

    fun newConversation() = coordinator.newConversation()

    fun askFromCapture(question: dev.omnesis.android.ui.capture.CaptureQuestion): Boolean {
        val captured = session.session ?: return false
        val owner = dev.omnesis.android.transport.gatewayCaptureOwnerKey(captured.pairing.url, captured.pairing.deviceId)
        if (question.ownerKey == null || question.ownerKey != owner || session.current() == null) return false
        return coordinator.sendFromCapture(question.text, captured.agent) {
            session.session === captured && session.current() != null
        }
    }

    fun resumeConversation(id: String, automatic: Boolean = false) = coordinator.resumeConversation(id, automatic)

    fun deleteConversation(id: String) = coordinator.deleteConversation(id)

    fun togglePin(id: String, pinned: Boolean) = coordinator.togglePin(id, pinned)

    fun ackConversationActionError() = coordinator.ackConversationActionError()

    fun searchConversations(query: String) = coordinator.searchConversations(query)

    fun refreshConversations() = coordinator.refreshConversationsPublic()

    fun loadMoreConversations() = coordinator.loadMoreConversationsPublic()

    fun foregroundDestination(): AppForegroundDestination {
        val saved = foregroundStore.destination()
        val minted = if (backgroundedFreshInThisProcess && foregroundStore.hasRecentFreshSurface()) {
            coordinator.state.value.sessionId
        } else {
            null
        }
        backgroundedFreshInThisProcess = false
        return minted?.let(AppForegroundDestination::Conversation) ?: saved
    }

    fun recordAppBackgrounded(agentRouteActive: Boolean) {
        session.appDidEnterBackground()
        coordinator.appVisibilityChanged(false)
        val surface = if (!agentRouteActive) {
            AppForegroundSurface.OutsideAgent
        } else {
            coordinator.state.value.sessionId
                ?.let(AppForegroundSurface::Conversation)
                ?: AppForegroundSurface.FreshConversation
        }
        foregroundStore.save(surface)
        backgroundedFreshInThisProcess = surface == AppForegroundSurface.FreshConversation
    }

    fun onForeground() {
        session.appDidBecomeActive()
        coordinator.appVisibilityChanged(true)
        coordinator.onForeground()
        permissionHealth.refresh()
        _notificationHealth.value = pushManager.deliveryHealth()
        refreshGatewayStatus()
        viewModelScope.launch {
            session.reportNotificationHealth()
            session.drainNotifications()
        }
    }

    fun openNotificationSettings(context: Context) {
        context.startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
        )
    }
}

/** What a best-effort read answered. A gateway without the route has none of what was asked, so that did not fail. */
private class BestEffort<T>(val value: T?, val failed: Boolean)

private suspend fun <T> read(block: suspend () -> T): BestEffort<T> = try {
    BestEffort(block(), failed = false)
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Throwable) {
    BestEffort(null, failed = error !is GatewayException.NotFound)
}

/** A best-effort read: a failure is "no answer", but cancellation is never swallowed. */
private suspend fun <T> attempt(block: suspend () -> T): T? = try {
    block()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Throwable) {
    null
}
