// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.delivery.PushHealthCoordinator
import dev.omnesis.android.delivery.PushHealthUiState
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.sources.SourceChange
import dev.omnesis.android.sources.SourceChanges
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.IndexStats
import dev.omnesis.android.transport.dto.InternalSource
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PendingSourceRemoval
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.transport.ws.DeviceSocket.WsEvent
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.reloading
import dev.omnesis.android.ui.sources.add.SourceAttention
import dev.omnesis.android.ui.sources.add.listed
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import javax.inject.Inject

/**
 * Overview hero stats for the Sources screen. Ported from the iOS `OverviewCard`: the
 * indexing pill word/percent is derived from [enabled] + [totalIndexed] vs [totalDocs],
 * and the stat cells read [sourceCount]/[totalDocs]/[diskBytes].
 *
 * [indexLabel] and [diskSize] are retained pre-formatted strings for older call sites; the
 * screen prefers the structured fields when rendering the three-state pill / stat grid.
 */
data class SourcesOverview(
    val sourceCount: Int,
    val totalDocs: Int?,
    val diskSize: String?,
    val indexLabel: String,
    val enabled: Boolean = true,
    val totalIndexed: Int? = null,
    val totalIndexErrors: Int? = null,
    /** The gateway's whole on-disk footprint, or its main database from an older gateway. */
    val diskBytes: Long? = null,
    /** The work on pictures under way, or null while there is none. */
    val pictures: PictureWork? = null,
)

/** Reading the pictures for search, or describing them, and how far that is. */
data class PictureWork(val kind: Kind, val percent: Int) {
    enum class Kind { READING, DESCRIBING }

    companion object {
        /** Reading comes first: a picture is found by what it shows before anything is written about it. */
        fun of(status: StatusSnapshot?): PictureWork? {
            val search = status?.imageSearch
            val captions = status?.imageCaptions
            return when {
                search?.phase == ImageSearchStatus.Phase.INDEXING -> PictureWork(Kind.READING, search.percent)
                captions?.phase == ImageCaptionsStatus.Phase.DESCRIBING -> PictureWork(Kind.DESCRIBING, captions.percent)
                else -> null
            }
        }
    }
}

/** One rendered source row (all display fields resolved generically via SourceCatalog). */
data class SourceRowUi(
    val sourceId: String,
    val label: String,
    /** The account it reads, where naming it tells two sources apart. */
    val account: String?,
    val icon: SourceIconModel,
    val syncState: String,
    val paused: Boolean = false,
    val lastSyncAt: String? = null,
    val percentIndexed: Double? = null,
    val progressPercent: Double? = null,
    val progressMessage: String? = null,
    /** Items the running step has gone through, and how many it covers when known. */
    val progressDone: Int? = null,
    val progressTotal: Int? = null,
    /** The gateway's most serious notice about the source, on any of its devices. */
    val worstNotice: NoticeUi? = null,
    /** A device that reads it has to be paired again, which comes before anything else about it. */
    val needsReconnecting: Boolean = false,
)

/** A source whose data is still being deleted. */
data class SourceRemovalUi(val sourceId: String, val label: String, val icon: SourceIconModel)

data class SourcesContent(
    val overview: SourcesOverview,
    val sources: List<SourceRowUi>,
    /**
     * Set when cached rows are shown but the latest background refresh failed. Drives the
     * inline refresh banner between the overview and the list (iOS shows the same `Label`).
     */
    val refreshError: Throwable? = null,
    val removals: List<SourceRemovalUi> = emptyList(),
    /** Devices to pair again, sign-ins to renew and permissions to give, across every source. */
    val attention: SourceAttention = SourceAttention(),
    val deviceNames: Map<String, String> = emptyMap(),
)

