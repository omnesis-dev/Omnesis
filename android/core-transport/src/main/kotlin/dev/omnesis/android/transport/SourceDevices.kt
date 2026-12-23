// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SourceRecord

// Which devices can join, leave, take over or resync a source on their own. The gateway decides;
// these only read what it advertises.

private val CLIENT_KINDS = setOf("cli", "portal", "agent")

/** Whether several devices can host the source at once. */
val SourceRecord.sharesHosts: Boolean
    get() = multiDeviceMode != null && multiDeviceMode != SourceMultiDeviceMode.EXCLUSIVE.wireValue

/** Whether each device sends its own part of the source, which leaves with it. */
val SourceRecord.keepsPerDeviceData: Boolean
    get() = multiDeviceMode == SourceMultiDeviceMode.PARTITIONED.wireValue

/**
 * The devices that can join [source] now, one that is offline left out. The gateway names them in
 * `joinCandidates`; one that predates the field leaves the paired devices that could run the type.
 * A source whose devices were all forgotten takes a new one the same way.
 */
fun joinCandidates(source: SourceRecord, devices: List<DeviceRecord>): List<DeviceRecord> {
    if (!source.sharesHosts) return emptyList()
    val named = source.joinCandidates
    return devices.filter { device ->
        when {
            device.revoked || device.online == false || source.hosts(device.id) -> false
            named != null -> device.id in named
            device.kind in CLIENT_KINDS -> false
            else -> device.capabilities?.hostableSourceTypes?.contains(source.type) ?: true
        }
    }
}

/** The devices one of which can take over a source only one device may host. */
fun moveCandidates(
    source: SourceRecord,
    descriptor: SerializedDescriptor?,
    devices: List<DeviceRecord>,
): List<DeviceRecord> {
    if (source.archived || source.pushBased || source.multiDeviceMode != SourceMultiDeviceMode.EXCLUSIVE.wireValue) {
        return emptyList()
    }
    val able = descriptor?.devices.orEmpty().map { it.id }.toSet()
    return devices.filter { !it.revoked && it.id != source.deviceId && it.id in able }
}

/**
 * The modes a resync of one of the source's devices offers. Empty when there is no such choice:
 * one host, hosts that share one position, or a gateway that reads no mode and would delete.
 */
fun memberResyncModes(source: SourceRecord): List<ResyncMode> = when {
    source.resyncModes.isNullOrEmpty() || source.members.size < 2 -> emptyList()
    source.multiDeviceMode == SourceMultiDeviceMode.PARTITIONED.wireValue -> ResyncMode.entries
    // Its records are shared with the other devices, so it has nothing of its own to delete.
    source.multiDeviceMode == SourceMultiDeviceMode.REPLICATED.wireValue -> listOf(ResyncMode.IN_PLACE)
    else -> emptyList()
}
