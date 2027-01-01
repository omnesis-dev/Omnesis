// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import android.content.Context
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.transport.DocumentPreviewCache
import dev.omnesis.android.transport.DocumentPreviewLoader
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.widgets.TaskWidgetUpdates
import dev.omnesis.android.BuildConfig
import dev.omnesis.android.distribution.DistributionSourceIntegration
import dev.omnesis.android.distribution.DistributionSourceSession
import dev.omnesis.android.feature.activitysegments.ActivitySegmentsIntegration
import dev.omnesis.android.feature.activitysegments.ActivitySegmentsSyncCoordinator
import dev.omnesis.android.feature.appusage.AppUsageIntegration
import dev.omnesis.android.feature.appusage.AppUsageSyncCoordinator
import dev.omnesis.android.feature.health.HealthIntegration
import dev.omnesis.android.feature.health.HealthSyncCoordinator
import dev.omnesis.android.feature.photos.PhotosIntegration
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.notifications.FcmPushManager
import dev.omnesis.android.notifications.RelayEnroller
import dev.omnesis.android.notifications.drainClaimedNotifications
import dev.omnesis.android.pairing.DeviceKeyBinder
import dev.omnesis.android.pairing.DeviceTokenRotator
import dev.omnesis.android.pairing.KeystoreDeviceKeys
import dev.omnesis.android.pairing.Pairing
import dev.omnesis.android.pairing.PairingService
import dev.omnesis.android.pairing.PairingStage
import dev.omnesis.android.pairing.pairingOperation
import dev.omnesis.android.pairing.PairingTlsMode
import dev.omnesis.android.pairing.PairedGatewayRoutes
import dev.omnesis.android.pairing.GatewayDirectCandidateDiscovery
import dev.omnesis.android.setup.PhoneSetupStep
import dev.omnesis.android.setup.flow.LocalSourceState
import dev.omnesis.android.setup.flow.PhoneSetupRecord
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.DeliveryReporter
import dev.omnesis.android.transport.DeviceCapabilities
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.HostedSourceOptIn
import dev.omnesis.android.transport.SessionScopeProvider
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.AgentClient
import dev.omnesis.android.transport.client.AgentEventSource
import dev.omnesis.android.transport.client.AnalyticsClient
import dev.omnesis.android.transport.client.DocumentsClient
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.client.GatewayClient
import dev.omnesis.android.transport.client.NotesClient
import dev.omnesis.android.transport.client.NotificationsClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.client.TasksClient
import dev.omnesis.android.transport.client.PrivacyPolicyClient
import dev.omnesis.android.transport.client.WatchesClient
import dev.omnesis.android.transport.dto.ClaimedNotificationDelivery
import dev.omnesis.android.transport.dto.NoteAgentStatusDto
import dev.omnesis.android.transport.dto.DictationStatusDto
import dev.omnesis.android.transport.dto.WatchCaptureStatusDto
import dev.omnesis.android.transport.dto.PushPlan
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.feature.recording.RecordingAvailabilityMemory
import dev.omnesis.android.feature.recording.ui.RecordingAvailability
import dev.omnesis.android.transport.client.RecordingsClient
import dev.omnesis.android.transport.ws.DeviceSocket
import dev.omnesis.android.ui.agent.AgentCoordinator
import dev.omnesis.android.voice.SpeechVocabulary
import dev.omnesis.android.transport.client.TranscriptionVocabularyClient
import java.io.File
import java.util.Locale
import javax.inject.Inject
import javax.inject.Provider
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Check the gateway plan even without an FCM token, then register only for the
 * pairing that requested it. The caller owns serialization.
 */
internal suspend fun <Session> retryPushRegistrationForSession(
    captured: Session,
    isCurrent: (Session) -> Boolean,
    ensureClaimCredential: suspend (Session) -> Unit,
    refreshPlan: suspend (Session) -> PushPlan?,
    registerCarrierToken: suspend (Session, PushPlan) -> Unit,
) {
    if (!isCurrent(captured)) return
    ensureClaimCredential(captured)
    if (!isCurrent(captured)) return
    val plan = refreshPlan(captured) ?: return
    if (isCurrent(captured)) registerCarrierToken(captured, plan)
}

internal fun relayConsentRequired(plan: PushPlan): Boolean =
    plan.transport == "unavailable" && plan.reasonCode == "relay-disabled"

internal fun shouldOfferRelayConsentWithoutToken(configured: Boolean, plan: PushPlan?): Boolean =
    configured && plan != null && relayConsentRequired(plan)

/**
 * Marks [prompt] as requesting while [grant] runs, then leaves the request in a
 * state its answers can act on: cleared by the grant, carrying an error when
 * the grant failed or did not finish, or — when the call is cancelled — back
 * as it was, unless something replaced it meanwhile.
 */
internal suspend fun requestRelayConsent(
    prompts: MutableStateFlow<SessionManager.RelayConsentPrompt?>,
    prompt: SessionManager.RelayConsentPrompt,
    isCurrent: () -> Boolean,
    grant: suspend () -> Unit,
) {
    val marked = prompt.copy(requesting = true, error = null)
    prompts.value = marked
    try {
        grant()
        if (isCurrent() && prompts.value?.requesting == true) {
            prompts.value = prompt.copy(
                requesting = false,
                error = "Relay approval was saved, but notification setup didn’t finish. Try again.",
            )
        }
    } catch (cancelled: CancellationException) {
        prompts.compareAndSet(marked, prompt.copy(requesting = false, error = null))
        throw cancelled
    } catch (_: Exception) {
        if (isCurrent()) {
            prompts.value = prompt.copy(
                requesting = false,
                error = "Couldn’t allow relay notifications. Check your connection and try again.",
            )
        }
    }
}

sealed interface PushPlanState {
    data object Checking : PushPlanState
    data class Ready(val plan: PushPlan) : PushPlanState
    data object Failed : PushPlanState
}

/** Keeps feature-status reads ordered so an older response cannot replace a newer one. */
internal class StatusProbeSerializer {
    private val mutex = Mutex()

    suspend fun <T> run(block: suspend () -> T): T = mutex.withLock { block() }
}

internal class RelayConsentDeferral {
    @Volatile
    private var dismissedIdentity: String? = null

    fun dismiss(identity: String) {
        dismissedIdentity = identity
    }

    fun shouldOffer(identity: String): Boolean = dismissedIdentity != identity

    fun beginForegroundVisit() {
        dismissedIdentity = null
    }

    fun clear() {
        dismissedIdentity = null
    }
}

/** Authorize first, then continue only while the pairing that displayed the disclosure is current. */
internal suspend fun <Session> grantRelayConsentForSession(
    captured: Session,
    isCurrent: (Session) -> Boolean,
    grant: suspend (Session) -> Unit,
    replanAndRegister: suspend (Session) -> Unit,
) {
    if (!isCurrent(captured)) return
    grant(captured)
    if (isCurrent(captured)) replanAndRegister(captured)
}

/** Keep the disclosure pending until relay enrollment has actually started. */
internal suspend fun <Session> beginRelayEnrollmentForSession(
    captured: Session,
    isCurrent: (Session) -> Boolean,
    begin: suspend () -> Unit,
    clearCurrentPrompt: () -> Unit,
    clearStalePending: () -> Unit,
) {
    if (!isCurrent(captured)) return
    begin()
    if (isCurrent(captured)) {
        clearCurrentPrompt()
    } else {
        clearStalePending()
    }
}

