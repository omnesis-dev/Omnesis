// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.DescriptorDevice
import dev.omnesis.android.transport.dto.DeviceCapabilities
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SourceRecord
import org.junit.Assert.assertEquals
import org.junit.Test

class SourceDevicesTest {
    private val devices = listOf(
        DeviceRecord(id = "a", name = "Studio", kind = "collector"),
        DeviceRecord(id = "b", name = "Den", kind = "collector", online = false),
        DeviceRecord(id = "c", name = "Loft", kind = "collector", online = true),
        DeviceRecord(id = "d", name = "Attic", kind = "collector", revokedAt = 1),
        DeviceRecord(id = "e", name = "Terminal", kind = "cli"),
        DeviceRecord(
            id = "f", name = "Phone", kind = "ios",
            capabilities = DeviceCapabilities(hostableSourceTypes = listOf("steps")),
        ),
    )

    private fun source(mode: String?, vararg members: String, modes: List<String>? = ResyncMode.entries.map { it.wire }) =
        SourceRecord(
            id = "notes:main", type = "notes", deviceId = "a", members = members.toList(),
            multiDeviceMode = mode, resyncModes = modes,
        )

    private fun List<DeviceRecord>.ids() = map { it.id }

    @Test fun the_gateways_candidates_join_when_reachable() {
        val shared = source("replicated", "a").copy(joinCandidates = listOf("a", "b", "c", "d"))
        assertEquals(listOf("c"), joinCandidates(shared, devices).ids())
        assertEquals(emptyList<String>(), joinCandidates(shared.copy(joinCandidates = emptyList()), devices).ids())
        assertEquals(emptyList<String>(), joinCandidates(shared.copy(archived = true), devices).ids())
    }

    @Test fun without_named_candidates_the_devices_that_could_run_the_type_join() {
        assertEquals(listOf("b", "c"), joinCandidates(source("handoff", "a"), devices).ids())
        assertEquals(emptyList<String>(), joinCandidates(source("exclusive", "a"), devices).ids())
        assertEquals(emptyList<String>(), joinCandidates(source(null, "a"), devices).ids())
    }

    @Test fun only_an_exclusive_source_moves_and_only_to_an_able_device() {
        val descriptor = OmnesisJson.decodeFromString<SerializedDescriptor>("""{"id":"notes","name":"notes"}""")
            .copy(devices = listOf("a", "b", "d", "gone").map { DescriptorDevice(it) })
        assertEquals(listOf("b"), moveCandidates(source("exclusive", "a"), descriptor, devices).ids())
        assertEquals(emptyList<String>(), moveCandidates(source("replicated", "a"), descriptor, devices).ids())
        assertEquals(emptyList<String>(), moveCandidates(source("exclusive", "a").copy(pushBased = true), descriptor, devices).ids())
        assertEquals(emptyList<String>(), moveCandidates(source("exclusive", "a"), null, devices).ids())
    }

    @Test fun one_devices_resync_follows_what_it_owns() {
        assertEquals(ResyncMode.entries.toList(), memberResyncModes(source("partitioned", "a", "b")))
        assertEquals(listOf(ResyncMode.IN_PLACE), memberResyncModes(source("replicated", "a", "b")))
        assertEquals(emptyList<ResyncMode>(), memberResyncModes(source("handoff", "a", "b")))
        assertEquals(emptyList<ResyncMode>(), memberResyncModes(source("partitioned", "a")))
        assertEquals(emptyList<ResyncMode>(), memberResyncModes(source("partitioned", "a", "b", modes = null)))
    }
}
