// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AdminClientFleetDoctorTest {
    @get:Rule val gateway = AdminGatewayRule()

    @Test fun a_report_keeps_section_order_and_tolerates_unknown_statuses() {
        val report = OmnesisJson.decodeFromString<DoctorReport>(
            """{"ok":false,"summary":{"errors":1,"warnings":1},"future":true,"checks":[
              {"id":"service.running","section":"Service","status":"pass","message":"Running."},
              {"id":"disk.space","section":"Storage","status":"fail","message":"Disk is full.","hint":"Free some space."},
              {"id":"service.log","section":"Service","status":"degraded","message":"Log rotated."},
              {"id":"tls.pin","section":"TLS","status":"not-applicable","message":"No pin."}]}""",
        )
        assertEquals(listOf("Service", "Storage", "TLS"), report.sections.keys.toList())
        assertEquals(
            listOf(DoctorCheckStatus.Pass, DoctorCheckStatus.Unknown),
            report.sections.getValue("Service").map { it.status },
        )
        assertEquals("Free some space.", report.checks[1].hint)
        assertEquals(DoctorCheckStatus.NotApplicable, report.checks[3].status)
    }

    @Test fun reads_every_devices_latest_check() = runTest {
        gateway.server.enqueue(
            MockResponse().setBody(
                """{"devices":[
                  {"deviceId":"dev_a","name":"Studio","kind":"collector","online":true,"state":"complete",
                   "completedAt":"2026-11-14T18:00:00.000Z","detail":null,
                   "report":{"ok":true,"summary":{"errors":0,"warnings":0},"checks":[]}},
                  {"deviceId":"dev_b","online":false,"state":"not-applicable","detail":"This collector is too old."},
                  {"deviceId":"dev_c","state":"paused-by-owner"}]}""",
            ),
        )
        val entries = gateway.client.fleetDoctor()
        assertEquals("/admin/fleet/doctor", gateway.server.takeRequest().path)
        assertEquals(
            listOf(DeviceDoctorState.Complete, DeviceDoctorState.NotApplicable, DeviceDoctorState.Unknown),
            entries.map { it.state },
        )
        assertTrue(entries[0].report!!.ok)
        assertEquals("This collector is too old.", entries[1].detail)
    }

    @Test fun asks_one_device_or_every_device() = runTest {
        val pending = """{"devices":[{"deviceId":"dev_a","state":"pending"}]}"""
        gateway.server.enqueue(MockResponse().setBody(pending))
        gateway.server.enqueue(MockResponse().setBody(pending))
        assertEquals(DeviceDoctorState.Pending, gateway.client.runFleetDoctor(listOf("dev_a")).single().state)
        gateway.server.takeRequest().also {
            assertEquals("POST", it.method)
            assertEquals("""{"deviceIds":["dev_a"]}""", it.body.readUtf8())
        }
        gateway.client.runFleetDoctor()
        assertEquals("{}", gateway.server.takeRequest().body.readUtf8())
    }
}
