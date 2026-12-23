// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * The watch runtime's own surface, as the phone reads it.
 *
 * Distinct from the subscription DTOs next door, which describe the *record* —
 * who asked for a watch, what they were told it would do, and what they may be
 * sent when it comes true. These describe the watch itself: the definition the
 * runtime evaluates, and what it has said.
 *
 * Every field the gateway may omit is optional with a default, because this
 * app ships ahead of and behind the gateway it pairs with: a phone in a pocket
 * is a client version the operator cannot upgrade in step. A missing field has
 * to read as "this gateway does not say" rather than as a decode failure that
 * empties the screen.
 */
@Serializable
data class WatchRecordDto(
    val id: String,
    val name: String,
    /** `active`, `paused` or `retired`. Rendered through the app's own vocabulary. */
    val status: String,
    /** Why it is not running, when the runtime could say. */
    val note: String? = null,
    val addedAt: String? = null,
    /** How many times it has said something, without reading any of them. */
    val firings: Int = 0,
    /** The journal sequence it started watching from. */
    val fromSeq: Int? = null,
    /** What it is watching for, in the operator's own words. */
    val request: String? = null,
    /** `omnesis-notify`, `agent-wake`, or absent for a watch that delivers nowhere. */
    val delivery: String? = null,
    /**
     * The record of what this watch may tell an integration. Absent when the operator asked
     * for the watch themselves and nothing outside Omnesis hears about it.
     */
    val disclosure: WatchDisclosureDto? = null,
    /** The runtime's own reading of whether the watch is any good. */
    val verdict: WatchVerdictDto? = null,
    /**
     * A change to the watch's instructions its agent asked for, waiting for the owner. Absent
     * when none waits, and on a gateway that predates it.
     */
    @Serializable(with = WatchInstructionsChangeRefSerializer::class)
    val instructionsChange: WatchInstructionsChangeRef? = null,
    val awaitingTaskConfirmation: Boolean = false,
    /** A short human name for the watch. Absent on a gateway that predates it. */
    val label: String? = null,
    /**
     * Why Omnesis itself stopped it, when it did: `drifted` when what it reads changed. Absent
     * otherwise, and on a gateway that predates the field.
     */
    val stoppedCause: String? = null,
)

/**
 * What a watch may disclose, and to whom.
 *
 * The listing carries only the first four fields; reading one watch carries the rest. Both
 * decode into this one shape so a caller need not know which read produced it.
 */
@Serializable
data class WatchDisclosureDto(
    /** `integration` when something outside Omnesis asked for this watch, else `operator`. */
    val authoredBy: String = "",
    /** The privacy subscription this watch's disclosures are recorded against. */
    val subscriptionId: String = "",
    val status: String = "",
    val integrationName: String? = null,
    val revision: Int? = null,
    val interpretation: String? = null,
    val condition: String? = null,
    /** What the integration is woken with when the watch fires. */
    val instruction: String? = null,
    val evidence: String? = null,
    val expiresAt: Long? = null,
    val revokedAt: Long? = null,
    val firingCount: Int? = null,
    val lastFiredAt: Long? = null,
)

/**
 * Whether a watch is earning its keep.
 *
 * [actionable] is the runtime saying the operator should do something about it; a verdict that
 * is not actionable is the ordinary "working" case and is not worth marking on screen.
 */
@Serializable
data class WatchVerdictDto(
    val name: String = "",
    /** The evidence behind the verdict, e.g. how many events it looked at and admitted. */
    val because: String = "",
    val label: String? = null,
    val actionable: Boolean = false,
)

@Serializable
data class WatchListDto(val watches: List<WatchRecordDto> = emptyList())

/**
 * What delivering one firing did.
 *
 * The failing case is the one worth carrying: a notification that never
 * arrived looks exactly like a watch that never fired, and this is the only
 * place that difference is written down.
 */
@Serializable
data class WatchFiringDeliveryDto(
    /** `omnesis-notify` or `agent-wake` — a free string, so an unknown kind
     *  from a newer gateway renders rather than failing to decode. */
    val kind: String,
    /** How many destinations accepted it. Zero is an ordinary answer. */
    val delivered: Int,
    val attempted: Int? = null,
    /** Why nothing arrived, when the channel could say. */
    val error: String? = null,
    /** What the connected app it was sent to did with it, when the gateway says. */
    @Serializable(with = WatchLedgerReceiptSerializer::class)
    val received: WatchDeliveryReceipt? = null,
)

/** A document the runtime read to decide a firing, named by the gateway. */
@Serializable
data class WatchFiringDocumentDto(
    val id: String,
    val title: String = "",
    /** The account-qualified source, e.g. `gmail:someone@example.com`. */
    val sourceId: String = "",
)

