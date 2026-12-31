// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import android.util.Log
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.designsystem.components.NoticeAnswer
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.setup.notices.toNoticeUi
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.sources.SourceChange
import dev.omnesis.android.sources.SourceChanges
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.client.cancelContentPass
import dev.omnesis.android.transport.client.decideWaiting
import dev.omnesis.android.transport.client.resyncSourceContent
import dev.omnesis.android.transport.client.resyncSourceMember
import dev.omnesis.android.transport.client.sourceWatermark
import dev.omnesis.android.transport.dto.ContentPass
import dev.omnesis.android.transport.dto.DeviceCurrency
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.IndexStats
import dev.omnesis.android.transport.dto.InternalSource
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentOffer
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceActionAnswer
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.dto.SourceWaitingDecision
import dev.omnesis.android.transport.dto.SourceWatermark
import dev.omnesis.android.transport.dto.currencyByDevice
import dev.omnesis.android.transport.resyncOffer
import dev.omnesis.android.transport.resyncSteps
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.transport.ws.DeviceSocket.WsEvent
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.gatewayActionError
import dev.omnesis.android.ui.sources.add.AttentionNames
import dev.omnesis.android.ui.sources.add.SignInAgainGroup
import dev.omnesis.android.ui.sources.add.SetupCatalogue
import dev.omnesis.android.ui.sources.add.SourceAttention
import dev.omnesis.android.ui.sources.add.SourcePageSetup
import dev.omnesis.android.ui.sources.add.catalogue
import dev.omnesis.android.ui.sources.add.listed
import dev.omnesis.android.ui.sources.add.sourceSetup
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive
import javax.inject.Inject

/**
 * Detail view-model for one source, and for the page about it. Carries display state plus which action runs and what
 * the last one left to say, so each row shows its own.
 *
 * The mutating actions hit the gateway admin surface (mirroring the iOS `AdminCoordinator`):
 * sync now (`POST /admin/sources/:id/sync`), pause/resume (`PATCH /admin/sources/:id`),
 * resync (`POST /admin/sources/:id/resync`, or delete-all then sync on a gateway that predates
 * resync modes) and remove (`DELETE /admin/sources/:id`). Each reads the source again on success. On a source several devices can
 * host, a device joins (`POST /admin/sources/:id/members`) or leaves
 * (`DELETE /admin/sources/:id/members/:deviceId`); a source only one may host moves to another
 * (`PATCH /admin/sources/:id`).
 */
data class SourceDetailUi(
    val sourceId: String,
    val label: String,
    val accountId: String,
    val icon: SourceIconModel,
    val type: String,
    val hostDevices: List<SourceHostDeviceUi>,
    val syncState: String,
    val lastSyncAt: String?,
    val percentIndexed: Double?,
    val progressPercent: Double?,
    val progressMessage: String?,
    val paused: Boolean = false,
    val unit: String? = null,
    val progressTotal: Int? = null,
    val progressDone: Int? = null,
    /** The action under way; one runs at a time. */
    val running: SourceDetailAction? = null,
    /** What the last action did, or why it failed. */
    val result: SourceActionResult? = null,
    /** Gateway-internal source (a dataset the gateway hosts itself): read-only, no sync actions. */
    val isInternal: Boolean = false,
    val archived: Boolean = false,
    /**
     * Notices no listed host device claims — e.g. a gateway-hosted source, or a member
     * on a device the record does not list. Shown first on the page.
     */
    val notices: List<NoticeUi> = emptyList(),
    /** What Resync can do for this source on the paired gateway. */
    val resync: ResyncOffer = ResyncOffer.Choice(ResyncMode.entries),
    /** The kinds of content that can be read again alone. */
    val resyncContents: Map<ResyncContent, ResyncContentOffer> = emptyMap(),
    /** The resyncs of one kind of content that are under way or stopped early. */
    val contentPasses: Map<ResyncContent, ContentPass> = emptyMap(),
    /** Whether a resync from scratch says what it does to what the Brain built. */
    val resyncBrainNote: Boolean = false,
    /** The gateway serves this source's settings, so the Settings action is offered. */
    val settingsAvailable: Boolean = false,
    /** What the source offers about the devices that host it. */
    val admin: SourceAdminUi = SourceAdminUi(),
    /** What the setup of its type does for it. */
    val setup: SourcePageSetup = SourcePageSetup(),
    /** How far the source's data is known to reach, read for the page about it. */
    val coverage: Loadable<SourceWatermark?>? = null,
    /** How current each device leaves the source; empty on a gateway that does not say, where [coverage] stands in. */
    val currency: List<DeviceCurrency> = emptyList(),
    /** The sign-in the source runs on, when it runs on one. */
    val signIn: SignInAgainGroup? = null,
    /** How the sources and devices of [signIn] are called. */
    val signInNames: AttentionNames = AttentionNames(),
    /** The devices to pair again before the source is whole. */
    val reconnects: List<DeviceRecord> = emptyList(),
) {
    val contentPassUnderWay: Boolean get() = contentPasses.values.any { it.passState?.underWay == true }
}

