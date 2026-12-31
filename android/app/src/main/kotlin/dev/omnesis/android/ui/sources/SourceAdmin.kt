// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import android.content.res.Resources
import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.SourceMultiDeviceMode
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SourceActionAnswer
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.dto.SourceSyncOutcome
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.dto.SourceWatermark
import dev.omnesis.android.transport.joinCandidates
import dev.omnesis.android.transport.keepsPerDeviceData
import dev.omnesis.android.transport.memberResyncModes
import dev.omnesis.android.transport.moveCandidates
import dev.omnesis.android.transport.sharesHosts

// What a source's screen offers about the devices that host it, and the words that say where a
// sync or a resync went. The gateway decides what each source allows.

data class DeviceChoice(
    val id: String,
    val name: String,
    /** Not connected right now; it takes a change once it is back. */
    val offline: Boolean = false,
)

/** What a change does, in a sentence or two, and the rarer consequences behind it. */
internal data class ConsequenceText(val text: String, val details: String? = null)

/** What a source offers beyond pausing, resyncing and removing it. */
data class SourceAdminUi(
    /** False when the source's data only arrives when another device sends it. */
    val canSync: Boolean = true,
    val sharesHosts: Boolean = false,
    val members: List<DeviceChoice> = emptyList(),
    val join: List<DeviceChoice> = emptyList(),
    val move: List<DeviceChoice> = emptyList(),
    /** Whether a device that leaves takes the data it sent with it. */
    val detachDeletes: Boolean = false,
    /** The modes a resync of one device offers; empty when only the whole source can be resynced. */
    val memberModes: List<ResyncMode> = emptyList(),
    val historyImport: HistoryImportSpec? = null,
    /** Paired browsers collect this source, under the gateway's page-capture policy. */
    val capturesPages: Boolean = false,
    /** The changes to the source's devices it offers, in the order shown. */
    val hostChanges: List<HostChange> = emptyList(),
) {
    internal fun candidates(change: HostChange): List<DeviceChoice> = when (change) {
        HostChange.Join -> join
        HostChange.Detach -> members
        HostChange.Move -> move
    }
}

/** The setup guide of the source types browsers collect. */
private const val BROWSER_SETUP_GUIDE = "browser-extension"

internal fun sourceAdminUi(
    record: SourceRecord,
    descriptor: SerializedDescriptor?,
    devices: List<DeviceRecord>,
    thisDeviceId: String?,
): SourceAdminUi {
    val names = devices.associate { it.id to it.name }
    val offline = devices.filter { it.online == false }.map { it.id }.toSet()
    fun choice(id: String) = DeviceChoice(id, names[id]?.takeIf(String::isNotBlank) ?: shortDeviceId(id), id in offline)
    val members = record.hostDeviceIds().map(::choice)
    val join = joinCandidates(record, devices).map { choice(it.id) }
    val move = moveCandidates(record, descriptor, devices).map { choice(it.id) }
    return SourceAdminUi(
        // A phone's own source is synced by this app, whatever sends it elsewhere.
        canSync = !record.pushBased || (thisDeviceId != null && record.hosts(thisDeviceId)),
        sharesHosts = record.sharesHosts,
        members = members,
        join = join,
        move = move,
        detachDeletes = record.keepsPerDeviceData,
        memberModes = memberResyncModes(record),
        historyImport = descriptor?.historyImport?.takeUnless { record.archived },
        capturesPages = !record.archived && descriptor?.setupGuide == BROWSER_SETUP_GUIDE,
        hostChanges = listOfNotNull(
            // A source whose devices were all forgotten offers this only while some device can take it.
            HostChange.Join.takeIf { record.sharesHosts && (!record.archived || join.isNotEmpty()) },
            HostChange.Detach.takeIf { record.sharesHosts && !record.archived && members.size > 1 },
            HostChange.Move.takeIf { move.isNotEmpty() },
        ),
    )
}

/** What one device of a shared source is doing, most telling first. */
enum class MemberState { NeedsReconnecting, Syncing, NeedsSignIn, Error, Synced, Offline, Standby, Idle }

