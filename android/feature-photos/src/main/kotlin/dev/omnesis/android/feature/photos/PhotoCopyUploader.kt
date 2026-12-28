// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import android.util.Log
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.DocumentsClient
import dev.omnesis.android.transport.dto.DocumentPreviewUpload
import dev.omnesis.android.transport.dto.ImageSearchStatus
import java.time.Duration
import java.time.Instant
import java.util.Base64
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val TAG = "Omnesis:photos"

/** How far the document sync has got: which photos the gateway holds a document for, and in which stream. */
data class PhotosSynced(val cursor: PhotosCursor, val writeEpoch: Long?)

/**
 * Sends small copies of photos to the gateway, so they can be found by what
 * they show. Opt-in ([PhotosSettings.copiesEnabled]) and separate from the
 * document sync: it runs after a pass, reads only pixels (nothing is analysed
 * again), and whatever goes wrong here never reaches the pass's outcome.
 *
 * Each run walks the photos this phone may read, newest first, and sends those
 * [PhotoCopyLedger] does not have, up to [RUN_LIMIT] copies or [RUN_BUDGET];
 * the next run carries on. Only photos the document sync has covered are
 * tried, since a copy belongs to a document. Photos added since the setting
 * was turned on go over any network; older ones wait for an unmetered one.
 */
