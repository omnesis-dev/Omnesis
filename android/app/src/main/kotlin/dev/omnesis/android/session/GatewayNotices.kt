// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import dev.omnesis.android.transport.dto.StatusSnapshot

/** What waits on the gateway's own settings pages, so the rows that lead there can say so. */
data class GatewayNotices(
    val storage: Storage = Storage.NORMAL,
    /** The version the gateway can be updated to. */
    val update: String? = null,
) {
    enum class Storage { NORMAL, WARNING, BLOCKED }

    companion object {
        fun of(status: StatusSnapshot) = GatewayNotices(
            storage = when (status.storagePressure?.state) {
                "blocked" -> Storage.BLOCKED
                "warning" -> Storage.WARNING
                else -> Storage.NORMAL
            },
            update = status.release?.takeIf { it.updateAvailable }?.latestVersion,
        )
    }
}
