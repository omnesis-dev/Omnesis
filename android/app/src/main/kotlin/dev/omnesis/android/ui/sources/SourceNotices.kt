// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.setup.notices.toNoticeUi
import dev.omnesis.android.transport.dto.SourceNotice
import dev.omnesis.android.transport.dto.SourceSyncStatus

/**
 * Where a status's notices go on the Sources screens. Nothing here reads a notice's
 * `kind` or a status's error fields — the gateway already composed the wording; this
 * only decides which device each notice sits beside.
 */

/** Notices placed against a source's host devices, plus any no host device claims. */
internal data class AttributedNotices(
    val byDevice: Map<String, List<SourceNotice>>,
    val unattributed: List<SourceNotice>,
)

/**
 * Place [status]'s notices against [hostIds]. Members match their own device id; a
 * member hosted on a device the record does not list stays unattributed rather than
 * being dropped. Without members the aggregate's notices belong to its own device, or
 * to the sole host when the status names none.
 */
internal fun attributeNotices(status: SourceSyncStatus?, hostIds: List<String>): AttributedNotices {
    if (status == null) return AttributedNotices(emptyMap(), emptyList())
    val members = status.members
    if (members != null) {
        val byDevice = mutableMapOf<String, List<SourceNotice>>()
        val unattributed = mutableListOf<SourceNotice>()
        for (member in members) {
            val notices = member.displayNotices
            if (notices.isEmpty()) continue
            val id = member.deviceId
            if (id != null && id in hostIds) byDevice[id] = byDevice[id].orEmpty() + notices else unattributed += notices
        }
        return AttributedNotices(byDevice, unattributed)
    }
    val notices = status.displayNotices
    if (notices.isEmpty()) return AttributedNotices(emptyMap(), emptyList())
    val owner = status.deviceId?.takeIf { it in hostIds } ?: hostIds.singleOrNull()
    return if (owner != null) {
        AttributedNotices(mapOf(owner to notices), emptyList())
    } else {
        AttributedNotices(emptyMap(), notices)
    }
}

/** The most serious of [status]'s notices across its devices, the first of them when several are as serious. */
internal fun worstNotice(status: SourceSyncStatus?): NoticeUi? =
    status?.let { it.members?.flatMap(SourceSyncStatus::displayNotices) ?: it.displayNotices }
        ?.toNoticeUi()
        ?.maxByOrNull { it.severity }

internal fun shortDeviceId(id: String): String = if (id.length > 12) id.take(12) + "…" else id
