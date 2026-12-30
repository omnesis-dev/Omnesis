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
import dev.omnesis.android.transport.client.deletePictureCopies
import dev.omnesis.android.transport.client.imageCaptions
import dev.omnesis.android.transport.client.imageSearch
import dev.omnesis.android.transport.client.readPicturesAgain
import dev.omnesis.android.transport.client.redescribeImages
import dev.omnesis.android.transport.client.resyncSourceContent
import dev.omnesis.android.transport.client.retryFailedDescriptions
import dev.omnesis.android.transport.client.setDescribeExisting
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchAdmin
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.PictureCopies
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.ui.common.gatewayActionError
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What the pages of the two picture models show beside the model itself. */
data class PictureModelsUi(
    /** How far the descriptions have come; null on a gateway that writes none. */
    val captions: ImageCaptionsStatus? = null,
    /** The sources whose older pictures can be fetched; null on a gateway that cannot. */
    val older: List<OlderPictures>? = null,
    /** The source an answer is awaited for, whose button is held. */
    val asking: String? = null,
    /** A change to what is described is awaiting its answer. */
    val changingCaptions: Boolean = false,
    /** Why the last thing asked about the descriptions did not happen. */
    val captionsError: String? = null,
    /** Why the last thing asked of a source did not happen. */
    val olderError: OlderError? = null,
    /** The small copies kept, by source; null on a gateway that does not say. */
    val copies: List<PictureCopies>? = null,
    /** The gateway can delete them when asked from here. */
    val deletesCopies: Boolean = false,
    /** Sources a phone or browser sends, which decides there whether new copies are made. */
    val sentByDevice: Set<String> = emptySet(),
    /** A change to the small copies is awaiting its answer. */
    val changingCopies: Boolean = false,
    /** What came of the last thing asked about the small copies. */
    val copiesOutcome: CopiesOutcome? = null,
) {
    sealed interface CopiesOutcome {
        /** The model is reading every copy again. */
        data object ReadingAgain : CopiesOutcome
        data class Deleted(val count: Int) : CopiesOutcome

        /** Why they were not deleted ([deleting]), or not read again. */
        data class Failed(val text: String, val deleting: Boolean) : CopiesOutcome
    }

    data class OlderError(val sourceId: String, val text: String)

    /** A model is chosen for the descriptions, whether or not it can be reached. */
    val describes: Boolean
        get() = captions != null && captions.phase != ImageCaptionsStatus.Phase.OFF

    /** Something here changes by itself, soon. */
    val underWay: Boolean
        get() = older.orEmpty().any { it.passState?.underWay == true } || captions?.phase == ImageCaptionsStatus.Phase.DESCRIBING ||
            copiesOutcome == CopiesOutcome.ReadingAgain
}

/** Follows the descriptions, the small copies and the fetching of older pictures, while a page showing them is open. */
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

    /**
     * Reads until cancelled: often while something is under way, and now and then otherwise. Work
     * that starts during the long wait ends it.
     */
    suspend fun follow() {
        gateway()?.let { catalog.ensureLoaded(it) }
        while (true) {
            read()
            val moved = _state.value.underWay || withTimeoutOrNull(IDLE_POLL_MS) { _state.first { it.underWay } } != null
            if (moved) delay(BUSY_POLL_MS)
        }
    }

    /** What cannot be read keeps what was last known; a gateway without the route has nothing to show. */
    private suspend fun read() {
        val admin = gateway() ?: return
        val captions = readOr(_state.value.captions, null) { admin.imageCaptions() }
        val known = _state.value
        val search = readOr(known.copies?.let { ImageSearchAdmin(sources = it, olderPictures = known.older, deletesCopies = known.deletesCopies) }, null) {
            admin.imageSearch()
        }
        // Said of the sources only where there are copies to delete.
        val sent = if (search?.deletesCopies != true || search.sources.isEmpty()) emptySet() else {
            readOr(known.sentByDevice, emptySet()) { admin.sources().filter { it.pushBased }.mapTo(mutableSetOf()) { it.id } }
        }
        if (gateway() === admin) {
            _state.update {
                it.copy(captions = captions, older = search?.olderPictures, copies = search?.sources, deletesCopies = search?.deletesCopies == true, sentByDevice = sent)
                    .let { now -> if (search?.state in SETTLED) now.withoutReadingAgain() else now }
            }
        }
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
        _state.update { it.copy(asking = sourceId, olderError = null) }
        change(request, { state, text -> state.copy(olderError = PictureModelsUi.OlderError(sourceId, text)) }) { it.copy(asking = null) }
    }

    /** Has the image search model read every small copy again. */
    fun readAgain() = changeCopies(deleting = false) {
        it.readPicturesAgain()
        PictureModelsUi.CopiesOutcome.ReadingAgain
    }

    fun deleteCopies(sourceId: String) = changeCopies(deleting = true) { PictureModelsUi.CopiesOutcome.Deleted(it.deletePictureCopies(sourceId)) }

    private fun changeCopies(deleting: Boolean, request: suspend (AdminClient) -> PictureModelsUi.CopiesOutcome) {
        if (_state.value.changingCopies) return
        _state.update { it.copy(changingCopies = true, copiesOutcome = null) }
        change(
            { admin -> request(admin).let { outcome -> _state.update { it.copy(copiesOutcome = outcome) } } },
            { state, text -> state.copy(copiesOutcome = PictureModelsUi.CopiesOutcome.Failed(text, deleting)) },
        ) { it.copy(changingCopies = false) }
    }

    private fun PictureModelsUi.withoutReadingAgain() =
        if (copiesOutcome == PictureModelsUi.CopiesOutcome.ReadingAgain) copy(copiesOutcome = null) else this

    fun redescribeAll() = changeCaptions { it.redescribeImages() }

    fun retryFailed() = changeCaptions { it.retryFailedDescriptions() }

    fun describeExisting() = changeCaptions { it.setDescribeExisting(true) }

    private fun changeCaptions(request: suspend (AdminClient) -> Unit) {
        if (_state.value.changingCaptions) return
        _state.update { it.copy(changingCaptions = true, captionsError = null) }
        change(request, { state, text -> state.copy(captionsError = text) }) { it.copy(changingCaptions = false) }
    }

    private fun change(
        request: suspend (AdminClient) -> Unit,
        failed: (PictureModelsUi, text: String) -> PictureModelsUi,
        settled: (PictureModelsUi) -> PictureModelsUi,
    ) {
        viewModelScope.launch {
            try {
                request(gateway() ?: return@launch)
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                val text = gatewayActionError(e)
                _state.update { failed(it, text) }
            } finally {
                _state.update(settled)
            }
        }
    }

    private companion object {
        /** The states of image search in which nothing is being read. */
        val SETTLED = setOf("ready", "off", "unavailable")
        const val BUSY_POLL_MS = 3_000L
        const val IDLE_POLL_MS = 15_000L
    }
}