@HiltViewModel
class SourcesViewModel @Inject constructor(
    private val session: SessionManager,
    private val catalog: SourceCatalog,
    private val changes: SourceChanges,
    private val pushHealthCoordinator: PushHealthCoordinator,
) : ViewModel() {

    /**
     * Delivery health for this phone's own sources, held app-wide rather than
     * here: the same banner renders on more than one screen, and a retry
     * started on either is one operation.
     */
    val pushHealth: StateFlow<PushHealthUiState> = pushHealthCoordinator.state

    fun retryDelivery() = pushHealthCoordinator.retry()

    fun discardUndelivered() = pushHealthCoordinator.discardUndelivered()

    /** Display name for a source id, resolved through the catalog — never spelled out here. */
    fun sourceLabel(sourceId: String): String = catalog.label(sourceId)

    /** "412 events" / "1 event", from the provider's own unit noun. */
    fun sourceUnitLabel(sourceId: String, count: Int): String = catalog.unitLabel(sourceId, count)

    /**
     * Raw building blocks of the last successful fetch. Live WS events mutate these maps in
     * place; [rebuild] re-derives the rendered [SourcesContent] from them so row construction
     * never has to be duplicated across the load path and the live-update path.
     */
    private data class Snapshot(
        val sources: List<SourceRecord>,
        /** Gateway-internal sources (a dataset the gateway hosts itself): read-only rows. */
        val inner: List<InternalSource> = emptyList(),
        val pendingRemovals: List<PendingSourceRemoval> = emptyList(),
        val syncById: Map<String, SourceSyncStatus>,
        val status: StatusSnapshot?,
        val index: IndexStats?,
        val devices: List<DeviceRecord>,
    )

    private val _state = MutableStateFlow<Loadable<SourcesContent>>(Loadable.Loading)
    val state = _state.asStateFlow()

    private var snapshot: Snapshot? = null

    /** Only the latest full load may answer, so a slow older one cannot bring back what a newer one dropped. */
    private var generation = 0

    private val refetcher = SyncStatusRefetcher(
        scope = viewModelScope,
        fetch = { id -> session.requireSession().admin.syncStatus(id) },
        apply = ::replaceSyncStatus,
    )

    init {
        load()
        observeSocket()
        observeChanges()
    }

    /** First load: shows a spinner, then content or a full-screen error. */
    fun load() {
        _state.value = Loadable.Loading
        fetch(firstLoad = true)
    }

    /**
     * Background refresh (pull-to-refresh / WS-triggered). Keeps any cached content on the
     * screen; a failure surfaces as the inline banner rather than blowing away the rows.
     */
    fun refresh() = fetch(firstLoad = false)

    private fun fetch(firstLoad: Boolean) {
        // A refresh keeps the rows on screen and says so on the content itself; only a first
        // load has nothing to preserve.
        if (!firstLoad) _state.value = _state.value.reloading()
        // Delivery evidence is local, so it is re-read on every pass rather
        // than only on a successful fetch — a gateway that cannot be reached is
        // exactly when the phone's own backlog matters most.
        pushHealthCoordinator.refresh()
        val ticket = refetcher.beginFullLoad()
        val request = ++generation
        viewModelScope.launch {
            runCatching {
                val s = session.requireSession()
                coroutineScope {
                    val catalogReady = async { catalog.load(s.admin) }
                    val sources = async { s.admin.sourceInventory() }
                    val sync = async { runCatching { s.admin.syncStatus() }.getOrDefault(emptyList()) }
                    val status = async { runCatching { s.gateway.status() }.getOrNull() }
                    val index = async { runCatching { s.gateway.indexStats() }.getOrNull() }
                    val devices = async { runCatching { s.admin.devices() }.getOrDefault(emptyList()) }
                    catalogReady.await()
                    val inventory = sources.await()
                    val registered = inventory.items
                    val inner = inventory.internalSources.filter { it.id.isNotBlank() }
                    Snapshot(
                        sources = registered,
                        pendingRemovals = inventory.pendingRemovals,
                        // A registered row of the same id always wins — an
                        // internal id must never shadow a real registration.
                        inner = inner.filterNot { i -> registered.any { it.id == i.id } },
                        syncById = sync.await().associateBy { it.sourceId },
                        status = status.await(),
                        index = index.await(),
                        devices = devices.await(),
                    )
                }
            }.fold(
                onSuccess = { loaded ->
                    if (request != generation) return@fold
                    // A re-fetch that started after this load read the gateway later.
                    val snap = loaded.copy(
                        syncById = refetcher.reconcileFullLoad(
                            ticket,
                            loaded.syncById,
                            snapshot?.syncById.orEmpty(),
                        ),
                    )
                    snapshot = snap
                    _state.value = Loadable.Content(build(snap))
                },
                onFailure = { err ->
                    if (request != generation) return@fold
                    val cached = (_state.value as? Loadable.Content)?.value
                    _state.value = if (!firstLoad && cached != null) {
                        Loadable.Content(cached.copy(refreshError = err))
                    } else {
                        Loadable.Error(err)
                    }
                },
            )
        }
    }

    /** Follow what other screens did, so the list is already right when the person comes back to it. */
    private fun observeChanges() {
        viewModelScope.launch {
            changes.events.collect { change ->
                if (change is SourceChange.Removed) moveToRemovals(change.sourceId)
                refresh()
            }
        }
    }

    private fun moveToRemovals(sourceId: String) {
        val snap = snapshot ?: return
        val (sources, removals) = withRemoved(sourceId, snap.sources, snap.pendingRemovals)
        val next = snap.copy(sources = sources, pendingRemovals = removals)
        snapshot = next
        _state.value = rebuiltContent(build(next), _state.value)
    }

    /**
     * Read the list again once the gateway has finished deleting a removed source, which it announces to nobody. The
     * screen calls this for as long as it shows a removal.
     */
    suspend fun followRemovals() {
        val shown = snapshot?.pendingRemovals?.map { it.id }?.toSet() ?: return
        val pending = runCatching { session.requireSession().admin.sourceInventory() }.getOrNull()?.pendingRemovals ?: return
        if (pending.map { it.id }.toSet() != shown) refresh()
    }

    // --- Live WS updates (mirror the iOS AdminCoordinator) ---

    /**
     * The gateway pushes `sync.status` (per-source lifecycle) and `source.*` (registry
     * deltas); merge each into the cached [Snapshot] and re-derive in place rather than
     * re-fetching. On a WS *re*connect, silently refresh so a missed gateway restart can't
     * leave the rows stale. Kept fully generic — no per-source branching.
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
        if (event.type == "source.removed") {
            refresh()
            return
        }
        val snap = snapshot ?: return
        // A finished sync moves the numbers the delivery banner reports, and
        // retires any retry report still sitting under them.
        if (event.type == "sync.status") pushHealthCoordinator.refresh()
        val next = when (event.type) {
            "sync.status" -> applySyncStatus(snap, event.payload)
            "source.added", "source.updated" -> applySourceUpsert(snap, event.payload)
            else -> null
        } ?: return
        snapshot = next
        _state.value = rebuiltContent(build(next), _state.value)
    }

    private fun applySyncStatus(snap: Snapshot, payload: JsonObject): Snapshot? {
        val broadcast = SyncStatusBroadcast.decode(payload) ?: return null
        val sourceId = broadcast.sourceId ?: return null
        val previous = snap.syncById[sourceId]
        val merged = mergeSyncStatus(previous, broadcast, sourceId)
        refetcher.onBroadcast(sourceId, previous, merged, broadcast)
        return snap.copy(syncById = snap.syncById + (sourceId to merged))
    }

    /** Swap in a freshly fetched status — the one place notices change between full loads. */
    private fun replaceSyncStatus(status: SourceSyncStatus) {
        val snap = snapshot ?: return
        val next = snap.copy(syncById = snap.syncById + (status.sourceId to status))
        snapshot = next
        if (_state.value is Loadable.Content) _state.value = rebuiltContent(build(next), _state.value)
    }

    private fun applySourceUpsert(snap: Snapshot, payload: JsonObject): Snapshot? {
        val record = decodeSource(payload) ?: return null
        val sources = snap.sources.filterNot { it.id == record.id } + record
        return snap.copy(sources = sources)
    }

    // Event payloads for source.added / source.updated look like { source: {...} }.
    private fun decodeSource(payload: JsonObject): SourceRecord? {
        val element = payload["source"]?.jsonObject ?: payload
        return runCatching { OmnesisJson.decodeFromJsonElement(SourceRecord.serializer(), element) }.getOrNull()
    }

    private fun build(snap: Snapshot): SourcesContent {
        val status = snap.status
        val index = snap.index

        // Gateway-internal sources join as view-layer records so the shared
        // row renders them without nullable surgery. The id doubles as type
        // and account: labels and icons resolve through the catalog, counts
        // through `/status`, and every other field is inert — internal rows
        // never reach a mutating action.
        val all = snap.sources +
            snap.inner.map { SourceRecord(id = it.id, type = it.id, accountId = it.id) }
        val attention = SourceAttention.of(snap.sources.listed(), snap.syncById, snap.devices)
        val disconnected = attention.reconnects.flatMapTo(HashSet()) { it.sourceIds }
        val internalIds = snap.inner.map { it.id }.toSet()
        val rows = all
            .map { record ->
                val st = snap.syncById[record.id]
                SourceRowUi(
                    sourceId = record.id,
                    label = catalog.label(record.id),
                    account = record.accountId.takeUnless { it == "local" || record.id in internalIds },
                    icon = catalog.iconModel(record.id),
                    syncState = if (record.archived) "historical" else st?.state ?: "idle",
                    paused = !record.enabled && !record.archived,
                    lastSyncAt = st?.lastSyncAt,
                    percentIndexed = index?.bySource?.get(record.id)?.percentIndexed,
                    progressPercent = st?.progress?.let { progressPercent(it) },
                    progressMessage = st?.progress?.message?.takeIf { it.isNotBlank() },
                    progressDone = st?.progress?.processed,
                    progressTotal = st?.progress?.total,
                    worstNotice = if (record.archived) null else worstNotice(st),
                    needsReconnecting = record.id in disconnected,
                )
            }
            .sortedWith(compareBy({ it.label.lowercase() }, { it.account.orEmpty().lowercase() }))

        val total = status?.documents?.total
        val indexed = index?.totalIndexed
        val enabled = index?.enabled ?: false
        val overview = SourcesOverview(
            sourceCount = snap.sources.size + snap.inner.size,
            totalDocs = total,
            diskSize = formatBytes(status?.onDiskBytes),
            indexLabel = when {
                index == null || !index.enabled -> "Indexer off"
                index.state == "running" -> "Indexing"
                else -> "Up to date"
            },
            enabled = enabled,
            totalIndexed = indexed,
            totalIndexErrors = index?.totalIndexErrors,
            diskBytes = status?.onDiskBytes,
            pictures = PictureWork.of(status),
        )
        return SourcesContent(
            overview,
            rows,
            removals = snap.pendingRemovals.map { SourceRemovalUi(it.id, catalog.label(it.id), catalog.iconModel(it.id)) },
            attention = attention,
            deviceNames = snap.devices.associate { it.id to it.name },
        )
    }
}

