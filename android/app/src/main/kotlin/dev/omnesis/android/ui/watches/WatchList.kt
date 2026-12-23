// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchRecordDto

/**
 * The Watches list as the owner reads it: what waits for them first, then what is still being
 * compiled, then the watches themselves, then recent requests that ended without a watch, then the
 * watches that are over.
 *
 * Three reads feed it — the watches, the watch requests waiting for the owner, and the requests
 * still compiling — and none of them alone says whether a watch needs the owner: a watch whose
 * request waits is listed by the runtime as if it ran. The portal joins them the same way.
 */
internal data class WatchListSections(
    val needsApproval: List<WatchListEntry> = emptyList(),
    val compiling: List<WatchAgentRequestDto> = emptyList(),
    val watches: List<WatchRecordDto> = emptyList(),
    /** Recent requests the compiler refused or failed; the gateway keeps only the last few. */
    val notCompiled: List<WatchAgentRequestDto> = emptyList(),
    /** Watches that finished, or whose access to an agent ended. */
    val past: List<WatchRecordDto> = emptyList(),
) {
    val isEmpty: Boolean
        get() = needsApproval.isEmpty() && compiling.isEmpty() && watches.isEmpty() && notCompiled.isEmpty() && past.isEmpty()

    /** How many watches Omnesis stopped because what they read changed. */
    val driftedCount: Int
        get() = (watches + needsApproval.filterIsInstance<WatchListEntry.Watch>().map { it.watch })
            .count { watchDrifted(it.status, it.stoppedCause, it.note) }
}

/** Whether the watch is over: finished, or refused, revoked or expired. */
internal fun isPastWatch(watch: WatchRecordDto): Boolean =
    watch.status == "retired" || watch.disclosure?.status in setOf("denied", "revoked", "expired")

/** One row of the "Needs approval" group. */
internal sealed interface WatchListEntry {
    val key: String

    /** A watch request waiting for the owner; tapping opens the approval. */
    data class Request(val approval: PrivacySubscriptionApprovalSummary) : WatchListEntry {
        override val key: String get() = "approval:${approval.id}"
    }

    /**
     * A watch that waits for the owner without a request row to stand for it: its instructions
     * change waits, or its request could not be read. Tapping opens the watch, whose page leads
     * to the decision.
     */
    data class Watch(val watch: WatchRecordDto, val waiting: WatchWaiting) : WatchListEntry {
        override val key: String get() = "watch:${watch.id}"
    }
}

/** What a listed watch waits on the owner for. */
internal enum class WatchWaiting { REQUEST, INSTRUCTIONS_CHANGE, TASK_CONFIRMATION }

/** A watch's disclosure status while its request waits for the owner. */
internal const val WATCH_PENDING_APPROVAL = "pending_approval"

/**
 * Whether the owner has a change to this watch's instructions to decide. A retired watch's waiting
 * change decides nothing, so it is not offered.
 */
internal fun watchNeedsDecision(watch: WatchRecordDto): Boolean =
    watch.awaitingTaskConfirmation || watchHasInstructionChange(watch)

internal fun watchHasInstructionChange(watch: WatchRecordDto): Boolean =
    watch.instructionsChange != null && watch.status != "retired"

/** Whether the runtime's record says this watch's request still waits for the owner. */
internal fun watchAwaitsApproval(watch: WatchRecordDto): Boolean =
    watch.disclosure?.status == WATCH_PENDING_APPROVAL

/**
 * Join the three reads.
 *
 * A watch whose subscription has a pending request is represented by that request, as on the
 * portal, so it is listed once. A compiling request whose watch already exists has settled and is
 * listed as the watch. [dismissed] are the ended requests the owner put away on this phone.
 */
internal fun watchListSections(
    watches: List<WatchRecordDto>,
    pendingApprovals: List<PrivacySubscriptionApprovalSummary>,
    requests: List<WatchAgentRequestDto>,
    dismissed: Set<String> = emptySet(),
): WatchListSections {
    val pending = pendingApprovals.filter { it.status == "pending" }
    val pendingSubscriptions = pending.map { it.subscriptionId }.filter { it.isNotBlank() }.toSet()
    val listed = watches.filterNot { it.disclosure?.subscriptionId in pendingSubscriptions }
    val waiting = listed.mapNotNull { watch ->
        when {
            watchAwaitsApproval(watch) -> WatchListEntry.Watch(watch, WatchWaiting.REQUEST)
            watch.awaitingTaskConfirmation -> WatchListEntry.Watch(watch, WatchWaiting.TASK_CONFIRMATION)
            watchHasInstructionChange(watch) -> WatchListEntry.Watch(watch, WatchWaiting.INSTRUCTIONS_CHANGE)
            else -> null
        }
    }
    val waitingIds = waiting.map { it.watch.id }.toSet()
    val watchIds = watches.map { it.id }.toSet()
    val (past, current) = orderedWatches(listed.filterNot { it.id in waitingIds }).partition(::isPastWatch)
    return WatchListSections(
        needsApproval = pending.map(WatchListEntry::Request) + waiting,
        compiling = requests.filter { it.compiling && it.watchId !in watchIds },
        watches = current,
        notCompiled = requests.filter { it.notCompiled && it.id !in dismissed },
        past = past,
    )
}