internal fun memberState(record: SourceRecord, status: SourceSyncStatus?, device: DeviceRecord?, deviceId: String): MemberState {
    val own = status?.forDevice(deviceId)
    return when {
        device?.isToPairAgain == true -> MemberState.NeedsReconnecting
        own?.state == "syncing" -> MemberState.Syncing
        own?.state == "needs-auth" -> MemberState.NeedsSignIn
        own?.state == "error" -> MemberState.Error
        own?.lastSyncAt != null -> MemberState.Synced
        device?.online == false -> MemberState.Offline
        record.multiDeviceMode == SourceMultiDeviceMode.HANDOFF.wireValue &&
            record.leaseHolder != null && record.leaseHolder != deviceId -> MemberState.Standby
        else -> MemberState.Idle
    }
}

internal fun memberStateLabel(res: Resources, state: MemberState, lastSyncAt: String?): String = when (state) {
    MemberState.NeedsReconnecting -> res.getString(R.string.source_admin_member_needs_reconnecting)
    MemberState.Syncing -> res.getString(R.string.source_admin_member_syncing)
    MemberState.NeedsSignIn -> res.getString(R.string.source_admin_member_needs_sign_in)
    MemberState.Error -> res.getString(R.string.source_admin_member_error)
    MemberState.Synced -> res.getString(R.string.source_admin_member_synced, lastSyncAt?.let { formatTimeAgo(it) ?: it }.orEmpty())
    MemberState.Offline -> res.getString(R.string.source_admin_member_offline)
    MemberState.Standby -> res.getString(R.string.source_admin_member_standby)
    MemberState.Idle -> res.getString(R.string.source_admin_member_idle)
}

/** What a finished action left to say. [names] resolves the devices it names. */
data class SourceActionNote(val kind: Kind, val names: Map<String, String>) {
    sealed interface Kind {
        data class Answered(val answer: SourceActionAnswer) : Kind

        data class Moved(val sourceName: String, val deviceId: String) : Kind
    }

    /** Whether part of what was asked did not happen. */
    val failed: Boolean get() = (kind as? Kind.Answered)?.answer?.failedSomewhere == true

    private fun nameOf(id: String) = names[id]?.takeIf(String::isNotBlank) ?: shortDeviceId(id)

    fun text(res: Resources): String = when (kind) {
        is Kind.Moved -> res.getString(R.string.source_admin_move_done, kind.sourceName, nameOf(kind.deviceId))
        is Kind.Answered -> when (kind.answer) {
            is SourceActionAnswer.Sync -> syncText(res, kind.answer.outcome)
            is SourceActionAnswer.Resync -> resyncText(res, kind.answer.outcome)
        }
    }

    private fun syncText(res: Resources, outcome: SourceSyncOutcome): String {
        val results = outcome.results
        if (results == null) {
            val target = outcome.deviceId?.let(::nameOf)
            if (outcome.result?.triggered == 0) {
                val where = target ?: res.getString(R.string.source_admin_the_device)
                val paused = (outcome.result?.disabled ?: 0) > 0
                return res.getString(
                    if (paused) R.string.source_admin_sync_skipped_paused else R.string.source_admin_sync_skipped_syncing,
                    where,
                )
            }
            return target?.let { res.getString(R.string.source_admin_sync_sent_to, it) }
                ?: res.getString(R.string.source_admin_sync_sent)
        }
        // A device that took the command but started nothing was already syncing, or is paused.
        val (skipped, sent) = results.filter { it.ok }.partition { it.triggered == 0 }
        val failed = results.filter { !it.ok }
        val failures = failed.joinToString(", ") { r -> nameOf(r.deviceId) + (r.error?.let { " ($it)" } ?: "") }
        val skippedNames = skipped.joinToString(", ") { nameOf(it.deviceId) }
        if (sent.isEmpty()) {
            return when {
                failed.isNotEmpty() -> res.getString(R.string.source_admin_sync_all_failed, failures)
                skipped.isNotEmpty() -> res.getString(R.string.source_admin_sync_all_skipped, skippedNames)
                else -> res.getString(R.string.source_admin_sync_sent)
            }
        }
        return listOfNotNull(
            res.getString(R.string.source_admin_sync_sent_to, sent.joinToString(", ") { nameOf(it.deviceId) }),
            skippedNames.takeIf(String::isNotEmpty)?.let { res.getString(R.string.source_admin_sync_skipped_names, it) },
            failures.takeIf(String::isNotEmpty)?.let { res.getString(R.string.source_admin_sync_failed_names, it) },
        ).joinToString("; ")
    }