/**
 * The composition root (the iOS `AppStore` analogue). Holds the active pairing and,
 * on pair/unpair/url-change, rebuilds the pinned OkHttp client and every transport
 * client + the device socket so nothing keeps talking to a stale gateway. Feature
 * integrations plug in through generic seams only: the socket's command flow
 * in, its `sendEvent` out. Distribution-specific sources are supplied by the
 * selected product flavor, so restricted code is not linked into Play builds.
 */
@Singleton
class SessionManager @Inject constructor(
    private val pairingService: PairingService,
    @ApplicationContext private val applicationContext: Context,
    private val speechVocabulary: SpeechVocabulary = SpeechVocabulary(),
    private val deviceCapabilities: DeviceCapabilities,
    private val sourceCatalog: SourceCatalog,
    private val agentCoordinator: AgentCoordinator,
    private val healthIntegration: HealthIntegration,
    private val distributionSourceIntegration: DistributionSourceIntegration,
    private val appUsageIntegration: AppUsageIntegration,
    private val activitySegmentsIntegration: ActivitySegmentsIntegration,
    private val photosIntegration: PhotosIntegration,
    private val pushManager: FcmPushManager,
    private val relayEnroller: RelayEnroller,
    private val sourceRemovalReconciler: dev.omnesis.android.transport.SourceRemovalReconciler,
    private val hostedSourceOptIns: Set<@JvmSuppressWildcards HostedSourceOptIn>,
    private val phoneSetupRecord: PhoneSetupRecord,
    // A provider, because the steps that start first syncs ask this manager for the session scope.
    private val phoneSetupSteps: Provider<Set<@JvmSuppressWildcards PhoneSetupStep>>,
    private val recordingAvailabilityMemory: RecordingAvailabilityMemory,
) : SessionScopeProvider, RelayConsentActions {
    sealed interface AppState {
        data object Unpaired : AppState
        data class Paired(val pairing: Pairing) : AppState
    }

    data class RelayConsentPrompt(
        val deviceId: String,
        val appId: String,
        val requesting: Boolean = false,
        val error: String? = null,
    )

    /** The set of clients bound to the current pairing. */
    class GatewaySession(
        @Volatile var pairing: Pairing,
        val routes: PairedGatewayRoutes,
        val vocabulary: TranscriptionVocabularyClient,
        val gateway: GatewayClient,
        val search: SearchClient,
        /** The small pictures the gateway keeps for documents. */
        val pictures: DocumentPreviewLoader,
        val admin: AdminClient,
        val privacySignals: dev.omnesis.android.transport.client.PrivacySignalEventSource,
        val watchCompileEvents: dev.omnesis.android.transport.client.WatchCompileEventSource,
        val privacyLiveAnswerEvents: dev.omnesis.android.transport.client.PrivacyLiveAnswerEventSource,
        val historyImportEvents: dev.omnesis.android.transport.client.HistoryImportEventSource,
        val agent: AgentClient,
        val notes: NotesClient,
        val recordings: RecordingsClient,
        val watches: WatchesClient,
        val policies: PrivacyPolicyClient,
        val gatewaySettings: GatewaySettingsClient,
        val tasks: TasksClient,
        val socket: DeviceSocket,
        val analytics: AnalyticsClient,
        val documents: DocumentsClient,
        val health: HealthSyncCoordinator,
        val distribution: DistributionSourceSession,
        val appUsage: AppUsageSyncCoordinator,
        val activitySegments: ActivitySegmentsSyncCoordinator,
        val photos: PhotosSyncCoordinator,
        initialNotifications: NotificationsClient?,
        private val agentEventSourceFactory: () -> AgentEventSource,
        /** This session's own device-token HTTP, for the device's requests about itself. */
        internal val deviceHttp: GatewayHttp,
    ) {
        @Volatile var notifications: NotificationsClient? = initialNotifications
            internal set
        /**
         * Every device-hosted source, seen only as something that can say what
         * it has failed to deliver. The delivery-health surface folds this list
         * without knowing which sources are in it.
         */
        val deliveryReporters: List<DeliveryReporter> =
            listOf(health, appUsage, activitySegments, photos) + distribution.deliveryReporters

        /**
         * A fresh caller-wide agent stream for a bounded, non-visual consumer.
         * Each call owns an independent HTTP/SSE connection, cursor and
         * lifecycle; consuming it cannot steal events from, reconnect, or
         * otherwise mutate the visual [AgentCoordinator]'s stream.
         */
        fun newAgentEventSource(): AgentEventSource = agentEventSourceFactory()
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val localSourceState = LocalSourceState(phoneSetupRecord) { hostedSourceOptIns }

    /** Per-session work (command routing and initial source sync) — cancelled on rebuild. */
    @Volatile
    private var sessionJob: Job? = null

    /** The current session's child scope, made once per session and cancelled with it. */
    private var sessionScope: Pair<Job, CoroutineScope>? = null

    @Volatile
    private var sessionGeneration = 0L

    /** A scope for work that belongs to the current pairing, cancelled with it on unpair, re-pair or a URL change. */
    override fun current(): CoroutineScope? = synchronized(this) {
        val job = sessionJob?.takeIf { it.isActive } ?: return null
        sessionScope?.takeIf { it.first === job }?.second
            ?: CoroutineScope(Dispatchers.IO + SupervisorJob(job)).also { sessionScope = job to it }
    }

    override val generation: Long get() = sessionGeneration

    private val _state = MutableStateFlow<AppState>(AppState.Unpaired)
    val state: StateFlow<AppState> = _state.asStateFlow()
    /** A route change reopens foreground approval signals rather than waiting on a dead socket. */
    private val _privacyRouteRevision = MutableStateFlow(0L)
    val privacyRouteRevision: StateFlow<Long> = _privacyRouteRevision.asStateFlow()

    /**
     * Whether the connected gateway runs in experimental mode
     * (`OMNESIS_EXPERIMENTAL=1` or synthetic mode), read from `GET /status`.
     * Gates discovery of the experimental nav entries.
     * Starts `false` and is reset to `false` on
     * every rebuild (unpair / re-pair / url-change), then set from the fetched
     * status, so an experimental feature never flashes in before the probe lands
     * and never leaks across a re-pair to a non-experimental gateway.
     */
    private val _modelHealth = MutableStateFlow(dev.omnesis.android.transport.dto.ModelHealth())
    val modelHealth = _modelHealth.asStateFlow()

    private val _labAvailable = MutableStateFlow(false)
    val labAvailable = _labAvailable.asStateFlow()

    private val _lab = MutableStateFlow(dev.omnesis.android.transport.dto.LabFlags())
    val lab = _lab.asStateFlow()

    /** Whether documents show the pictures kept of them; see `StatusSnapshot.documentPictures`. */
    private val _documentPicturesAvailable = MutableStateFlow(false)
    val documentPicturesAvailable: StateFlow<Boolean> = _documentPicturesAvailable.asStateFlow()

    private val _experimentalEnabled = MutableStateFlow(false)
    val experimentalEnabled: StateFlow<Boolean> = _experimentalEnabled.asStateFlow()

    /**
     * Whether the gateway takes conversations recorded on this phone
     * (experimental): experimental mode, the `recordings` capability, and
     * whether the operator left gateway transcription on. Reset on every
     * rebuild like the other status-derived gates.
     */
    private val _recordingAvailability = MutableStateFlow(RecordingAvailability.Availability.UNAVAILABLE)
    val recordingAvailability: StateFlow<RecordingAvailability.Availability> = _recordingAvailability.asStateFlow()

    /**
     * Whether the connected gateway runs in developer mode (`OMNESIS_DEV_MODE=1`),
     * read from `GET /status`. Reveals the developer-annotation capture
     * affordance (shake-to-annotate). Starts `false` and is reset to `false` on
     * every rebuild (unpair / re-pair / url-change), then set from the fetched
     * status, so the affordance never flashes in before the probe lands and
     * never leaks across a re-pair to a non-developer gateway. Mirrors the iOS
     * `AppStore.developerEnabled`.
     */
    private val _developerEnabled = MutableStateFlow(false)
    val developerEnabled: StateFlow<Boolean> = _developerEnabled.asStateFlow()

    /**
     * Whether the connected gateway runs its own Tailscale device and admits devices through it
     * (`tailscaleEmbed` on `GET /status`), so an administrator's phone reviews its join requests.
     * Starts `false`, is reset on every rebuild and follows each status read, so a phone never
     * asks a gateway without the feature for join requests. A `tailscale-join` notification
     * opened since this pairing also counts, in case the status has not said so yet.
     */
    private val _tailscaleEmbed = MutableStateFlow(false)
    val tailscaleEmbed: StateFlow<Boolean> = _tailscaleEmbed.asStateFlow()

    /**
     * Whether approving a watch request should say this app runs the passkey step-up: the gateway
     * guards watch approvals and lets this app confirm on its own page.
     */
    private val _watchApprovalStepUp = MutableStateFlow(false)
    val watchApprovalStepUp: StateFlow<Boolean> = _watchApprovalStepUp.asStateFlow()

    /**
     * Whether the gateway's status says it takes this app's decision on a change an agent asked for
     * to a watch's instructions; null until a status has been read. A gateway without it takes
     * that decision only in its portal, so the app shows the change read-only.
     */
    private val _watchInstructionsDecide = MutableStateFlow<Boolean?>(null)
    val watchInstructionsDecide: StateFlow<Boolean?> = _watchInstructionsDecide.asStateFlow()

    /**
     * Whether the gateway's status says it takes this app's confirmation or removal of a Claude
     * task an agent supplied, once its watch request is settled. False until a status says so: a
     * gateway without it confirms such a task only in its portal, and the app shows it read-only.
     */
    private val _watchTaskConfirm = MutableStateFlow(false)
    val watchTaskConfirm: StateFlow<Boolean> = _watchTaskConfirm.asStateFlow()

    /** The gateway lets the owner pause and resume a watch (`watchOwnerPause` on `/status`). */
    private val _watchOwnerPauseAvailable = MutableStateFlow(false)
    val watchOwnerPauseAvailable: StateFlow<Boolean> = _watchOwnerPauseAvailable.asStateFlow()

    /** The gateway says no model can turn a request into a watch. */
    private val _watchCompilerMissing = MutableStateFlow(false)
    val watchCompilerMissing: StateFlow<Boolean> = _watchCompilerMissing.asStateFlow()

    /**
     * Whether the gateway's status says it follows a compiling watch request live; null until a
     * status has been read. Without it, a compiling request's page re-reads it until it settles.
     */
    private val _watchCompileTranscript = MutableStateFlow<Boolean?>(null)
    val watchCompileTranscript: StateFlow<Boolean?> = _watchCompileTranscript.asStateFlow()
    @Volatile private var tailscaleJoinNotified = false

    /** A `tailscale-join` notification was opened: only a gateway with its own Tailscale device sends one. */
    fun noteTailscaleJoinNotification() {
        if (session == null) return
        tailscaleJoinNotified = true
        _tailscaleEmbed.value = true
    }

    /**
     * Whether the gateway enables the Tasks journal, from the same `/status` probe. Cleared on every rebuild for the same reason as
     * [experimentalEnabled]: a stale value from a prior pairing must not surface Tasks
     * against a gateway that lacks it.
     */
    private val _tasksAvailable = MutableStateFlow(false)
    val tasksAvailable: StateFlow<Boolean> = _tasksAvailable.asStateFlow()

    /**
     * Whether the gateway opens a conversation about a task ("Chat about this"), from the same
     * `/status` probe. Cleared on every rebuild like [tasksAvailable].
     */
    private val _taskNoteCaptureAvailable = MutableStateFlow(false)
    val taskNoteCaptureAvailable: StateFlow<Boolean> = _taskNoteCaptureAvailable.asStateFlow()

    private val _accessLevelEditingAvailable = MutableStateFlow(false)
    val accessLevelEditingAvailable: StateFlow<Boolean> = _accessLevelEditingAvailable.asStateFlow()

    /** The gateway takes the owner's decisions from this phone (`ownerActions` on `/status`). */
    private val _ownerActionsAvailable = MutableStateFlow(false)
    val ownerActionsAvailable: StateFlow<Boolean> = _ownerActionsAvailable.asStateFlow()

    private val _gatewayNotices = MutableStateFlow(GatewayNotices())

    /** What waits on the gateway's own settings pages: storage running out, or a newer version. */
    val gatewayNotices: StateFlow<GatewayNotices> = _gatewayNotices.asStateFlow()

    private val _taskConversationsAvailable = MutableStateFlow(false)
    val taskConversationsAvailable: StateFlow<Boolean> = _taskConversationsAvailable.asStateFlow()

    /**
     * Whether the gateway serves a source's settings (`sourceSettings` on `/status`), from the
     * same probe. Cleared on every rebuild so an older gateway is never offered the editor.
     */
    private val _sourceSettingsAvailable = MutableStateFlow(false)
    val sourceSettingsAvailable: StateFlow<Boolean> = _sourceSettingsAvailable.asStateFlow()

    /** Whether the gateway counts the work waiting for its models (`modelPending` on `/status`). Cleared on every rebuild. */
    private val _modelPendingAvailable = MutableStateFlow(false)
    val modelPendingAvailable: StateFlow<Boolean> = _modelPendingAvailable.asStateFlow()

    /** Independent note-processing verdict; null until known and reset on re-pair. */
    private val _noteAgent = MutableStateFlow<NoteAgentStatusDto?>(null)
    val noteAgent = _noteAgent.asStateFlow()

    /** Whether, and how far, the gateway can find pictures by what they show; null when it takes no copies of them. */
    private val _imageSearch = MutableStateFlow<ImageSearchStatus?>(null)
    val imageSearch = _imageSearch.asStateFlow()

    /** Whether, and how far, the gateway describes its pictures in words; null when it cannot. */
    private val _imageCaptions = MutableStateFlow<ImageCaptionsStatus?>(null)
    val imageCaptions = _imageCaptions.asStateFlow()

    private val pictureCache by lazy { DocumentPreviewCache(File(applicationContext.cacheDir, "document-pictures")) }

    /**
     * The gateway-dictation gate from the same `/status` probe; null until it lands and
     * for a gateway that predates the field. Cleared on every rebuild, so a new pairing
     * starts on on-device dictation until its own gateway says otherwise.
     */
    private val _dictation = MutableStateFlow<DictationStatusDto?>(null)
    val dictation: StateFlow<DictationStatusDto?> = _dictation.asStateFlow()

    /**
     * What the gateway's status says a watch relayed through this phone may do, read as
     * one value so a consumer never pairs one status's dictation gate with another's
     * capture gate. Null until this session has read a status.
     */
    data class WatchRelayStatus(val dictation: DictationStatusDto?, val capture: WatchCaptureStatusDto)

    private val _watchRelayStatus = MutableStateFlow<WatchRelayStatus?>(null)
    val watchRelayStatus: StateFlow<WatchRelayStatus?> = _watchRelayStatus.asStateFlow()
    private val _relayConsentPrompt = MutableStateFlow<RelayConsentPrompt?>(null)
    override val relayConsentPrompt: StateFlow<RelayConsentPrompt?> = _relayConsentPrompt.asStateFlow()
    private val _pushPlan = MutableStateFlow<PushPlanState>(PushPlanState.Checking)
    val pushPlan: StateFlow<PushPlanState> = _pushPlan.asStateFlow()
    private val _pushRegistrationFailed = MutableStateFlow(false)
    val pushRegistrationFailed: StateFlow<Boolean> = _pushRegistrationFailed.asStateFlow()

    /** Set when a re-pair lands on a new session, until the shell shows it or setup confirms instead. */
    private val _reconnectedNotice = MutableStateFlow<ReconnectedNotice?>(null)
    val reconnectedNotice: StateFlow<ReconnectedNotice?> = _reconnectedNotice.asStateFlow()

    fun dismissReconnectedNotice() {
        _reconnectedNotice.value = null
    }
    private val relayConsentDeferral = RelayConsentDeferral()
    private val pushRegistrationMutex = Mutex()
    private val notificationDrainMutex = Mutex()
    private val revocationDrainMutex = Mutex()
    private val statusProbeSerializer = StatusProbeSerializer()
    private val transport = SessionTransport()
    private val deviceTokenRotator by lazy { DeviceTokenRotator(KeystoreDeviceKeys()) }
    private val tokenRotationAttempts = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val deviceKeyBinder by lazy { DeviceKeyBinder(KeystoreDeviceKeys()) }

    /** Whether a status read has completed, in success or failure, for the current session. */
    private val statusProbed = MutableStateFlow(false)

    @Volatile
    var session: GatewaySession? = null
        private set

    init {
        rebuild(atLaunch = true)
    }

    suspend fun pairFromQr(raw: String): Pairing = pairAndBuild { pairingService.pair(raw) }

    /** A sign-in enrollment: the gateway holds this install's device key, so its token can rotate. */
    suspend fun pairFromEnrollment(raw: String): Pairing = pairAndBuild { pairingService.pairEnrolled(raw) }

    suspend fun pairManually(gatewayUrl: String, pairingCode: String, fingerprint: String?): Pairing =
        pairAndBuild { pairingService.pairManually(gatewayUrl, pairingCode, fingerprint) }

    /**
     * Records that a pairing is under way before its exchange persists
     * anything, so the session that follows — this one, or the next launch's
     * if the process dies in between — settles the phone's local state for it.
     */
    private suspend fun pairAndBuild(exchange: suspend () -> Pairing): Pairing {
        // Read before the session is built: settling the new pairing clears the repair mark.
        val repairing = phoneSetupRecord.repairing
        pairingOperation(PairingStage.PREPARE_DEVICE) { phoneSetupRecord.beginPairing() }
        val pairing = try {
            exchange()
        } catch (error: Throwable) {
            // Cleanup must never replace the failure (including cancellation) we are reporting.
            runCatching {
                if (pairingService.current() == null) phoneSetupRecord.clearPairingPending()
            }
            throw error
        }
        pairingOperation(PairingStage.ACTIVATE_SESSION) { rebuild() }
        _reconnectedNotice.value = reconnectedNoticeAfterPairing(repairing, pairing)
        return pairing
    }

    /**
     * The gateway key this install is paired with under a strict key pin. It was learned without
     * the relay, so a sign-in that reaches this same key can trust the gateway's own decision.
     */
    fun pinnedGatewayKey(): String? =
        pairingService.current()?.takeIf { it.tlsMode == PairingTlsMode.PINNED_KEY_STRICT }?.spkiFingerprint

    fun updateGatewayUrl(url: String) {
        pairingService.updateGatewayURL(url)
        rebuild()
    }

    fun unpair() {
        _reconnectedNotice.value = null
        pairingService.stageUnpair()
        // The session goes first, so nothing it started — a first sync phone setup launched — outlives the pairing.
        rebuild()
        resetPhoneSetupSteps()
        // Nothing collects while unpaired. What the user turned on stays for this device, so
        // pairing it again resumes it and pairing another device starts clean (settleLocalState).
        localSourceState.unpaired()
        scope.launch { drainPendingDeviceRevocation() }
    }

    private suspend fun drainPendingDeviceRevocation() {
        revocationDrainMutex.withLock {
            while (true) {
                val pending = pairingService.pendingRevocation() ?: return@withLock
                val deviceId = pending.deviceId
                if (deviceId == null) {
                    pairingService.settlePendingRevocation(pending)
                    continue
                }
                val http = GatewayHttp(
                    transport.revocation(pending),
                    pending.url,
                    pending.token,
                    pending.pairingGeneration,
                )
                try {
                    AdminClient(http).revokeDevice(deviceId)
                    pairingService.settlePendingRevocation(pending)
                } catch (_: GatewayException.Unauthorized) {
                    pairingService.settlePendingRevocation(pending)
                } catch (_: GatewayException.Forbidden) {
                    pairingService.settlePendingRevocation(pending)
                } catch (_: GatewayException.NotFound) {
                    pairingService.settlePendingRevocation(pending)
                } catch (error: GatewayException.ServerError) {
                    if (error.status == 409) {
                        pairingService.settlePendingRevocation(pending)
                    } else {
                        return@withLock
                    }
                } catch (_: Exception) {
                    return@withLock
                }
            }
        }
    }

    /**
     * Re-pair with the gateway: wipe the current token and rebuild back to [AppState.Unpaired]
     * so the onboarding / pairing surface comes forward and the user can scan a fresh code.
     * Indexed data on the gateway is untouched. Mirrors the iOS "Re-pair with gateway" action.
     */
    fun beginRepair() {
        // The pairing that follows is this phone's own again: it keeps what the user turned on.
        phoneSetupRecord.beginRepair()
        _reconnectedNotice.value = null
        pairingService.unpair()
        rebuild()
        resetPhoneSetupSteps()
    }

    /**
     * Settles the phone's local source state for [pairing] (see [LocalSourceState.settle]).
     * At launch no step has run anything yet, and the steps are not built until this manager is.
     */
    private fun settleLocalState(pairing: Pairing, atLaunch: Boolean) {
        localSourceState.settle(pairing.deviceId) { if (!atLaunch) resetPhoneSetupSteps() }
    }

    /** No enable phone setup started, and nothing the user chose on its pages, outlives the pairing it was made for. */
    private fun resetPhoneSetupSteps() {
        phoneSetupSteps.get().forEach { step -> runCatching { step.reset() } }
    }

    fun requireSession(): GatewaySession =
        session ?: error("no active gateway session — app is unpaired")

    /** An asynchronous metadata result may update hints only for this still-current authority. */
    internal fun acceptDirectCandidates(updated: Pairing) {
        synchronized(this) {
            val active = session
            if (active != null && active.pairing.copy(directCandidates = updated.directCandidates) == updated) {
                active.pairing = updated
                _state.value = AppState.Paired(updated)
                // Background widgets and notifications read the atomic bundle on their next request.
                // Updating a hint never cancels an upload or replaces the authenticated session.
            }
        }
    }

    private fun rebuild(atLaunch: Boolean = false) {
        speechVocabulary.cache.reset()
        sourceRemovalReconciler.invalidateSession()
        sessionJob?.cancel()
        sessionJob = null
        sessionGeneration++
        session?.socket?.stop()
        session?.routes?.retire()
        session = null
        // Re-probe per rebuild; clear so a stale value from a prior pairing can't
        // surface an experimental feature against a non-experimental gateway.
        _modelHealth.value = dev.omnesis.android.transport.dto.ModelHealth()
        _experimentalEnabled.value = false
        _labAvailable.value = false
        _lab.value = dev.omnesis.android.transport.dto.LabFlags()
        _documentPicturesAvailable.value = false
        _developerEnabled.value = false
        tailscaleJoinNotified = false
        _tailscaleEmbed.value = false
        _watchApprovalStepUp.value = false
        _watchInstructionsDecide.value = null
        _watchTaskConfirm.value = false
        _watchOwnerPauseAvailable.value = false
        _watchCompilerMissing.value = false
        _watchCompileTranscript.value = null
        _tasksAvailable.value = false
        _taskNoteCaptureAvailable.value = false
        _taskConversationsAvailable.value = false
        _accessLevelEditingAvailable.value = false
        _ownerActionsAvailable.value = false
        _gatewayNotices.value = GatewayNotices()
        _sourceSettingsAvailable.value = false
        _modelPendingAvailable.value = false
        _dictation.value = null
        _watchRelayStatus.value = null
        _noteAgent.value = null
        _imageSearch.value = null
        _imageCaptions.value = null
        statusProbed.value = false
        _relayConsentPrompt.value = null
        _pushPlan.value = PushPlanState.Checking
        _pushRegistrationFailed.value = false
        relayConsentDeferral.clear()
        val pairing = pairingService.current()
        TaskWidgetUpdates.pairingChanged(applicationContext)
        if (pairing == null) {
            session = null
            relayEnroller.clearAll()
            sourceCatalog.clear()
            scope.launch { pictureCache.clear() }
            agentCoordinator.teardown()
            recordingAvailabilityMemory.forget()
            _recordingAvailability.value = RecordingAvailability.Availability.UNAVAILABLE
            _state.value = AppState.Unpaired
            return
        }
        // Unlike the gates cleared above, recordings start from this pairing's last
        // answer: a conversation can be recorded while the gateway is out of reach, and
        // the outbox holds it until the gateway is back. The status probe corrects it.
        // Set once per branch, so the tile and the shortcut never see a passing UNAVAILABLE.
        _recordingAvailability.value = recordingAvailabilityForBuild(recordingAvailabilityMemory.lastKnown(pairing.recordingKey()))
        settleLocalState(pairing, atLaunch)
        val upgrade = { onSystemTrustVerified(pairing) }
        val routes = PairedGatewayRoutes(pairing, pairingService, { paired, route -> GatewayDirectCandidateDiscovery.fetch(paired, route) }, ::acceptDirectCandidates)
        val httpClient = transport.http(pairing, upgrade, routes.http)
        val http = GatewayHttp(
            httpClient,
            pairing.url,
            pairing.token,
            pairing.pairingGeneration,
        )
        val streaming = transport.streaming(pairing, upgrade, routes.streaming)
        val socket = DeviceSocket(
            client = transport.socket(pairing, upgrade, routes.socket),
            directRoute = routes.socket,
            refreshHints = if (transport.refreshesHints(pairing)) ({ routes.refresh(); Unit }) else null,
            expectedDeviceId = transport.expectedDeviceId(pairing),
            gatewayUrl = pairing.url,
            token = pairing.token,
            scope = scope,
            capabilities = deviceCapabilities.withTlsMode(pairing.tlsMode.persistedValue),
            pathObserver = SystemNetworkPathObserver(applicationContext),
            onRouteEvent = { event ->
                _privacyRouteRevision.value += 1
                // What was learned on the old network no longer holds: the next connection tries
                // the home network first again.
                if (event != DeviceSocket.RouteEvent.PATH_CHANGED) routes.hintsMayBeReachable()
                // Idle pooled connections belong to the path that was left. Requests and streams
                // in flight are not touched; the next request connects on the current path.
                httpClient.connectionPool.evictAll()
                streaming.connectionPool.evictAll()
            },
        )
        val gateway = GatewayClient(http)
        val agent = AgentClient(http)
        val admin = AdminClient(http)
        val analytics = AnalyticsClient(http)
        val documents = DocumentsClient(http)
        val health = healthIntegration.buildCoordinator(analytics, socket::sendEvent)
        val distribution = distributionSourceIntegration.buildSession(analytics, documents, socket::sendEvent)
        val appUsage = appUsageIntegration.buildCoordinator(analytics, documents, socket::sendEvent)
        val activitySegments = activitySegmentsIntegration.buildCoordinator(analytics, documents, socket::sendEvent)
        val photos = photosIntegration.buildCoordinator(
            analytics, documents, admin, socket::sendEvent, pairing.deviceId,
            imageSearch = {
                val status = gateway.status()
                if (session?.gateway === gateway) {
                    _lab.value = status.effectiveLabFlags
                    _documentPicturesAvailable.value = status.documentPictures
                    _imageSearch.value = status.imageSearch
                }
                status.imageSearch.takeIf { status.effectiveLabFlags.imageUnderstanding }
            },
            imageUnderstanding = { lab.value.imageUnderstanding },
        )
        // Answers a gateway "Sync now" from the dispatch itself, so a source
        // no feature takes on is refused rather than falsely acked. Wired
        // before `start()` — a command arriving on the first frame would
        // otherwise be refused for want of a dispatcher.
        socket.dispatchSync = { sourceId ->
            val payload = buildJsonObject { put("sourceId", sourceId) }
            listOf(
                { healthIntegration.handleCommand(health, "source.sync", payload, scope) },
                { distribution.handleCommand("source.sync", payload, scope) },
                { appUsageIntegration.handleCommand(appUsage, "source.sync", payload, scope) },
                { activitySegmentsIntegration.handleCommand(activitySegments, "source.sync", payload, scope) },
                { photosIntegration.handleCommand(photos, "source.sync", payload, scope) },
            ).any { it() }
        }
        socket.start()
        val built = GatewaySession(
            pairing = pairing,
            routes = routes,
            vocabulary = TranscriptionVocabularyClient(http),
            gateway = gateway,
            search = SearchClient(http),
            pictures = DocumentPreviewLoader(http, pictureCache),
            admin = admin,
            privacySignals = dev.omnesis.android.transport.client.PrivacySignalEventSource(streaming, pairing.url, pairing.token),
            watchCompileEvents = dev.omnesis.android.transport.client.WatchCompileEventSource(streaming, pairing.url, pairing.token),
            privacyLiveAnswerEvents = dev.omnesis.android.transport.client.PrivacyLiveAnswerEventSource(
                streaming,
                pairing.url,
                pairing.token,
            ),
            historyImportEvents = dev.omnesis.android.transport.client.HistoryImportEventSource(streaming, pairing.url, pairing.token),
            agent = agent,
            notes = NotesClient(http),
            recordings = RecordingsClient(http),
            watches = WatchesClient(http),
            policies = PrivacyPolicyClient(http),
            gatewaySettings = GatewaySettingsClient(http),
            tasks = TasksClient(http),
            socket = socket,
            analytics = analytics,
            documents = documents,
            health = health,
            distribution = distribution,
            appUsage = appUsage,
            activitySegments = activitySegments,
            photos = photos,
            initialNotifications = pairing.deviceId
                ?.let(pairingService::pushClaimCredential)
                ?.let { token ->
                    NotificationsClient(
                        GatewayHttp(
                            transport.http(pairing, null, routes.http),
                            pairing.url,
                            token,
                        ),
                    )
                },
            agentEventSourceFactory = {
                AgentEventSource(streaming, pairing.url, pairing.token)
            },
            deviceHttp = http,
        )
        session = built
        // Everything the session starts is a child of its job, so a rebuild cancels the
        // launch reads still in flight along with the loops: none of them reaches the
        // gateway, or writes its reply into shared state, after the session ends.
        sessionJob = scope.launch {
            launch { sourceCatalog.load(built.admin) }
            // Probe the gateway's status so the drawer + composer can gate
            // experimental and developer surfaces. Best-effort: a failed/old-gateway
            // probe leaves them `false`, keeping those surfaces hidden. The
            // `session === built` guard drops a probe that resolves after a newer
            // rebuild replaced the session, so a slow status read can't light gated
            // surfaces against a gateway we have since re-paired away from.
            launch {
                probeStatus(built)
            }
            launch { rotateDeviceTokenIfDue(built, http) }
            launch {
                pushRegistrationMutex.withLock {
                    retryPushRegistrationForSession(
                        captured = built,
                        isCurrent = { session === it },
                        ensureClaimCredential = ::ensurePushClaimCredential,
                        refreshPlan = ::refreshPushPlan,
                        registerCarrierToken = { current, plan -> registerFcmToken(current, plan = plan) },
                    )
                }
                drainPendingNotifications(maxItems = NOTIFICATION_DRAIN_LIMIT)
            }
            suspend fun reconcileRemovals() {
                try {
                    sourceRemovalReconciler.reconcile {
                        val removed = built.admin.sourcesToWithdraw(pairing.deviceId)
                        if (session === built) removed else emptyList()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w("Omnesis:session", "Source removal refresh failed: ${e::class.simpleName}")
                }
            }
            launch {
                socket.state.collect { state ->
                    if (state is dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState.Connected) {
                        // A reconnect is where a restarted or updated gateway first shows,
                        // so search re-reads its capabilities on the next query.
                        built.search.invalidateSearchCapabilities()
                        reconcileRemovals()
                    }
                }
            }
            launch {
                socket.commands.collect { command ->
                    if (command.type == "source.removed") {
                        reconcileRemovals()
                    }
                }
            }
            launch {
                socket.events.collect { event ->
                    if (event.type == "source.removed") reconcileRemovals()
                    if (event.type == "push.available") {
                        drainPendingNotifications(maxItems = NOTIFICATION_DRAIN_LIMIT)
                    }
                }
            }
            healthIntegration.launchInitialSync(health, this)
            distribution.launchInitialSync(this)
            appUsageIntegration.launchInitialSync(appUsage, this)
            activitySegmentsIntegration.launchInitialSync(activitySegments, this)
            photosIntegration.launchInitialSync(photos, this)
        }
        agentCoordinator.rebuild(agent, built.newAgentEventSource(), "${pairing.url}:${pairing.accountId}:${pairing.deviceId}")
        _state.value = AppState.Paired(pairing)
    }

    /** Best-effort registration for an FCM rotation callback. Never logs the token. */
    suspend fun registerCurrentFcmToken(token: String) {
        if (token.isBlank()) return
        val current = session ?: return
        pushRegistrationMutex.withLock {
            if (session === current) ensurePushClaimCredential(current)
            if (session === current) registerFcmToken(current, token)
        }
    }

    /** Start one foreground visit before its queued registration retry runs. */
    fun beginForegroundVisit() {
        relayConsentDeferral.beginForegroundVisit()
    }

    /** Tell the device socket the user is back, so a pending retry need not wait out its backoff. */
    fun appDidBecomeActive() {
        session?.socket?.appDidBecomeActive()
    }

    fun appDidEnterBackground() {
        session?.socket?.appDidEnterBackground()
    }

    /** Retry the best-effort registration queued by the foreground owner. */
    suspend fun retryFcmRegistration() {
        drainPendingDeviceRevocation()
        val current = session ?: return
        pushRegistrationMutex.withLock {
            retryPushRegistrationForSession(
                captured = current,
                isCurrent = { session === it },
                ensureClaimCredential = ::ensurePushClaimCredential,
                refreshPlan = ::refreshPushPlan,
                registerCarrierToken = { captured, plan -> registerFcmToken(captured, plan = plan) },
            )
        }
        drainPendingNotifications(maxItems = NOTIFICATION_DRAIN_LIMIT)
    }

    override fun dismissRelayConsent() {
        val prompt = _relayConsentPrompt.value ?: return
        if (prompt.requesting) return
        relayConsentDeferral.dismiss(relayConsentIdentity(prompt.deviceId, prompt.appId))
        _relayConsentPrompt.value = null
    }

    /** Allows the relay in the manager's own scope, so leaving the screen that asked never cancels it half-way. */
    override fun allowRelayConsent() {
        scope.launch { grantRelayConsent() }
    }

    private suspend fun grantRelayConsent() {
        val current = session ?: return
        val prompt = _relayConsentPrompt.value ?: return
        val deviceId = current.pairing.deviceId ?: return
        if (prompt.deviceId != deviceId || prompt.appId != BuildConfig.APPLICATION_ID) return
        pushRegistrationMutex.withLock {
            if (session !== current || _relayConsentPrompt.value != prompt) return
            requestRelayConsent(_relayConsentPrompt, prompt, isCurrent = { session === current }) {
                grantRelayConsentForSession(
                    captured = current,
                    isCurrent = { session === it },
                    grant = { it.admin.grantRelayPushConsent(deviceId, prompt.appId) },
                    replanAndRegister = { registerFcmToken(it) },
                )
            }
        }
    }

    /** One serialized claim/render/confirm lane shared by FCM, WS, and foreground retry. */
    suspend fun drainPendingNotifications(
        maxItems: Int = NOTIFICATION_DRAIN_LIMIT,
        onClaimFailure: (Throwable) -> Unit = {},
        onClaimStarted: () -> Unit = {},
        onClaimCompleted: () -> Unit = {},
    ): Int =
        notificationDrainMutex.withLock {
            val current = session ?: return@withLock 0
            drainClaimedNotifications(
                session = current,
                maxItems = maxItems.coerceIn(0, NOTIFICATION_DRAIN_LIMIT),
                isCurrent = { session === it },
                claim = ::claimNotification,
                render = { captured, delivery ->
                    pushManager.showClaimedOutcome(delivery, captured.pairing.deviceId)
                },
                reportDisabled = ::reportNotificationHealth,
                onClaimFailure = onClaimFailure,
                onClaimStarted = onClaimStarted,
                onClaimCompleted = onClaimCompleted,
                confirm = ::confirmNotification,
            )
        }

    suspend fun reportNotificationHealth(captured: GatewaySession? = session) {
        if (!pushManager.configured) return
        val current = captured ?: return
        if (session !== current) return
        val deviceId = current.pairing.deviceId ?: return
        try {
            current.admin.reportPushHealth(deviceId, pushManager.deliveryHealth())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Best-effort health reporting must not make foregrounding fail.
        }
    }

    /** Retry leased notifications after permission restoration even without a fresh carrier wake. */
    suspend fun drainNotifications() {
        drainPendingNotifications(maxItems = NOTIFICATION_DRAIN_LIMIT)
    }

    /** Claim with the narrow credential, rotating it once if the gateway revoked it. */
    suspend fun claimNotification(current: GatewaySession): ClaimedNotificationDelivery? {
        var notifications = current.notifications ?: return null
        try {
            return notifications.claim()
        } catch (_: GatewayException.Unauthorized) {
            pushRegistrationMutex.withLock {
                if (session !== current) return null
                if (current.notifications === notifications) {
                    current.notifications = null
                    pairingService.clearPushClaimCredential()
                    ensurePushClaimCredential(current)
                }
                notifications = current.notifications ?: return null
            }
            return notifications.claim()
        }
    }

    /** Confirm through the current narrow credential only. */
    suspend fun confirmNotification(current: GatewaySession, deliveryId: String) {
        if (session !== current) return
        current.notifications?.confirm(deliveryId)
    }

    /**
     * Refresh feature-gate state after a settings mutation that can change readiness, or
     * when a surface that depends on it opens. False when no status could be read.
     */
    suspend fun refreshStatus(): Boolean = session?.let { probeStatus(it) } != null

    /**
     * Suspends until the current pairing's gateway status has been read once — or the
     * read has failed — so the feature gates it sets, gateway dictation and the speech
     * vocabulary among them, are no longer the unknowns of a cold start. Returns at
     * once while unpaired. The caller bounds the wait.
     */
    suspend fun awaitStatusProbe() {
        if (session == null) return
        statusProbed.first { it }
    }

    /**
     * The status this session read, or null when the read failed or a newer session replaced it.
     * Every successful read can start the device-key binding, so a gateway upgraded under a
     * running app is bound at its next status refresh.
     */
    private suspend fun probeStatus(current: GatewaySession): StatusSnapshot? =
        statusProbeSerializer.run {
            readStatus(current).also { if (session === current) statusProbed.value = true }
        }?.also { status -> bindDeviceKeyIfAdvertised(current, status) }

    private suspend fun readStatus(current: GatewaySession): StatusSnapshot? {
        if (session !== current) return null
        // Re-reading status may reveal an updated gateway, so search re-asks its capabilities.
        val vocabularyOwner = speechVocabulary.cache.ownerToken()
        current.search.invalidateSearchCapabilities()
        val status = runCatching { current.gateway.status() }.getOrElse {
            if (session === current && (it is GatewayException.Unauthorized || it is GatewayException.Forbidden)) {
                speechVocabulary.cache.reset(expectedOwner = vocabularyOwner)
            }
            return null
        }
        if (session !== current) return null
        _modelHealth.value = status.modelHealth
        _experimentalEnabled.value = status.experimental
        _labAvailable.value = status.labAvailable
        _lab.value = status.effectiveLabFlags
        _documentPicturesAvailable.value = status.documentPictures
        _recordingAvailability.value = recordingAvailability(status).also {
            recordingAvailabilityMemory.remember(current.pairing.recordingKey(), it)
        }
        _developerEnabled.value = status.developer
        _tailscaleEmbed.value = status.tailscaleEmbed || tailscaleJoinNotified
        _watchApprovalStepUp.value = status.watchApprovalStepUp
        _watchInstructionsDecide.value = status.watchInstructionsDecide
        _watchTaskConfirm.value = status.watchTaskConfirm
        _watchOwnerPauseAvailable.value = status.watchOwnerPause
        _watchCompilerMissing.value = status.watchCompiler?.modelAssigned == false
        _watchCompileTranscript.value = status.watchCompileTranscript
        val tasksWereAvailable = _tasksAvailable.value
        _tasksAvailable.value = status.tasksAvailable
        if (!_tasksAvailable.value) TaskWidgetUpdates.tasksDisabled(applicationContext)
        else if (!tasksWereAvailable) TaskWidgetUpdates.refresh(applicationContext)
        _taskNoteCaptureAvailable.value = status.taskNoteCapture
        _taskConversationsAvailable.value = status.taskConversations
        _accessLevelEditingAvailable.value = status.accessLevelEditing
        _ownerActionsAvailable.value = status.ownerActions
        _gatewayNotices.value = GatewayNotices.of(status)
        _sourceSettingsAvailable.value = status.sourceSettings
        _modelPendingAvailable.value = status.modelPending
        _dictation.value = status.dictation
        _watchRelayStatus.value =
            WatchRelayStatus(status.dictation, status.watchCapture ?: WatchCaptureStatusDto())
        _noteAgent.value = status.noteAgent
        _imageSearch.value = status.imageSearch
        _imageCaptions.value = status.imageCaptions
        this.current()?.let { childScope ->
            speechVocabulary.cache.warm(status.transcriptionVocabulary, Locale.getDefault().toLanguageTag(), childScope, ownerToken = vocabularyOwner, fetch = current.vocabulary::fetch)
        }
        return status
    }

    private companion object {
        const val NOTIFICATION_DRAIN_LIMIT = 20
    }

    private suspend fun refreshPushPlan(current: GatewaySession): PushPlan? {
        val deviceId = current.pairing.deviceId ?: return null
        val result: Result<PushPlan> = try {
            Result.success(current.admin.pushPlan(deviceId, BuildConfig.APPLICATION_ID))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Result.failure(error)
        }
        if (session !== current) return null
        _pushPlan.value = result.fold({ PushPlanState.Ready(it) }, { PushPlanState.Failed })
        return result.getOrNull()
    }

    private suspend fun registerFcmToken(
        current: GatewaySession,
        suppliedToken: String? = null,
        plan: PushPlan? = null,
    ): Boolean {
        if (session !== current) return false
        val deviceId = current.pairing.deviceId ?: return false
        val token = suppliedToken ?: pushManager.currentRegistrationToken()
        if (token == null) {
            if (shouldOfferRelayConsentWithoutToken(pushManager.configured, plan) && session === current) {
                offerRelayConsent(deviceId)
            }
            if (session === current && pushManager.configured &&
                (plan?.transport == "direct-fcm" || plan?.transport == "relay")
            ) _pushRegistrationFailed.value = true
            return false
        }
        val projectId = BuildConfig.FIREBASE_PROJECT_ID.takeIf { it.isNotBlank() } ?: return false
        if (session !== current) return false
        val registered = runCatching {
            val selectedPlan = plan ?: refreshPushPlan(current) ?: return@runCatching false
            if (session !== current) return@runCatching false
            if (selectedPlan.transport == "relay") _pushRegistrationFailed.value = false
            relayEnroller.reconcilePlan(
                selectedRelayUrl = selectedPlan.relayUrl.takeIf { selectedPlan.transport == "relay" },
                registrationToken = token,
                appId = BuildConfig.APPLICATION_ID,
                deviceId = deviceId,
                gatewayUrl = current.pairing.url,
            )
            val consentIdentity = relayConsentIdentity(deviceId, BuildConfig.APPLICATION_ID)
            if (relayConsentRequired(selectedPlan)) {
                offerRelayConsent(deviceId)
                return@runCatching false
            }
            if (selectedPlan.transport != "relay") clearRelayConsentPrompt(consentIdentity)
            when (selectedPlan.transport) {
                "direct-fcm" -> {
                    current.admin.setDirectFcmPushRegistration(deviceId, token, projectId)
                    true
                }
                "relay" -> {
                    val relayUrl = selectedPlan.relayUrl?.takeIf { it.isNotBlank() }
                        ?: return@runCatching false
                    if (!relayEnroller.shouldRotate(
                            relayUrl,
                            token,
                            BuildConfig.APPLICATION_ID,
                            deviceId,
                            current.pairing.url,
                        )
                    ) {
                        clearRelayConsentPrompt(consentIdentity)
                        return@runCatching true
                    }
                    beginRelayEnrollmentForSession(
                        captured = current,
                        isCurrent = { session === it },
                        begin = {
                            relayEnroller.begin(
                                relayUrl = relayUrl,
                                registrationToken = token,
                                appId = BuildConfig.APPLICATION_ID,
                                deviceId = deviceId,
                                gatewayUrl = current.pairing.url,
                            )
                        },
                        clearCurrentPrompt = { clearRelayConsentPrompt(consentIdentity) },
                        // rebuild() may have cleared the old challenge while this
                        // request was in flight; do not restore stale pending state.
                        clearStalePending = relayEnroller::clearPending,
                    )
                    // The carrier accepted the challenge, but registration is
                    // not complete until its nonce is verified and stored.
                    false
                }
                "unavailable" -> false
                else -> false
            }
        }.getOrDefault(false)
        if (session === current && (plan ?: (_pushPlan.value as? PushPlanState.Ready)?.plan)?.transport == "direct-fcm") {
            _pushRegistrationFailed.value = !registered
        }
        return registered
    }

    private fun offerRelayConsent(deviceId: String) {
        val identity = relayConsentIdentity(deviceId, BuildConfig.APPLICATION_ID)
        if (!relayConsentDeferral.shouldOffer(identity)) return
        val existing = _relayConsentPrompt.value
        if (existing?.deviceId != deviceId || existing.appId != BuildConfig.APPLICATION_ID) {
            _relayConsentPrompt.value = RelayConsentPrompt(deviceId, BuildConfig.APPLICATION_ID)
        }
    }

    private fun clearRelayConsentPrompt(consentIdentity: String) {
        if (_relayConsentPrompt.value?.let { relayConsentIdentity(it.deviceId, it.appId) } == consentIdentity) {
            _relayConsentPrompt.value = null
        }
        relayConsentDeferral.clear()
    }

    private suspend fun ensurePushClaimCredential(current: GatewaySession) {
        if (current.notifications != null || session !== current) return
        val deviceId = current.pairing.deviceId ?: return
        val minted = runCatching {
            current.admin.createToken(
                deviceId = deviceId,
                scopes = listOf("push:claim"),
                name = "Android notifications",
            )
        }.getOrNull() ?: return
        if (minted.deviceId != deviceId || minted.scopes != listOf("push:claim") || minted.token.isBlank()) {
            runCatching { current.admin.revokeToken(minted.id) }
            return
        }
        if (session !== current) {
            // A re-pair raced the mint. Do not leave an unused narrow credential
            // behind on the old gateway.
            runCatching { current.admin.revokeToken(minted.id) }
            return
        }
        pairingService.setPushClaimCredential(deviceId, minted.token)
        current.notifications = NotificationsClient(
            GatewayHttp(
                transport.http(current.pairing, null, current.routes.http),
                current.pairing.url,
                minted.token,
            ),
        )
    }

    /** Finish a relay challenge only for the pairing that initiated it. */
    suspend fun completeRelayEnrollment(nonce: String) {
        val current = session ?: return
        val deviceId = current.pairing.deviceId ?: return
        pushRegistrationMutex.withLock {
            if (session !== current) return
            val token = pushManager.currentRegistrationToken() ?: return
            val projectId = BuildConfig.FIREBASE_PROJECT_ID.takeIf { it.isNotBlank() } ?: return
            val plan = runCatching {
                current.admin.pushPlan(deviceId, BuildConfig.APPLICATION_ID)
            }.getOrNull() ?: return
            if (session !== current) return
            val selectedRelayUrl = plan.relayUrl.takeIf { plan.transport == "relay" }
            relayEnroller.reconcilePlan(
                selectedRelayUrl = selectedRelayUrl,
                registrationToken = token,
                appId = BuildConfig.APPLICATION_ID,
                deviceId = deviceId,
                gatewayUrl = current.pairing.url,
            )
            when (plan.transport) {
                "direct-fcm" -> {
                    runCatching {
                        current.admin.setDirectFcmPushRegistration(deviceId, token, projectId)
                    }
                    return
                }
                "relay" -> if (selectedRelayUrl == null) return
                "unavailable" -> return
                else -> return
            }
            val verified = runCatching {
                relayEnroller.verify(nonce, deviceId, current.pairing.url)
            }.getOrNull() ?: return
            if (session !== current) return
            val stored = runCatching {
                current.admin.setRelayPushRegistration(
                    deviceId,
                    verified.relayUrl,
                    verified.credential,
                )
            }.isSuccess
            if (stored && session === current) {
                relayEnroller.markRegistered(
                    verified.relayUrl,
                    token,
                    BuildConfig.APPLICATION_ID,
                    deviceId,
                    current.pairing.url,
                )
            }
        }
    }

    private fun relayConsentIdentity(deviceId: String, appId: String): String =
        "$deviceId\u001f$appId"

    /**
     * A pinned session's gateway proved a publicly trusted certificate for its DNS
     * name. Called on the TLS handshake thread, so it only posts: the main thread
     * switches the pairing to system trust and rebuilds the session, the same path
     * as a gateway URL change. A callback from a session that a re-pair, unpair or
     * URL change has since replaced does nothing.
     */
    private fun onSystemTrustVerified(verified: Pairing) {
        scope.launch(Dispatchers.Main) {
            if (pairingService.current() == verified && pairingService.upgradeTrustToSystem()) rebuild()
        }
    }

    /** Tried once per pairing per process: a gateway without the routes costs one request a launch. */
    private suspend fun rotateDeviceTokenIfDue(current: GatewaySession, http: GatewayHttp) {
        val pairing = current.pairing
        val rotator = deviceTokenRotator
        val deviceId = pairing.deviceId ?: return
        if (!rotator.due(pairing) || !tokenRotationAttempts.add(deviceId)) return
        if (rotator.rotate(pairing, http, pairingService) && session === current) {
            scope.launch(Dispatchers.Main) { if (session === current) rebuild() }
        }
    }

    /**
     * Starts the binding in the session's own scope, so it never delays the status read's caller
     * and ends with the session. The binder sends nothing unless [status] advertises binding,
     * keeps one attempt per pairing in flight, and its stored record spaces out retries.
     */
    private fun bindDeviceKeyIfAdvertised(current: GatewaySession, status: StatusSnapshot) {
        if (!status.supportsDeviceKeyBinding || session !== current) return
        val sessionScope = this.current() ?: return
        sessionScope.launch {
            if (session === current) deviceKeyBinder.bind(current.pairing, status, current.deviceHttp, pairingService)
        }
    }
}

/**
 * Which pairing a remembered recordings answer belongs to. The token-row id changes with
 * every pairing, even to the same gateway; an older pairing without one falls back to the
 * gateway and device it names.
 */
internal fun Pairing.recordingKey(): String = pairingGeneration ?: "$url\u001f${deviceId.orEmpty()}"

/** Recordings need experimental mode and the `recordings` capability, and transcription left on. */
internal fun recordingAvailability(
    status: StatusSnapshot,
    enabled: Boolean = BuildConfig.CONVERSATION_RECORDING_ENABLED,
): RecordingAvailability.Availability = when {
    !enabled -> RecordingAvailability.Availability.UNAVAILABLE
    !status.experimental || !status.recordings -> RecordingAvailability.Availability.UNAVAILABLE
    status.dictation?.enabled == false -> RecordingAvailability.Availability.TRANSCRIPTION_OFF
    else -> RecordingAvailability.Availability.AVAILABLE
}

/** A cached gateway answer cannot enable a feature omitted from this app edition. */
internal fun recordingAvailabilityForBuild(
    remembered: RecordingAvailability.Availability,
    enabled: Boolean = BuildConfig.CONVERSATION_RECORDING_ENABLED,
): RecordingAvailability.Availability =
    if (enabled) remembered else RecordingAvailability.Availability.UNAVAILABLE