/** The rows of a source's page that act on it. */
enum class SourceDetailAction { Sync, Pause, Resync, StopContentPass, RetryContentPass, Hosts, Waiting, Remove }

/** What [action] left behind: a [note], or the [error] it ended with; neither when its row says enough. */
data class SourceActionResult(val action: SourceDetailAction, val note: SourceActionNote? = null, val error: String? = null)

data class SourceHostDeviceUi(
    val id: String,
    val name: String?,
    /** The gateway's notices for this source on this device, most severe first. */
    val notices: List<NoticeUi> = emptyList(),
    /** What this device is doing; null where only one device hosts the source. */
    val state: MemberState? = null,
    val lastSyncAt: String? = null,
)

/** Whether a re-fetched [status] belongs to the detail showing [sourceId]. */
internal fun isStatusFor(sourceId: String, status: SourceSyncStatus): Boolean = status.sourceId == sourceId

/** The source is gone. [removedLabel] names it when the person removed it from this page. */
internal class SourceNoLongerAvailable(val removedLabel: String? = null) : IllegalStateException("Source removed")

@HiltViewModel
class SourceDetailViewModel @Inject constructor(
    private val session: SessionManager,
    private val catalog: SourceCatalog,
    private val changes: SourceChanges,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {

    val sourceId: String = checkNotNull(savedStateHandle["id"]) { "missing source id" }

    /**
     * Raw building blocks of the last successful fetch. Live WS `sync.status` events mutate
     * [sync] in place; [rebuild] re-derives the rendered [SourceDetailUi] from them so the
     * detail row mapping never has to be duplicated across load and live-update paths.
     */
    private data class Snapshot(
        val record: SourceRecord,
        val isInternal: Boolean = false,
        val sync: SourceSyncStatus?,
        val index: IndexStats?,
        val devices: List<DeviceRecord>,
        /** Read across every source, as one sign-in can feed several. */
        val signIn: SignInAgainGroup? = null,
        /** What can be set up; null when the gateway would not say, and the page offers nothing of it. */
        val catalogue: SetupCatalogue? = null,
    ) {
        val deviceNames: Map<String, String> = devices.associate { it.id to it.name }
    }

    private val loads = SourceDetailLoads<SourceDetailUi>()
    private val _state = loads.state
    val state = _state.asStateFlow()

    private var snapshot: Snapshot? = null

    /** Kept beside [snapshot], as every update of the page is built from both. */
    private var running: SourceDetailAction? = null
    private var result: SourceActionResult? = null

    /** The person removed the source here, so its absence is confirmed rather than reported. */
    private var removedHere = false

    private val refetcher = SyncStatusRefetcher(
        scope = viewModelScope,
        fetch = { id -> session.requireSession().admin.syncStatus(id) },
        apply = ::replaceSyncStatus,
    )

    init {
        load()
        observeSocket()
        observeSettingsCapability()
    }

    /** Offer Settings as soon as the gateway's `/status` says it serves them. */
    private fun observeSettingsCapability() {
        viewModelScope.launch {
            session.sourceSettingsAvailable.collect {
                val snap = snapshot ?: return@collect
                _state.update { current ->
                    if (current is Loadable.Content) Loadable.Content(build(snap)) else current
                }
            }
        }
    }

    fun load() {
        val generation = loads.begin(clear = true)
        val ticket = refetcher.beginFullLoad()
        viewModelScope.launch {
            runCatching {
                val s = session.requireSession()
                coroutineScope {
                    val catalogReady = async { catalog.load(s.admin) }
                    val sources = async { s.admin.sourcesAndInternal() }
                    val sync = async { runCatching { s.admin.syncStatus() }.getOrDefault(emptyList()) }
                    val index = async { runCatching { s.gateway.indexStats() }.getOrNull() }
                    val devices = async { runCatching { s.admin.devices() }.getOrDefault(emptyList()) }
                    val catalogue = async { runCatching { session.sourceSetup().catalogue() }.getOrNull() }
                    catalogReady.await()

                    val (registered, inner) = sources.await()
                    val statuses = sync.await().associateBy { it.sourceId }
                    val (record, isInternal) = resolveRecord(registered, inner)
                        ?: throw SourceNoLongerAvailable()

                    Snapshot(
                        record = record,
                        isInternal = isInternal,
                        sync = statuses[sourceId],
                        index = index.await(),
                        devices = devices.await(),
                        signIn = SourceAttention.signInBehind(sourceId, registered.listed(), statuses, devices.await()),
                        catalogue = catalogue.await(),
                    )
                }
            }.fold(
                onSuccess = { loaded ->
                    if (!loads.owns(generation)) return@fold
                    val snap = reconciled(ticket, loaded)
                    snapshot = snap
                    loads.succeeded(generation, build(snap))
                },
                onFailure = {
                    if (it is SourceNoLongerAvailable && loads.owns(generation)) markRemoved() else loads.failed(generation, it)
                },
            )
        }
    }

    /**
     * Resolve [sourceId] to its record. A registered row always wins — an
     * internal id must never shadow a real registration. Internal ids
     * resolve to view-layer records (the id doubles as type and account);
     * every other field is inert — internal rows never reach a mutating action.
     */
    private fun resolveRecord(
        registered: List<SourceRecord>,
        inner: List<InternalSource>,
    ): Pair<SourceRecord, Boolean>? {
        registered.firstOrNull { it.id == sourceId }?.let { return it to false }
        val hit = inner.firstOrNull { it.id == sourceId } ?: return null
        return SourceRecord(id = hit.id, type = hit.id, accountId = hit.id) to true
    }

    /** Re-derive the rendered detail from the cached [snap]. A live update leaves a running action and its result alone. */
    private fun build(snap: Snapshot): SourceDetailUi {
        val st = snap.sync.takeUnless { snap.record.archived }
        val current = (_state.value as? Loadable.Content)?.value
        val hostIds = snap.record.hostDeviceIds()
        val attributed = attributeNotices(st, hostIds)
        val settingsAvailable = sourceSettingsOffered(
            session.sourceSettingsAvailable.value,
            snap.isInternal,
            snap.record.archived,
            snap.record.hasSettings,
        )
        val admin = if (snap.isInternal) {
            SourceAdminUi()
        } else {
            sourceAdminUi(snap.record, catalog.descriptor(sourceId), snap.devices, session.session?.pairing?.deviceId)
        }
        return SourceDetailUi(
            sourceId = sourceId,
            label = catalog.label(sourceId),
            accountId = snap.record.accountId,
            icon = catalog.iconModel(sourceId),
            type = snap.record.type,
            hostDevices = hostIds.map { id ->
                SourceHostDeviceUi(
                    id,
                    snap.deviceNames[id]?.takeIf(String::isNotBlank),
                    attributed.byDevice[id].orEmpty().toNoticeUi(),
                    state = if (hostIds.size > 1) {
                        memberState(snap.record, st, snap.devices.firstOrNull { it.id == id }, id)
                    } else {
                        null
                    },
                    lastSyncAt = st?.forDevice(id)?.lastSyncAt,
                )
            } + snap.record.archivedDevices.map { SourceHostDeviceUi(it.deviceId, "${it.name} (forgotten)") },
            syncState = if (snap.record.archived) "historical" else st?.state ?: "idle",
            lastSyncAt = st?.lastSyncAt,
            percentIndexed = snap.index?.bySource?.get(sourceId)?.percentIndexed,
            progressPercent = st?.progress?.let { progressPercent(it) },
            progressMessage = st?.progress?.message?.takeIf { it.isNotBlank() },
            paused = !snap.record.enabled && !snap.record.archived,
            archived = snap.record.archived,
            unit = (st?.unitName ?: catalog.unitName(sourceId))?.takeIf { it.isNotBlank() },
            progressTotal = st?.progress?.total,
            progressDone = st?.progress?.processed,
            running = running,
            result = result,
            isInternal = snap.isInternal,
            notices = attributed.unattributed.toNoticeUi(),
            resync = resyncOfferFor(snap),
            resyncContents = if (snap.isInternal) emptyMap() else snap.record.contentsToResync(),
            contentPasses = if (snap.isInternal || snap.record.archived) emptyMap() else snap.record.openContentPasses(),
            resyncBrainNote = resyncBrainNote(session.experimentalEnabled.value, session.lab.value),
            settingsAvailable = settingsAvailable,
            admin = admin,
            setup = snap.catalogue.takeUnless { snap.isInternal }
                ?.pageSetup(snap.record.type, canMove = HostChange.Move in admin.hostChanges, hasSettings = settingsAvailable)
                ?: SourcePageSetup(),
            coverage = current?.coverage,
            currency = st?.currencyByDevice.orEmpty(),
            signIn = snap.signIn,
            signInNames = AttentionNames(snap.signIn?.sourceIds.orEmpty().associateWith(catalog::label), snap.deviceNames),
            reconnects = SourceAttention.of(listOf(snap.record).listed(), listOfNotNull(st).associateBy { sourceId }, snap.devices)
                .reconnects.map { it.device },
        )
    }

    // --- Live WS updates (mirror the iOS AdminCoordinator) ---

    /**
     * Merge `sync.status` broadcasts for this source into the cached [Snapshot] and re-derive
     * in place. On a WS *re*connect, silently reload so a missed gateway restart can't leave
     * the detail stale. Fully generic — no per-source branching.
     */
    private fun observeSocket() {
        val socket = session.session?.socket ?: return
        viewModelScope.launch {
            socket.events.collect { event -> applyEvent(event) }
        }
        viewModelScope.launch {
            var sawConnect = false
            socket.state.collect { st ->
                if (st is ConnectionState.Connected) {
                    if (sawConnect) refresh() else sawConnect = true
                }
            }
        }
    }

    private fun applyEvent(event: WsEvent) {
        if (event.type == "source.removed" && event.payload["sourceId"]?.jsonPrimitive?.content == sourceId) {
            markRemoved()
            return
        }
        if (event.type == "source.updated" || event.type == "source.added") {
            refresh()
            return
        }
        if (event.type != "sync.status") return
        val snap = snapshot ?: return
        val broadcast = SyncStatusBroadcast.decode(event.payload) ?: return
        if (broadcast.sourceId != sourceId) return
        val merged = mergeSyncStatus(snap.sync, broadcast, sourceId)
        refetcher.onBroadcast(sourceId, snap.sync, merged, broadcast)
        val next = snap.copy(sync = merged)
        snapshot = next
        _state.update { current ->
            if (current is Loadable.Content) Loadable.Content(build(next)) else current
        }
    }

    /** [loaded] with this source's status kept where a later-started re-fetch answered. */
    private fun reconciled(ticket: Long, loaded: Snapshot): Snapshot {
        val kept = refetcher.reconcileFullLoad(
            ticket,
            listOfNotNull(loaded.sync).associateBy { it.sourceId },
            listOfNotNull(snapshot?.sync).associateBy { it.sourceId },
        )
        return loaded.copy(sync = kept[sourceId])
    }

    /** Swap in a freshly fetched status — the one place notices change between full loads. */
    private fun replaceSyncStatus(status: SourceSyncStatus) {
        val snap = snapshot ?: return
        if (!isStatusFor(sourceId, status)) return
        val next = snap.copy(sync = status)
        snapshot = next
        _state.update { current ->
            if (current is Loadable.Content) Loadable.Content(build(next)) else current
        }
    }

    /** Reads the source again without clearing the screen. */
    fun refresh() {
        val generation = loads.begin(clear = false)
        val ticket = refetcher.beginFullLoad()
        viewModelScope.launch {
            runCatching {
                val s = session.requireSession()
                coroutineScope {
                    val sources = async { s.admin.sourcesAndInternal() }
                    val sync = async { runCatching { s.admin.syncStatus() }.getOrDefault(emptyList()) }
                    val index = async { runCatching { s.gateway.indexStats() }.getOrNull() }
                    val devices = async { runCatching { s.admin.devices() }.getOrDefault(emptyList()) }
                    val catalogue = async { runCatching { session.sourceSetup().catalogue() }.getOrNull() }
                    val (registered, inner) = sources.await()
                    val (record, isInternal) = resolveRecord(registered, inner) ?: return@coroutineScope null
                    val statuses = sync.await().associateBy { it.sourceId }
                    Snapshot(
                        record = record,
                        isInternal = isInternal,
                        sync = statuses[sourceId],
                        index = index.await(),
                        devices = devices.await(),
                        signIn = SourceAttention.signInBehind(sourceId, registered.listed(), statuses, devices.await()),
                        catalogue = catalogue.await(),
                    )
                }
            }.onSuccess { snap ->
                if (!loads.owns(generation)) return@onSuccess
                if (snap == null) markRemoved() else {
                    val next = reconciled(ticket, snap)
                    snapshot = next
                    loads.succeeded(generation, build(next))
                }
            }

        }
    }

    private fun markRemoved() {
        // A phone that hosts the source can hear that it is gone before its own request is answered.
        if (running == SourceDetailAction.Remove) removedHere = true
        snapshot = null
        loads.removed(SourceNoLongerAvailable(removedLabel = if (removedHere) catalog.label(sourceId) else null))
        changes.announce(SourceChange.Removed(sourceId))
    }

    // --- Actions (mirror the iOS AdminCoordinator) ---

    fun syncNow() = runAction(SourceDetailAction.Sync) {
        SourceActionNote.Kind.Answered(SourceActionAnswer.Sync(session.requireSession().admin.syncSource(sourceId)))
    }

    /** Toggle enabled: pause a running source or resume a paused one. */
    fun togglePause() = runAction(SourceDetailAction.Pause) {
        val paused = (state.value as? Loadable.Content)?.value?.paused ?: false
        session.requireSession().admin.patchSource(sourceId, enabled = paused)
        null
    }

    /**
     * Resync the source through the requests its gateway understands ([resyncSteps]), or only
     * what one device sent, or only one kind of content.
     */
    fun resync(request: ResyncRequest) = runAction(SourceDetailAction.Resync) {
        val admin = session.requireSession().admin
        val (mode, deviceId, content) = request
        val answer = when {
            content != null -> SourceActionAnswer.Resync(admin.resyncSourceContent(sourceId, content, deviceId))
            deviceId != null -> SourceActionAnswer.Resync(admin.resyncSourceMember(sourceId, deviceId, mode))
            else -> {
                val offer = snapshot?.let(::resyncOfferFor) ?: ResyncOffer.Unavailable
                admin.runResync(sourceId, resyncSteps(offer, mode))
            }
        }
        answer?.let(SourceActionNote.Kind::Answered)
    }

    /** Stop reading one kind of content again. What it brought stays. */
    fun stopContentPass(content: ResyncContent) = runAction(SourceDetailAction.StopContentPass) {
        session.requireSession().admin.cancelContentPass(sourceId, content)
        null
    }

    /** Read one kind of content again after a reading that stopped early. */
    fun retryContentPass(content: ResyncContent) = runAction(SourceDetailAction.RetryContentPass) {
        session.requireSession().admin.resyncSourceContent(sourceId, content, null)
        null
    }

    /**
     * Reads how far the resyncs of one kind of content are until cancelled, as nothing announces
     * their progress. What cannot be read keeps what was last known.
     */
    suspend fun followContentPasses() = followContentPasses(sourceId, { session.requireSession().admin.sources() }) { passes ->
        val snap = snapshot ?: return@followContentPasses
        val next = snap.copy(record = snap.record.copy(contentPasses = passes))
        snapshot = next
        _state.update { current -> if (current is Loadable.Content) Loadable.Content(build(next)) else current }
    }

    /** Add, remove or swap a device that hosts the source. */
    fun changeHost(change: HostChange, deviceId: String) = runAction(SourceDetailAction.Hosts) {
        val admin = session.requireSession().admin
        when (change) {
            HostChange.Join -> admin.joinSourceMember(sourceId, deviceId)
            HostChange.Detach -> admin.detachSourceMember(sourceId, deviceId)
            HostChange.Move -> admin.patchSource(sourceId, deviceId = deviceId)
        }
        if (change == HostChange.Move) SourceActionNote.Kind.Moved(catalog.label(sourceId), deviceId) else null
    }

    /** Whether Omnesis waits for a device that stopped reporting. */
    fun answerWaiting(deviceId: String, answer: NoticeAnswer) = runAction(SourceDetailAction.Waiting) {
        val decision = when (answer) {
            NoticeAnswer.KEEP_WAITING, NoticeAnswer.WAIT_AGAIN -> SourceWaitingDecision.KEEP_WAITING
            NoticeAnswer.STOP_WAITING -> SourceWaitingDecision.STOP_WAITING
        }
        session.requireSession().admin.decideWaiting(sourceId, deviceId, decision)
        null
    }

    /** A gateway-internal source has nothing to read again. */
    private fun resyncOfferFor(snap: Snapshot): ResyncOffer =
        if (snap.isInternal) ResyncOffer.Unavailable else resyncOffer(snap.record.resyncModes)

    fun remove() = runAction(
        SourceDetailAction.Remove,
        onSuccess = {
            removedHere = true
            markRemoved()
        },
    ) {
        session.requireSession().admin.removeSource(sourceId)
        null
    }

    /** Read how far the source's data reaches, for the page about it. A gateway-internal source has no such record, and one whose status says how current it is needs none. */
    fun loadCoverage() {
        viewModelScope.launch {
            state.first { it is Loadable.Content }
            if (snapshot?.isInternal != false || snapshot?.sync?.currencyByDevice.orEmpty().isNotEmpty()) return@launch
            updateContent { it.copy(coverage = Loadable.Loading) }
            val coverage = runCatching { session.requireSession().admin.sourceWatermark(sourceId) }
                .fold({ Loadable.Content(it) }, { Loadable.Error(it) })
            updateContent { it.copy(coverage = coverage) }
        }
    }

    private fun runAction(
        action: SourceDetailAction,
        onSuccess: () -> Unit = {
            refresh()
            changes.announce(SourceChange.Updated(sourceId))
        },
        body: suspend () -> SourceActionNote.Kind?,
    ) {
        // The page offers a gateway-internal source no action, so reaching here is a mistake in the page.
        if (snapshot?.isInternal == true) {
            Log.w(TAG, "$action called for internal source $sourceId")
            return
        }
        if (_state.value !is Loadable.Content || running != null) return
        show(action, null)
        viewModelScope.launch {
            runCatching { body() }.fold(
                onSuccess = { said ->
                    show(null, SourceActionResult(action, note = said?.let { SourceActionNote(it, snapshot?.deviceNames.orEmpty()) }))
                    onSuccess()
                },
                onFailure = { show(null, SourceActionResult(action, error = gatewayActionError(it))) },
            )
        }
    }

    private fun show(running: SourceDetailAction?, result: SourceActionResult?) {
        this.running = running
        this.result = result
        updateContent { it.copy(running = running, result = result) }
    }

    private fun updateContent(transform: (SourceDetailUi) -> SourceDetailUi) {
        _state.update { current ->
            if (current is Loadable.Content) Loadable.Content(transform(current.value)) else current
        }
    }

    companion object {
        private const val TAG = "SourceDetailVM"
    }
}

/**
 * Whether a source's detail offers its Settings: only where the gateway serves them (an older
 * gateway lacks the routes), never for a gateway-internal or archived source, and not for one
 * the listing says has no settings ([hasSettings] false). A gateway that predates `hasSettings`
 * leaves it offered.
 */
internal fun sourceSettingsOffered(
    gatewayServesSettings: Boolean,
    isInternal: Boolean,
    archived: Boolean,
    hasSettings: Boolean?,
): Boolean = gatewayServesSettings && !isInternal && !archived && hasSettings != false
