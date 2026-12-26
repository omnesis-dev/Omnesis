// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.cancelContentPass
import dev.omnesis.android.transport.client.imageCaptions
import dev.omnesis.android.transport.client.olderPictures
import dev.omnesis.android.transport.client.redescribeImages
import dev.omnesis.android.transport.client.resyncSourceContent
import dev.omnesis.android.transport.client.setDescribeExisting
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.ui.common.gatewayActionError
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the pages of the two picture models show beside the model itself. */
data class PictureModelsUi(
    /** How far the descriptions have come; null on a gateway that writes none. */
    val captions: ImageCaptionsStatus? = null,
    /** The sources whose older pictures can be fetched; empty on a gateway that cannot. */
    val older: List<OlderPictures> = emptyList(),
    /** The source an answer is awaited for, whose button is held. */
    val asking: String? = null,
    /** A change to what is described is awaiting its answer. */
    val changingCaptions: Boolean = false,
    /** Why the last thing asked for did not happen. */
    val error: String? = null,
) {
    /** Something here changes by itself, soon. */
    val underWay: Boolean
        get() = older.any { it.passState?.underWay == true } || captions?.phase == ImageCaptionsStatus.Phase.DESCRIBING
}

/** Follows the descriptions and the fetching of older pictures, while a page showing them is open. */
@HiltViewModel
class PictureModelsViewModel internal constructor(
    /** The paired gateway, or null while there is none. */
    private val gateway: () -> AdminClient?,
    val catalog: SourceCatalog,
    known: ImageCaptionsStatus? = null,
) : ViewModel() {

    @Inject constructor(session: SessionManager, catalog: SourceCatalog) :
        this({ session.session?.admin }, catalog, session.imageCaptions.value)

    private val _state = MutableStateFlow(PictureModelsUi(captions = known))
    val state = _state.asStateFlow()

    /** Reads until cancelled: often while something is under way, and now and then otherwise. */
    suspend fun follow() {
        gateway()?.let { catalog.ensureLoaded(it) }
        while (true) {
            read()
            delay(if (_state.value.underWay) BUSY_POLL_MS else IDLE_POLL_MS)
        }
    }

    /** What cannot be read keeps what was last known; a gateway without the route has nothing to show. */
    private suspend fun read() {
        val admin = gateway() ?: return
        val captions = readOr(_state.value.captions, null) { admin.imageCaptions() }
        val older = readOr(_state.value.older, emptyList()) { admin.olderPictures() }
        if (gateway() === admin) _state.update { it.copy(captions = captions, older = older) }
    }

    private suspend fun <T> readOr(last: T, unsupported: T, fetch: suspend () -> T): T = try {
        fetch()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: GatewayException.NotFound) {
        unsupported
    } catch (_: Exception) {
        last
    }

    fun includeOlder(sourceId: String) = ask(sourceId) { it.resyncSourceContent(sourceId, ResyncContent.PICTURES) }

    fun stopOlder(sourceId: String) = ask(sourceId) { it.cancelContentPass(sourceId, ResyncContent.PICTURES) }

    private fun ask(sourceId: String, request: suspend (AdminClient) -> Unit) {
        if (_state.value.asking != null) return
        _state.update { it.copy(asking = sourceId, error = null) }
        change(request) { it.copy(asking = null) }
    }

    fun redescribeAll() = changeCaptions { it.redescribeImages() }

    fun describeExisting() = changeCaptions { it.setDescribeExisting(true) }

    private fun changeCaptions(request: suspend (AdminClient) -> Unit) {
        if (_state.value.changingCaptions) return
        _state.update { it.copy(changingCaptions = true, error = null) }
        change(request) { it.copy(changingCaptions = false) }
    }

    private fun change(request: suspend (AdminClient) -> Unit, settled: (PictureModelsUi) -> PictureModelsUi) {
        viewModelScope.launch {
            try {
                request(gateway() ?: return@launch)
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                _state.update { it.copy(error = gatewayActionError(e)) }
            } finally {
                _state.update(settled)
            }
        }
    }

    private companion object {
        const val BUSY_POLL_MS = 3_000L
        const val IDLE_POLL_MS = 15_000L
    }
}