    private fun resyncText(res: Resources, outcome: SourceResyncOutcome): String {
        val text = resyncVerdict(res, outcome)
        return if (outcome.narrow == false) res.getString(R.string.resync_content_whole_source_note, text) else text
    }

    private fun resyncVerdict(res: Resources, outcome: SourceResyncOutcome): String {
        // Reading one kind of content alone starts when the sync under way ends; a whole resync asked meanwhile does not.
        val follows = outcome.narrow == true && outcome.skipped.isNotEmpty()
        fun verdict(ids: List<String>, one: Int, many: Int = one): String? =
            if (ids.isEmpty()) null else res.getString(if (ids.size == 1) one else many, ids.joinToString(", ") { nameOf(it) })
        val verdicts = listOfNotNull(
            verdict(outcome.deviceIds, R.string.source_admin_resync_sent_to),
            verdict(outcome.restarting, R.string.source_admin_resync_restarting),
            if (follows) {
                verdict(outcome.skipped, R.string.source_admin_resync_after_sync)
            } else {
                verdict(outcome.skipped, R.string.source_admin_resync_already_one, R.string.source_admin_resync_already_many)
            },
            verdict(outcome.disabled, R.string.source_admin_resync_paused),
        ).joinToString("; ")
        // No device in any list means none was online to take the command; the sync waits for one.
        if (verdicts.isEmpty()) return res.getString(R.string.source_admin_resync_queued_offline)
        val head = res.getString(
            when {
                outcome.deviceIds.isNotEmpty() || outcome.restarting.isNotEmpty() -> R.string.source_admin_resync_started
                outcome.skipped.isNotEmpty() && !follows -> R.string.source_admin_resync_skipped
                else -> R.string.source_admin_resync_queued
            },
            verdicts,
        )
        return when {
            outcome.mode == ResyncMode.IN_PLACE.wire || outcome.scope == "cursor" ->
                res.getString(R.string.source_admin_resync_nothing_deleted, head)
            outcome.scope == "stream" -> res.getString(R.string.source_admin_resync_contribution_removed, head)
            else -> head
        }
    }
}

/** What adding, removing or changing to [device] does, once it is picked. */
internal fun consequence(
    res: Resources,
    change: HostChange,
    sourceName: String,
    admin: SourceAdminUi,
    device: DeviceChoice,
): ConsequenceText = when (change) {
    HostChange.Join -> ConsequenceText(
        res.getString(
            if (admin.members.size > 1) R.string.source_admin_join_body_many else R.string.source_admin_join_body_one,
            device.name, sourceName,
        ),
    )
    HostChange.Detach -> ConsequenceText(
        res.getString(
            if (admin.detachDeletes) R.string.source_admin_detach_partitioned else R.string.source_admin_detach_shared,
            device.name, sourceName,
        ),
        listOfNotNull(
            res.getString(R.string.source_admin_detach_shared_details).takeUnless { admin.detachDeletes },
            res.getString(R.string.source_admin_detach_details),
        ).joinToString(" "),
    )
    HostChange.Move -> ConsequenceText(
        res.getString(
            R.string.source_admin_move_body,
            device.name, sourceName, admin.members.firstOrNull()?.name ?: res.getString(R.string.source_admin_the_device),
        ),
    )
}

/** A change to which devices host a source. */
enum class HostChange(@StringRes internal val menu: Int) {
    Join(R.string.source_admin_join_menu),
    Detach(R.string.source_admin_detach_menu),
    Move(R.string.source_admin_move_menu),
}

/** The gateway's guarantee behind a source's coverage, in words; null for one this build does not know. */
internal fun coverageGuarantee(watermark: SourceWatermark): Int? = when (watermark.guarantee) {
    "change-cut" -> R.string.source_admin_coverage_change_cut
    "snapshot" -> R.string.source_admin_coverage_snapshot
    "best-effort-scan" -> R.string.source_admin_coverage_best_effort
    "observation" -> R.string.source_admin_coverage_observation
    else -> null
}