class PhotoCopyUploader(
    private val settings: PhotosSettings,
    private val ledger: PhotoCopyLedger,
    private val library: suspend () -> List<PhotoAssetRef>,
    private val encode: suspend (PhotoAssetRef) -> SmallCopy?,
    private val documents: DocumentsClient,
    /** Asks the gateway for its `imageSearch` status: null when it takes no copies, as while Image Understanding is off. */
    private val imageSearch: suspend () -> ImageSearchStatus?,
    /** Whether Image Understanding was on when the gateway was last asked, so a run ends once it is seen to go off. */
    private val imageUnderstanding: () -> Boolean,
    private val hasPermission: () -> Boolean,
    private val onUnmeteredNetwork: () -> Boolean,
    private val accessGeneration: () -> Long,
    private val deviceId: String?,
    /** Older photos are left over and need an unmetered network, so a run is wanted once there is one. */
    private val onWaitingForUnmetered: () -> Unit = {},
    private val clock: () -> Instant = Instant::now,
) {
    /** What one run did; [stopped] says why it ended early, for the log, and [wait] what the rest needs. */
    data class Outcome(val sent: Int, val stopped: String? = null, val wait: PhotoCopyWait? = null)

    private val running = Mutex()

    /**
     * One bounded run after the document sync reached [synced]. [backlog]
     * false sends only new photos, for a caller that must finish quickly.
     * Returns at once when another run is under way. Never throws, besides
     * cancellation.
     */
    suspend fun run(synced: PhotosSynced, backlog: Boolean = true): Outcome {
        if (!running.tryLock()) return Outcome(0, "already running")
        val outcome = try {
            withContext(Dispatchers.IO) { send(synced, backlog) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Outcome(0, e.message ?: e.javaClass.simpleName)
        } finally {
            running.unlock()
        }
        if (outcome.sent > 0) Log.i(TAG, "Sent ${outcome.sent} small copies" + (outcome.stopped?.let { ", then stopped: $it" } ?: ""))
        else outcome.stopped?.let { Log.d(TAG, "Sent no small copies: $it") }
        return outcome
    }

    /** Whether the gateway takes small copies now; false when it cannot be asked. */
    suspend fun offered(): Boolean = try {
        imageSearch() != null
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    /**
     * Delete the copies from the gateway if the user asked for that. Returns
     * false when it could not be done now: the request stays, to be tried again.
     */
    suspend fun deletePending(): Boolean = withContext(NonCancellable + Dispatchers.IO) {
        // A run in progress sees the setting and ends after the copy it is sending, which would otherwise land after the deletion.
        running.withLock {
            if (!settings.copiesDeletionPending) return@withLock true
            // First, so that a lost answer means copies are sent again rather than believed to be there.
            ledger.clear()
            try {
                documents.deletePreviews(PhotosSyncCoordinator.SOURCE_ID)
            } catch (_: GatewayException.NotFound) {
                // The gateway does not have the source, so it has none of its copies.
            } catch (e: Exception) {
                Log.w(TAG, "The small copies are not deleted yet: ${e.message}")
                return@withLock false
            }
            if (settings.copiesDeletionPending) settings.copiesDeleted()
            true
        }
    }

    /** The gateway started this source from nothing, so it has none of the copies sent before. */
    fun forgetSent() {
        ledger.clear()
        settings.copiesDeleted()
        settings.copiesSince = clock()
    }

    private val allowed: Boolean
        get() = settings.photosEnabled && settings.copiesEnabled && hasPermission()

    /** [allowed], and still offered as far as this run has seen. */
    private val goesOn: Boolean
        get() = allowed && imageUnderstanding()

    private suspend fun send(synced: PhotosSynced, backlog: Boolean): Outcome {
        if (!allowed) return Outcome(0, "small copies are off")
        val started = clock()
        settings.copiesHoldUntil?.let { if (started < it) return Outcome(0, "the gateway asked to wait until $it") }
        try {
            imageSearch() ?: return Outcome(0, "the gateway takes no small copies")
        } catch (e: GatewayException) {
            settings.copyProgress.value?.let { settings.reportCopyProgress(it.copy(wait = PhotoCopyWait.UNREACHABLE)) }
            return Outcome(0, e.message, PhotoCopyWait.UNREACHABLE)
        }

        val scope = "${deviceId.orEmpty()}|${synced.writeEpoch ?: 0}|${accessGeneration()}"
        // Copies sent under another scope are gone or belong elsewhere, and what they covered is backlog now.
        if (!ledger.open(scope)) settings.copiesSince = started

        val photos = library().filter(synced.cursor::covers)
        val standings = photos.groupingBy { ledger.standing(it, started.epochSecond) }.eachCount()
        fun count(standing: PhotoCopyLedger.Standing) = standings[standing] ?: 0
        val before = count(PhotoCopyLedger.Standing.SENT)
        val progress = PhotoCopyProgress(
            sent = before,
            total = before + count(PhotoCopyLedger.Standing.NEEDED) + count(PhotoCopyLedger.Standing.LATER),
        )
        settings.reportCopyProgress(progress, keep = false)
        val outcome = sendAll(photos, started, backlog)
        if (allowed) settings.reportCopyProgress((settings.copyProgress.value ?: progress).copy(wait = outcome.wait))
        if (outcome.wait == PhotoCopyWait.WIFI) onWaitingForUnmetered()
        return outcome
    }

    private suspend fun sendAll(photos: List<PhotoAssetRef>, started: Instant, backlog: Boolean): Outcome {
        val newSinceSec = settings.copiesSince?.epochSecond ?: Long.MAX_VALUE
        var sent = 0
        for (asset in photos) {
            if (!ledger.needsCopy(asset, clock().epochSecond)) continue
            if (asset.dateAddedSec < newSinceSec) {
                // Newest first, so everything after this one is backlog too.
                if (!onUnmeteredNetwork()) return Outcome(sent, "older photos wait for an unmetered network", PhotoCopyWait.WIFI)
                if (!backlog) return Outcome(sent, "older photos wait for the next full run")
            }
            if (sent >= RUN_LIMIT || Duration.between(started, clock()) >= RUN_BUDGET) return Outcome(sent, "the rest waits for the next run")
            // The switch, Android's grant and what the gateway offers can change while a run is under way.
            if (!goesOn) return Outcome(sent, "small copies are off")

            val copy = encode(asset)
            if (copy == null) {
                ledger.postpone(asset, clock().plus(UNREADABLE_RETRY).epochSecond)
                continue
            }
            when (val result = upload(asset, copy)) {
                Result.Kept -> {
                    ledger.settle(asset)
                    sent++
                    advance { it.copy(sent = it.sent + 1) }
                }
                Result.Refused -> {
                    ledger.refuse(asset)
                    advance { it.copy(total = it.total - 1) }
                }
                Result.Gone -> {
                    ledger.settleForGood(asset)
                    advance { it.copy(total = it.total - 1) }
                }
                Result.NoDocument -> ledger.postpone(asset, clock().plus(NO_DOCUMENT_RETRY).epochSecond)
                is Result.Stop -> return Outcome(sent, result.why, result.wait)
            }
        }
        return Outcome(sent)
    }

    private fun advance(change: (PhotoCopyProgress) -> PhotoCopyProgress) {
        settings.copyProgress.value?.let { settings.reportCopyProgress(change(it), keep = false) }
    }

    private sealed interface Result {
        data object Kept : Result

        /** The gateway will not take this picture, though it takes others. */
        data object Refused : Result

        /** The document was deleted for good. */
        data object Gone : Result

        /** The gateway holds no such document yet. */
        data object NoDocument : Result

        data class Stop(val why: String, val wait: PhotoCopyWait? = null) : Result
    }

    private suspend fun upload(asset: PhotoAssetRef, copy: SmallCopy): Result {
        val body = DocumentPreviewUpload(
            providerId = PhotosSource.PROVIDER_ID,
            sourceId = PhotosSyncCoordinator.SOURCE_ID,
            externalId = asset.id,
            contentType = SmallCopyEncoder.CONTENT_TYPE,
            width = copy.width,
            height = copy.height,
            // The modification time, so every edit of a photo gives its copy a new stamp.
            capturedAt = Instant.ofEpochSecond(asset.dateModifiedSec).toString(),
            image = Base64.getEncoder().encodeToString(copy.jpeg),
        )
        settings.copiesMayExist = true
        var waits = 0
        while (true) {
            try {
                documents.uploadPreview(body)
                return Result.Kept
            } catch (_: GatewayException.NotFound) {
                return Result.NoDocument
            } catch (e: GatewayException.ServerError) {
                when (e.status) {
                    410 -> return Result.Gone
                    409 -> return Result.Stop(e.code ?: "the gateway keeps no copies for Photos", PhotoCopyWait.NOT_KEPT)
                    429, 503, 507 -> {
                        val wait = e.retryAfterSeconds?.let(Duration::ofSeconds)
                        if (wait != null && wait <= SHORT_WAIT && waits < MAX_SHORT_WAITS) {
                            waits++
                            if (!waitWhileAllowed(wait)) return Result.Stop("small copies are off")
                            continue
                        }
                        settings.copiesHoldUntil = clock().plus(wait ?: DEFAULT_HOLD)
                        return Result.Stop(
                            "the gateway asked to wait (${e.status})",
                            if (e.status == 507) PhotoCopyWait.STORAGE else PhotoCopyWait.BUSY,
                        )
                    }
                    400, 413, 415, 422 -> return Result.Refused
                    else -> return Result.Stop("the gateway answered ${e.status}", PhotoCopyWait.BUSY)
                }
            } catch (e: GatewayException) {
                return Result.Stop(e.message ?: "the gateway could not be reached", PhotoCopyWait.UNREACHABLE)
            }
        }
    }

    /** Waits [duration] out, unless the setting goes off meanwhile. */
    private suspend fun waitWhileAllowed(duration: Duration): Boolean {
        var left = duration.toMillis()
        while (left > 0 && goesOn) {
            delay(minOf(left, 1_000))
            left -= 1_000
        }
        return goesOn
    }

    companion object {
        const val RUN_LIMIT = 500
        val RUN_BUDGET: Duration = Duration.ofMinutes(4)
        val NO_DOCUMENT_RETRY: Duration = Duration.ofHours(6)
        val UNREADABLE_RETRY: Duration = Duration.ofDays(1)
        private val DEFAULT_HOLD: Duration = Duration.ofMinutes(15)
        private val SHORT_WAIT: Duration = Duration.ofSeconds(60)
        private const val MAX_SHORT_WAITS = 3
    }
}
