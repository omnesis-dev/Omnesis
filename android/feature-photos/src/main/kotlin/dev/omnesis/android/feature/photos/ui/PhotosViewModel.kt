// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.feature.photos.PhotoCopyProgress
import dev.omnesis.android.feature.photos.PhotosAccess
import dev.omnesis.android.feature.photos.PhotosIntegration
import dev.omnesis.android.feature.photos.PhotosSessionProvider
import dev.omnesis.android.feature.photos.PhotosSettings
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.transport.SyncPassProgress
import dev.omnesis.android.transport.PermissionHealthCoordinator
import dev.omnesis.android.transport.SourceMembership
import dev.omnesis.android.transport.SourceSyncStatusReader
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.SourceSyncStatus
import java.time.Instant
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Backs the Photos settings section: a snapshot of [PhotosSettings] plus the
 * current media-permission grant, manual sync runs through the live session's
 * [PhotosSyncCoordinator], and turning Photos off. Turning it on belongs to
 * its phone setup page, which the section opens.
 */
@HiltViewModel
class PhotosViewModel @Inject constructor(
    private val settings: PhotosSettings,
    private val integration: PhotosIntegration,
    private val sessions: PhotosSessionProvider,
    private val permissionHealth: PermissionHealthCoordinator,
    private val membership: SourceMembership,
    private val syncStatusReader: SourceSyncStatusReader,
) : ViewModel() {
    data class UiState(
        val enabled: Boolean = false,
        val access: PhotosAccess = PhotosAccess.DENIED,
        val hasPermission: Boolean = false,
        val permissionPermanentlyDenied: Boolean = false,
        val syncing: Boolean = false,
        /** This phone's running pass of the source, whoever started it; null while none runs. */
        val pass: SyncPassProgress? = null,
        /** Outcome of the most recent in-app sync; null until one ran this session. */
        val lastResult: PhotosSyncCoordinator.SyncResult? = null,
        /** Gateway-owned status, including background and remotely requested runs. */
        val authoritativeStatus: SourceSyncStatus? = null,
        /**
         * Why the gateway will not have this phone host the source. Set when a
         * membership resume is refused for good — the switch is put back off
         * at the same time, since the phone contributes nothing either way.
         */
        val membershipRefusal: String? = null,
        val membershipPending: String? = null,
        /** The gateway's Image Understanding is on; off, nothing below is shown whatever this phone has stored. */
        val imageUnderstanding: Boolean = false,
        /** Small copies of the photos are kept on the gateway, to find them by what they show. */
        val copiesEnabled: Boolean = false,
        /** The gateway's side of that; null when it takes no copies. */
        val imageSearch: ImageSearchStatus? = null,
        /** The gateway can write descriptions of pictures, which stay when the copies are deleted. */
        val describesImages: Boolean = false,
        /** How far this phone has got with sending them; null before the first run. */
        val copyProgress: PhotoCopyProgress? = null,
        /** The user asked for the copies to be deleted and the gateway has not confirmed it. */
        val copiesDeletionPending: Boolean = false,
        /** A deletion is being tried right now. */
        val deletingCopies: Boolean = false,
        /** Copies sent earlier may still be on the gateway. */
        val copiesMayExist: Boolean = false,
        /** Whether the gateway answered when last asked; null before the first answer. */
        val gatewayReachable: Boolean? = null,
        val onUnmeteredNetwork: Boolean = false,
    ) {
        /** The setting has something to say: the gateway takes small copies, or it is on already. */
        val copiesOffered: Boolean get() = imageUnderstanding && enabled && (imageSearch != null || copiesEnabled)

        /** Copies sent earlier can be deleted, or are about to be, with the setting off. */
        val copiesLeftBehind: Boolean get() = imageUnderstanding && !copiesEnabled && (copiesMayExist || copiesDeletionPending)
    }

    private val _state = MutableStateFlow(UiState(enabled = settings.photosEnabled).withCopies())
    val state: StateFlow<UiState> = _state.asStateFlow()

    init {
        // Ahead of refresh(): viewModelScope dispatches on Main.immediate and
        // a StateFlow hands a new collector its current value, so a refusal
        // that already stands is in state before refresh() reads it.
        observeMembershipRefusals()
        observeSyncPass()
        observeAuthoritativeStatus()
        observeImageSearch()
        refresh()
    }

    private fun observeImageSearch() {
        viewModelScope.launch {
            sessions.imageUnderstanding.collect { on -> _state.update { it.copy(imageUnderstanding = on) } }
        }
        viewModelScope.launch {
            sessions.imageSearch.collect { status -> _state.update { it.copy(imageSearch = status) } }
        }
        viewModelScope.launch {
            sessions.describesImages.collect { can -> _state.update { it.copy(describesImages = can) } }
        }
        viewModelScope.launch {
            settings.copyProgress.collect { progress -> _state.update { it.copy(copyProgress = progress).withCopies() } }
        }
    }

    private fun UiState.withCopies() = copy(
        copiesEnabled = settings.copiesEnabled,
        copiesDeletionPending = settings.copiesDeletionPending,
        copiesMayExist = settings.copiesMayExist,
        onUnmeteredNetwork = integration.onUnmeteredNetwork(),
    )

    /** Reads again how the small copies stand, here and on the gateway. */
    fun refreshCopies() {
        _state.update { it.withCopies() }
        viewModelScope.launch {
            val reachable = sessions.refreshImageSearch()
            _state.update { it.copy(gatewayReachable = reachable) }
        }
    }

    /** Opt in to small copies. The background run sends them, so it goes on after this screen closes. */
    fun turnOnCopies() {
        settings.turnOnCopies(Instant.now())
        _state.update { it.withCopies() }
        integration.sendCopiesSoon()
    }

    /** Opt out. The setting goes off at once; with [delete] the copies on the gateway follow as soon as it can be reached. */
    fun turnOffCopies(delete: Boolean) {
        settings.turnOffCopies(delete)
        _state.update { it.withCopies() }
        if (delete) deletePendingCopies()
    }

    private fun deletePendingCopies() {
        // Enqueued before trying here, so that leaving the screen or losing the network cannot drop the request.
        integration.deleteCopiesSoon()
        if (_state.value.deletingCopies) return
        _state.update { it.copy(deletingCopies = true) }
        viewModelScope.launch {
            try {
                if (sessions.coordinator()?.deletePendingCopies() == true) sessions.refreshImageSearch()
            } finally {
                _state.update { it.copy(deletingCopies = false).withCopies() }
            }
        }
    }

    private fun observeSyncPass() {
        viewModelScope.launch {
            integration.livePass.progress.collect { pass -> _state.update { it.copy(pass = pass) } }
        }
    }

    private fun observeAuthoritativeStatus() {
        viewModelScope.launch {
            try {
                syncStatusReader.observe(integration.sourceId).collect { status ->
                    _state.update {
                        it.copy(
                            authoritativeStatus = status,
                            lastResult = null,
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Keep the last useful status when the gateway is temporarily unreachable.
            }
        }
    }

    /**
     * The refusal notice this screen shows.
     *
     * Putting the switch back off and stopping the background work is not
     * this screen's job — MembershipRefusalCoordinator does that whether or
     * not a screen is open — so all that is left here is to say why. The
     * refusal stands until the user asks again, so a screen opened long
     * afterwards still explains the switch it finds off, and clearing the
     * refusal clears the notice with it.
     */
    private fun observeMembershipRefusals() {
        viewModelScope.launch {
            membership.pending.collect { pending ->
                val op = pending.firstOrNull { it.sourceId == integration.sourceId }
                _state.update { it.copy(membershipPending = op?.intent?.pendingMessage()) }
            }
        }
        viewModelScope.launch {
            membership.refusals.collect { bySource ->
                val refused = bySource[integration.sourceId]
                _state.update {
                    if (refused == null) {
                        it.copy(membershipRefusal = null)
                    } else {
                        it.copy(enabled = if (refused.code == "SOURCE_REMOVED") settings.photosEnabled else false, lastResult = null, membershipRefusal = refused.explain()).withCopies()
                    }
                }
            }
        }
    }

    /** Re-reads settings and the current permission grant. */
    fun refresh() {
        refreshAuthoritativeStatus()
        refreshCopies()
        if (settings.copiesDeletionPending) deletePendingCopies()
        _state.update {
            val access = integration.access()
            settings.observePermission(access != PhotosAccess.DENIED)
            it.copy(
                enabled = settings.photosEnabled,
                access = access,
                hasPermission = access != PhotosAccess.DENIED,
                permissionPermanentlyDenied = settings.permissionPermanentlyDenied,
            )
        }
        permissionHealth.refresh()
    }

    private fun refreshAuthoritativeStatus() {
        viewModelScope.launch {
            try {
                syncStatusReader.read(integration.sourceId)?.let { status ->
                    _state.update { it.copy(authoritativeStatus = status, lastResult = null) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Preserve the last useful status until a later resume or socket event.
            }
        }
    }

    /**
     * Opt out: flip the setting off, small copies with it, cancel both
     * background mechanisms, and take this device off the source's host list on
     * the gateway.
     */
    fun disable() {
        settings.photosEnabled = false
        integration.cancelBackgroundSync()
        membership.clearRefusal(integration.sourceId)
        membership.stopContributing(integration.sourceId)
        _state.update { it.copy(enabled = false, lastResult = null).withCopies() }
        viewModelScope.launch { permissionHealth.refreshSource(integration.sourceId) }
    }

    /**
     * One sync against the live session. No-op while unpaired or when a run
     * is already in flight (the coordinator coalesces anyway; the guard just
     * keeps the UI flag honest). Never registers a removed source or rejoins
     * a detached device: only the setup page's explicit enable does that.
     */
    fun syncNow() {
        val coordinator = sessions.coordinator() ?: return
        if (_state.value.syncing) return
        _state.update { it.copy(syncing = true) }
        viewModelScope.launch {
            val result = try {
                coordinator.syncNow()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                PhotosSyncCoordinator.SyncResult.Failed(e.message ?: "sync failed", retryable = true)
            }
            _state.update { it.copy(syncing = false, lastResult = result) }
            if (result is PhotosSyncCoordinator.SyncResult.SourceRemoved) {
                integration.cancelBackgroundSync()
                _state.update { it.copy(enabled = false).withCopies() }
            }
            if (result is PhotosSyncCoordinator.SyncResult.Success) coordinator.sendCopies()
        }
    }
}