/** The pending request for a watch, when one waits: the listing's id, else the joined request. */
internal fun pendingApprovalIdFor(
    watch: WatchRecordDto,
    pendingApprovals: List<PrivacySubscriptionApprovalSummary>,
): String? {
    val subscriptionId = watch.disclosure?.subscriptionId?.takeIf { it.isNotBlank() } ?: return null
    return pendingApprovals.firstOrNull { it.status == "pending" && it.subscriptionId == subscriptionId }?.id
}

/**
 * What a watch is called on screen: its short human name when the gateway gives one, else the
 * request in the owner's words, else its name. The name is a compiler-chosen slug, which says
 * little to the person who asked, so it is shown only as a technical detail beside the title.
 */
internal fun watchTitle(watch: WatchRecordDto): String =
    watch.label?.trim()?.takeIf { it.isNotEmpty() }
        ?: watch.request?.trim()?.takeIf { it.isNotEmpty() }
        ?: watch.name

/**
 * How often the list is read again while a request compiles. A gateway may not signal when a
 * compile starts or ends, so the list cannot rely on the signal alone to move a compiling row.
 */
internal const val COMPILING_POLL_MS = 5_000L

/** A line built from a string resource and its numeric arguments. */
internal data class CompilingElapsed(@StringRes val text: Int, val args: List<Int>)

/**
 * What a compiling row says under its title: its place in the queue while it waits for a compile
 * slot, else how long it has been compiling; null when neither is known.
 */
internal fun compilingDetail(request: WatchAgentRequestDto, now: Long): CompilingElapsed? =
    request.queuedAhead?.let { queuedLine(it, R.string.watch_compiling_queued_next, R.string.watch_compiling_queued_ahead) }
        ?: compilingElapsed(request.startedAt, now)

/** A queue position as a line: [next] when nothing waits ahead, else [ahead] with the count. */
internal fun queuedLine(queuedAhead: Int, @StringRes next: Int, @StringRes ahead: Int): CompilingElapsed =
    if (queuedAhead <= 0) CompilingElapsed(next, emptyList()) else CompilingElapsed(ahead, listOf(queuedAhead))

internal fun compilingElapsed(startedAt: Long?, now: Long): CompilingElapsed? {
    if (startedAt == null || startedAt <= 0) return null
    val seconds = ((now - startedAt) / 1000).coerceAtLeast(0).toInt()
    return if (seconds < 60) {
        CompilingElapsed(R.string.watch_compiling_for_seconds, listOf(seconds))
    } else {
        CompilingElapsed(R.string.watch_compiling_for_minutes, listOf(seconds / 60, seconds % 60))
    }
}

/** What one transcript entry is, in a word; null for a kind this build does not know. */
@StringRes
internal fun compileEntryKindLabel(kind: String): Int? = when (kind) {
    "request" -> R.string.watch_compile_kind_request
    "feedback" -> R.string.watch_compile_kind_feedback
    "reply" -> R.string.watch_compile_kind_reply
    "thinking" -> R.string.watch_compile_kind_thinking
    "tool_call" -> R.string.watch_compile_kind_tool_call
    "tool_result" -> R.string.watch_compile_kind_tool_result
    "error" -> R.string.watch_compile_kind_error
    else -> null
}

/**
 * How many transcript entries are kept, as the gateway keeps them: the first (the request) and the
 * newest after it.
 */
internal const val MAX_COMPILE_ENTRIES = 400

/**
 * The transcript with one entry put in place: a growing reply is re-sent under the same `seq`, so
 * an entry replaces the one with its sequence rather than being appended twice. Past
 * [MAX_COMPILE_ENTRIES] the oldest entries after the first are dropped.
 */
internal fun upsertCompileEntry(
    entries: List<WatchCompileEntryDto>,
    entry: WatchCompileEntryDto,
): List<WatchCompileEntryDto> {
    val index = entries.indexOfFirst { it.seq == entry.seq }
    if (index >= 0) return entries.toMutableList().also { it[index] = entry }
    val next = (entries + entry).let { list ->
        if (list.size > 1 && list[list.size - 2].seq > entry.seq) list.sortedBy { it.seq } else list
    }
    return if (next.size > MAX_COMPILE_ENTRIES) {
        listOf(next.first()) + next.takeLast(MAX_COMPILE_ENTRIES - 1)
    } else {
        next
    }
}

/** Where a compile that ended leads. */
sealed interface CompileSettlement {
    /** Still compiling: keep following it. */
    data object Compiling : CompileSettlement

    /** It became a watch whose request waits for the owner. */
    data class Approval(val approvalId: String) : CompileSettlement

    /** It became a watch. */
    data class Watch(val watchId: String) : CompileSettlement

    /** It ended without a watch this page can open. */
    data object Ended : CompileSettlement
}

/**
 * Read where a request now stands from the three lists. The watch is matched by the id the request
 * said it would keep; a watch whose request waits for the owner leads to that request.
 */
internal fun compileSettlement(
    watchId: String,
    watches: List<WatchRecordDto>,
    pendingApprovals: List<PrivacySubscriptionApprovalSummary>,
    requests: List<WatchAgentRequestDto>,
): CompileSettlement {
    watches.firstOrNull { it.id == watchId }?.let { watch ->
        val approvalId = pendingApprovalIdFor(watch, pendingApprovals)
        return if (approvalId != null) CompileSettlement.Approval(approvalId) else CompileSettlement.Watch(watch.id)
    }
    val stillCompiling = requests.any { it.compiling && (it.watchId == watchId || it.id == watchId) }
    return if (stillCompiling) CompileSettlement.Compiling else CompileSettlement.Ended
}