@Serializable
data class WatchFiringDto(
    /** The journal sequence — what makes a firing unique within a watch. */
    val seq: Int,
    /** When the thing it is about happened. */
    val firedAt: String,
    /** When the runtime recorded it. Absent on a firing older than the column. */
    val noticedAt: String? = null,
    /**
     * Absent for a watch that delivers nowhere, which is most of them: a
     * firing with no delivery block was never sent, and an outcome there would
     * read as a failure rather than as the watch doing exactly what was asked.
     */
    val delivery: WatchFiringDeliveryDto? = null,
    /**
     * What it read to decide. Empty for a firing reached through nothing — a
     * clock, a row, a deadline — and for one recorded before these were kept.
     */
    val documents: List<WatchFiringDocumentDto> = emptyList(),
    /** The items it was about, for a watch on items. Empty for every other firing. */
    @Serializable(with = WatchFiringItemsSerializer::class)
    val items: List<WatchFiringItem> = emptyList(),
    /** Whether it was fired by hand, as a test. */
    val forced: Boolean = false,
)

@Serializable
data class WatchFiringsDto(
    @SerialName("watch") val watchName: String = "",
    val firings: List<WatchFiringDto> = emptyList(),
)

/**
 * A connected app's watch request that is not a watch yet: still compiling, or ended without one
 * (`GET /admin/watch/agents/requests`). Everything after that is a watch request waiting for the
 * owner or a watch, on their own lists.
 */
@Serializable
data class WatchAgentRequestDto(
    /** The compile run's id, or the client's request id while still compiling. */
    val id: String,
    /** While compiling: the id the watch will keep, whose compile can be followed live. */
    val watchId: String? = null,
    /** `compiling`, `refused` or `failed`; a free string so a newer state still decodes. */
    val status: String = "compiling",
    /** The request as the agent asked it. */
    val condition: String = "",
    val label: String? = null,
    val externalAgent: PrivacyExternalAgentIdentity = PrivacyExternalAgentIdentity(),
    /** Epoch milliseconds the compile started. */
    val startedAt: Long? = null,
    val finishedAt: Long? = null,
    val compileRunId: String? = null,
    /** Why the compiler produced no watch, in its own words. Absent on a gateway that predates it. */
    val reasons: List<String> = emptyList(),
    /** Fixed sentences for a compile that ended without a watch and gave no reasons. */
    val refusals: List<WatchRequestRefusalDto> = emptyList(),
    /**
     * While the request waits for a free compile slot: how many others wait ahead of it (0 means
     * it is next). Absent once its compile runs, and on a gateway that queues nothing.
     */
    val queuedAhead: Int? = null,
) {
    val compiling: Boolean get() = status == "compiling"

    /** It ended without a watch: refused or failed. */
    val notCompiled: Boolean get() = status == "refused" || status == "failed"

    /** What the request is called: its label, else the request as asked. */
    val title: String get() = label?.takeIf { it.isNotBlank() } ?: condition

    /** Why no watch came of it, or null when the gateway said nothing. */
    val whyNotCompiled: String?
        get() = (reasons.filter { it.isNotBlank() }.ifEmpty { refusals.map { it.sentence }.filter { it.isNotBlank() } })
            .takeIf { it.isNotEmpty() }
            ?.joinToString(" ")
}

@Serializable
data class WatchRequestRefusalDto(val code: String = "", val sentence: String = "")

@Serializable
data class WatchAgentRequestsDto(val requests: List<WatchAgentRequestDto> = emptyList())

/**
 * One step of a compile's transcript. A growing reply is re-sent under the same [seq] with longer
 * text, so an entry replaces the one with its sequence rather than being appended twice.
 */
@Serializable
data class WatchCompileEntryDto(
    val seq: Int,
    /** Epoch milliseconds. */
    val at: Long? = null,
    val type: String = "",
    /** `request`, `feedback`, `reply`, `thinking`, `tool_call`, `tool_result` or `error`. */
    val kind: String = "",
    val text: String = "",
)

/** How a compile ended (`event: done`, and a finished document's own fields). */
@Serializable
data class WatchCompileDoneDto(
    /** `compiled`, `refused`, `failed`, `timed_out`, `withdrawn` or `error`. */
    val outcome: String? = null,
    /** The watch's status once settled, e.g. `pending_approval` or `active`. */
    val watchStatus: String? = null,
)

/** A compile feed's `queue` event. */
@Serializable
data class WatchCompileQueueDto(val queuedAhead: Int? = null)

/** `GET /admin/watch/watches/:id/compile` — the compile's transcript so far. */
@Serializable
data class WatchCompileDocumentDto(
    val watchId: String = "",
    val runId: String? = null,
    /** `compiling` or `done`. */
    val state: String = "compiling",
    val outcome: String? = null,
    val watchStatus: String? = null,
    val startedAt: Long? = null,
    val finishedAt: Long? = null,
    /** The gateway kept the first entry and the newest ones; those between are not shown. */
    val truncated: Boolean = false,
    val entries: List<WatchCompileEntryDto> = emptyList(),
    /** While the compile waits for a free slot: how many wait ahead of it. Absent once it runs. */
    val queuedAhead: Int? = null,
    /** The `backend/model` running the compile; absent until it starts or when unknown. */
    val model: String? = null,
) {
    val done: WatchCompileDoneDto?
        get() = if (state == "done") WatchCompileDoneDto(outcome, watchStatus) else null
}
