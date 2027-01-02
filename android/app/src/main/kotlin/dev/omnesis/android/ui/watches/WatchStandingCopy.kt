// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.res.Resources
import android.icu.text.ListFormatter
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchDriftEntry
import dev.omnesis.android.transport.dto.WatchFiringDeliveryDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchVerdictDto
import dev.omnesis.android.ui.document.docTypeLabel

/*
 * How a watch is doing, in words its owner would use. The gateway's own note on a watch is written
 * for whoever maintains the gateway: it names nodes and records. The owner reads the sentence here,
 * and the note stays under the watch's technical details.
 */

/** Running, paused or finished; a status this build has not heard of is printed as it arrived. */
internal fun Resources.watchStatusWord(status: String): String = when (status) {
    "active" -> getString(R.string.watch_status_running)
    "paused" -> getString(R.string.watch_status_paused)
    "retired" -> getString(R.string.watch_status_finished)
    else -> status
}

/** Why a watch stopped, as its note says it. */
internal sealed interface WatchStop {
    /** Its owner or its agent paused it. */
    data object OnPurpose : WatchStop

    /** What it reads changed when Omnesis was updated. */
    data object Drifted : WatchStop

    /** Checking it failed. */
    data object Failed : WatchStop
    data object AgentNotSetUp : WatchStop
    data object DeviceGone : WatchStop
    data object AccessGone : WatchStop
    data object EndDatePassed : WatchStop
    data object FiredOnce : WatchStop

    /** A note this build has not heard of. */
    data class Other(val note: String) : WatchStop
}

internal fun watchStop(status: String, stoppedCause: String?, note: String?): WatchStop? = when {
    status == "active" -> null
    watchDrifted(status, stoppedCause, note) -> WatchStop.Drifted
    note == "held by an operator" || note == "paused by the agent that keeps it" -> WatchStop.OnPurpose
    note == "its wake record could not be created; resume it to try again" -> WatchStop.AgentNotSetUp
    note == "the device it wakes is no longer paired; install it again from that device" -> WatchStop.DeviceGone
    note == "the connected app it tells no longer has Watches and Answer access; give that access back, then resume it" ->
        WatchStop.AccessGone
    note == "its horizon passed" -> WatchStop.EndDatePassed
    note == "fired once and was done" -> WatchStop.FiredOnce
    stoppedCause == "failed" || note?.startsWith("node '") == true || note?.startsWith("evaluating it threw") == true ->
        WatchStop.Failed
    note.isNullOrBlank() -> null
    else -> WatchStop.Other(note)
}

/**
 * The sentence under a stopped watch's status. Null when the status says it all: a watch that runs,
 * or one somebody paused.
 */
internal fun Resources.watchStopSentence(stop: WatchStop?): String? = when (stop) {
    null, WatchStop.OnPurpose -> null
    WatchStop.Drifted -> getString(R.string.watch_drifted)
    WatchStop.Failed -> getString(R.string.watch_stop_failed)
    WatchStop.AgentNotSetUp -> getString(R.string.watch_stop_agent)
    WatchStop.DeviceGone -> getString(R.string.watch_stop_device)
    WatchStop.AccessGone -> getString(R.string.watch_stop_access)
    WatchStop.EndDatePassed -> getString(R.string.watch_stop_end_date)
    WatchStop.FiredOnce -> getString(R.string.watch_stop_fired_once)
    is WatchStop.Other -> stop.note
}

/** What changed under a drifted watch, one sentence per change, each said once. */
internal fun Resources.watchDriftSentences(drift: WatchDrift?): List<String> =
    drift?.changedEntries.orEmpty().flatMap(::driftEntrySentences).distinct()

