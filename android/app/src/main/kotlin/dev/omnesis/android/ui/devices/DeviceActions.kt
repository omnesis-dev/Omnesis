// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DeviceRecord

/** Something the owner can do to a paired device from its page. */
enum class DeviceAction(@param:StringRes val title: Int, val destructive: Boolean) {
    Repair(R.string.device_repair, false),
    Revoke(R.string.device_revoke, true),
    Forget(R.string.device_forget, true),
}

/** One action a device's page offers. */
data class DeviceMenuItem(val action: DeviceAction, val enabled: Boolean = true)

/**
 * The one list of what a device's page offers, in order. Every device gets the same actions
 * however it joined: a device that joined by signing in has no extra shortcut. The page
 * renders this list, so changing what a device offers, or in which order, is a change here
 * alone. Updating is offered beside the notice that calls for it.
 */
object DeviceActions {
    /**
     * Non-portal devices can be repaired while offline. A paired device can be revoked; a
     * revoked device can be repaired or forgotten. A device another program depends on stays
     * paired ([keptPaired]) until that program lets it go.
     */
    fun menu(
        device: DeviceRecord,
        isThis: Boolean,
        keptPaired: Boolean = false,
    ): List<DeviceMenuItem> = buildList {
        if (device.kind != "portal") add(DeviceMenuItem(DeviceAction.Repair, enabled = !isThis && device.online != true))
        add(if (device.revoked) DeviceMenuItem(DeviceAction.Forget) else DeviceMenuItem(DeviceAction.Revoke, enabled = !keptPaired))
    }
}
