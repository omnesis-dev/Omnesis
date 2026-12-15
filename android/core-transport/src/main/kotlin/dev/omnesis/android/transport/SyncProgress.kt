// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.Duration
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * Where a phone-hosted sync pass stands, as someone watching it reads it.
 *
 * [phase] is a stable key for the step (it travels to the gateway as
 * `progress.phase`) and [label] the same step in plain words, both written by
 * the source. [processed] counts every item the step has gone through —
 * checked and skipped as well as sent — against [total] when the step knows
 * how many there are, or as a running count when it does not. Both are null
 * until the pass names its first step.
 */
data class SyncPassProgress(
    val phase: String? = null,
    val label: String? = null,
    val processed: Int = 0,
    val total: Int? = null,
)

/**
 * Where a source reports the items one pass goes through. A source names each
 * step as it starts it and counts items as it finishes them; it never decides
 * when anything is sent, so it can count every row without flooding anyone.
 */
interface SyncProgressSink {
    /**
     * Starts a step: [key] is stable, [label] is plain words, [total] is null
     * when unknown. [done] is how many of [total] earlier passes already went
     * through, for a step that resumes where the last pass stopped.
     */
    fun phase(key: String, label: String, total: Int? = null, done: Int = 0)

    /** Counts [by] more items as gone through in the current step. */
    fun advance(by: Int = 1)

    companion object {
        /** For callers with nobody watching, such as tests of a source's output. */
        val None: SyncProgressSink = object : SyncProgressSink {
            override fun phase(key: String, label: String, total: Int?, done: Int) = Unit
            override fun advance(by: Int) = Unit
        }
    }
}

/**
 * One source's running pass on this phone, or null while none runs. It lives
 * as long as the source's integration, so a screen sees a pass whichever
 * session's coordinator — a background worker's or its own — is running it.
 */
class LiveSyncPass {
    private val state = MutableStateFlow<SyncPassProgress?>(null)
    val progress: StateFlow<SyncPassProgress?> = state.asStateFlow()

    // Foreground and background coordinators share this source's retry history.
    @Volatile
    internal var awaitingGateway = AtomicBoolean(false)
        private set

    fun resetRetryHistory() {
        // Old coordinators may still finish after forget. Give the next pairing its own flag.
        awaitingGateway = AtomicBoolean(false)
    }

    internal fun set(value: SyncPassProgress?) {
        state.value = value
    }
}

/**
 * Reports one source's sync passes: the `sync.status` events the gateway
 * shows every client, and the [LiveSyncPass] this phone's own screens watch.
 *
 * [begin] opens a pass as `syncing`. Steps reach the gateway at once, counts
 * at most once per [reportInterval] — a pass that walks a library of tens of
 * thousands of items sends a handful of events, not one per item — while the
 * live state follows every item. [completed] and [failed] end the pass with
 * its outcome; [end] closes whatever is still open, as `idle`, so a pass that
 * was cancelled, or that stopped because the gateway paused or removed the
 * source, never leaves `syncing` standing for a run that is over.
 */
class SyncPassReporter(
    private val sourceId: String,
    private val sendEvent: (String, JsonObject) -> Unit,
    private val live: LiveSyncPass = LiveSyncPass(),
    private val clock: () -> Instant = Instant::now,
    private val reportInterval: Duration = DEFAULT_REPORT_INTERVAL,
) : SyncProgressSink {
    companion object {
        val DEFAULT_REPORT_INTERVAL: Duration = Duration.ofSeconds(2)
    }

    private val awaitingGateway = live.awaitingGateway
    private val lock = Any()
    private var current: SyncPassProgress? = null
    private var startedAt: Long = 0
    private var lastSentAt: Instant = Instant.EPOCH

    /** Opens a pass: the gateway hears `syncing` and the live state starts with no step named. */
    fun begin() {
        synchronized(lock) {
            val now = clock()
            startedAt = now.toEpochMilli()
            current = SyncPassProgress()
            lastSentAt = now
            live.set(current)
            send {
                put("state", "syncing")
                put("startedAt", startedAt)
            }
        }
    }

    override fun phase(key: String, label: String, total: Int?, done: Int) {
        synchronized(lock) {
            if (current == null) return
            val processed = done.coerceAtLeast(0)
            current = SyncPassProgress(phase = key, label = label, processed = processed, total = total?.coerceAtLeast(processed))
            live.set(current)
            sendProgress(clock())
        }
    }

    override fun advance(by: Int) {
        if (by <= 0) return
        synchronized(lock) {
            val step = current ?: return
            val processed = step.processed + by
            // A total counted before the step began can fall behind the items
            // it then finds; the count is the truer of the two.
            current = step.copy(processed = processed, total = step.total?.coerceAtLeast(processed))
            live.set(current)
            val now = clock()
            if (Duration.between(lastSentAt, now) >= reportInterval) sendProgress(now)
        }
    }

    /** Ends the pass as `completed`; [processed] is what it delivered. */
    fun completed(processed: Int) {
        close {
            awaitingGateway.set(false)
            put("state", "completed")
            put("completedAt", clock().toEpochMilli())
            putJsonObject("progress") { put("processed", processed) }
        }
    }

    /** Only a lost gateway connection gets a quiet retry. Retryable HTTP and read errors still matter. */
    fun failed(cause: Throwable, fallback: String) {
        val network = cause.cause.takeIf { gatewayConnectionProblem(cause) == GatewayConnectionProblem.UNREACHABLE }
        when (network) {
            is SocketException, is SocketTimeoutException, is UnknownHostException -> close {
                if (!awaitingGateway.getAndSet(true)) {
                    put("state", "idle")
                } else {
                    put("state", "error")
                    put(
                        "errorMessage",
                        "This phone still can’t reach Omnesis. Check the gateway and network. Sync will retry automatically.",
                    )
                }
            }
            else -> failed(gatewayConnectionAdvice(cause) ?: gatewayRefusalMessage(cause) ?: fallback)
        }
    }

    /** Ends the pass as `error`, with [processed] when part of it was delivered. */
    fun failed(message: String, processed: Int? = null) {
        close {
            put("state", "error")
            put("errorMessage", message)
            if (processed != null) putJsonObject("progress") { put("processed", processed) }
        }
    }

    /**
     * Ends a pass that has not said how it ended, as `idle`. Call it from a
     * `finally` around the whole pass; after [completed] or [failed] it does
     * nothing.
     */
    fun end() {
        close { put("state", "idle") }
    }

    private fun close(build: JsonObjectBuilder.() -> Unit) {
        synchronized(lock) {
            if (current == null) return
            current = null
            live.set(null)
            send(build)
        }
    }

    private fun sendProgress(now: Instant) {
        val step = current ?: return
        lastSentAt = now
        send {
            put("state", "syncing")
            // The gateway keeps only what each event carries, so every
            // progress event repeats when the pass started.
            put("startedAt", startedAt)
            putJsonObject("progress") {
                step.phase?.let { put("phase", it) }
                step.label?.let { put("message", it) }
                put("processed", step.processed)
                step.total?.let { put("total", it) }
            }
        }
    }

    private fun send(build: JsonObjectBuilder.() -> Unit) {
        sendEvent(
            "sync.status",
            buildJsonObject {
                put("sourceId", sourceId)
                build()
            },
        )
    }
}