private fun Resources.driftEntrySentences(entry: WatchDriftEntry): List<String> {
    // A change to something with no name of its own has only the gateway's words.
    val name = entry.name ?: return listOf(entry.text)
    if (entry.kind == "person") return listOf(getString(R.string.watch_drift_person, name))
    fun types(list: List<String>) =
        ListFormatter.getInstance(configuration.locales[0]).format(list.mapNotNull(::docTypeLabel))
    return listOfNotNull(
        entry.added.takeIf { it.isNotEmpty() }?.let { getString(R.string.watch_drift_added, name, types(it)) },
        entry.removed.takeIf { it.isNotEmpty() }?.let { getString(R.string.watch_drift_removed, name, types(it)) },
    ).ifEmpty { listOf(getString(R.string.watch_drift_provides, name)) }
}

/**
 * What is wrong with a watch that runs but does no good, in a few words. The gateway decides whether
 * there is anything to do; a finding this build has no words for is printed in the gateway's.
 */
internal fun Resources.watchVerdictWords(verdict: WatchVerdictDto?): String? {
    val mark = watchVerdictMark(verdict) ?: return null
    return when (verdict?.name) {
        "broken" -> getString(R.string.watch_verdict_broken)
        "never-matched" -> getString(R.string.watch_verdict_never_matched)
        "judge-declines-everything" -> getString(R.string.watch_verdict_declines)
        "silent-risk" -> getString(R.string.watch_verdict_silent)
        else -> mark
    }
}

/** The one thing on a watch's row that asks for attention: why it stopped, else what is wrong with how it runs. */
internal fun Resources.watchAttention(watch: WatchRecordDto): String? =
    watchStopSentence(watchStop(watch.status, watch.stoppedCause, watch.note)).takeIf { watch.status == "paused" }
        ?: watchVerdictWords(watch.verdict)

/** How often a watch has fired and where that goes, under its title. */
internal fun Resources.watchRowFacts(watch: WatchRecordDto): String =
    getQuantityString(R.plurals.watch_firings, watch.firings, watch.firings) + " · " + watchDeliveryLabel(watch)

/** The request a watch was written for, in full, and the short name the list may know it by when that says something else. */
internal data class WatchPageTitle(val title: String, val label: String?)

internal fun Resources.watchPageTitle(watch: WatchRecordDto?, page: WatchPage?): WatchPageTitle {
    fun words(text: String?): String? = text?.trim()?.takeIf { it.isNotEmpty() }
    val label = words(page?.label) ?: words(watch?.label)
    val request = words(page?.request) ?: words(watch?.request)
    if (request != null) return WatchPageTitle(request, label.takeIf { it != request })
    return WatchPageTitle(label ?: words(page?.name) ?: words(watch?.name) ?: getString(R.string.watch_title), null)
}

/** What a firing is about, for its line in the ledger: the words it matched, else the document. */
internal fun Resources.watchFiringSubject(documents: List<WatchFiringDocumentDto>, items: List<WatchFiringItem>): String? {
    val shownItems = items.distinctBy { it.docId to it.id }
    val shownDocuments = documents.filterNot { document -> shownItems.any { it.docId == document.id } }
    val first = shownItems.firstOrNull()?.let { item ->
        listOfNotNull(item.excerpt, item.title, documents.firstOrNull { it.id == item.docId }?.title).firstOrNull { it.isNotBlank() }
    } ?: shownDocuments.firstOrNull { it.title.isNotBlank() }?.title ?: return null
    val more = shownItems.size + shownDocuments.size - 1
    return if (more > 0) getString(R.string.watch_subject_and_more, first, more) else first
}

/** Whether a firing told anyone, where the gateway keeps only a count. */
internal fun Resources.watchFiringReach(delivery: WatchFiringDeliveryDto): WatchDeliveryLine {
    val agent = delivery.kind == "agent-wake"
    return if (delivery.delivered > 0) {
        WatchDeliveryLine(getString(if (agent) R.string.watch_woke_agent else R.string.watch_notified_you), WatchCopyTone.GOOD)
    } else {
        WatchDeliveryLine(getString(if (agent) R.string.watch_agent_unreached else R.string.watch_devices_unreached), WatchCopyTone.BAD)
    }
}