/** The list once [sourceId] is removed: its row gives way to one that says its data is being deleted. */
internal fun withRemoved(
    sourceId: String,
    sources: List<SourceRecord>,
    removals: List<PendingSourceRemoval>,
): Pair<List<SourceRecord>, List<PendingSourceRemoval>> {
    val record = sources.firstOrNull { it.id == sourceId } ?: return sources to removals
    val removal = PendingSourceRemoval(id = record.id, type = record.type, accountId = record.accountId)
    return sources - record to removals.filterNot { it.id == sourceId } + removal
}

/**
 * Content re-derived from a live update, keeping the refresh-failure banner of what is
 * shown: a live update proves nothing about the last full refresh.
 */
internal fun rebuiltContent(rebuilt: SourcesContent, shown: Loadable<SourcesContent>): Loadable<SourcesContent> =
    Loadable.Content(rebuilt.copy(refreshError = (shown as? Loadable.Content)?.value?.refreshError))

/**
 * How full the bar is: the server's percentage, or one derived from processed and total.
 * Null without either, so a step that has only a running count shows an indeterminate bar
 * beside it rather than an empty one.
 */
internal fun progressPercent(prog: SourceSyncStatus.Progress): Double? {
    prog.percentComplete?.let { return it.coerceIn(0.0, 100.0) }
    val total = prog.total
    val done = prog.processed
    if (total != null && total > 0 && done != null) {
        return (done.toDouble() / total * 100).coerceIn(0.0, 100.0)
    }
    return null
}

private fun formatBytes(bytes: Long?): String? {
    if (bytes == null) return null
    if (bytes < 1024) return "$bytes B"
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes.toDouble() / 1024
    var i = 0
    while (value >= 1024 && i < units.size - 1) {
        value /= 1024
        i++
    }
    return "%.1f %s".format(value, units[i])
}
