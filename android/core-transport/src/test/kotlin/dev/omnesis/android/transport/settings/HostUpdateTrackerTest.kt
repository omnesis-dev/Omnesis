// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.dto.HostUpdateSnapshot
import dev.omnesis.android.transport.settings.HostUpdateTracker.Phase
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Test

class HostUpdateTrackerTest {
    private var clock = 1_780_000_000_000L
    private val gateway = FakeSettingsGateway()
    private val client = gateway.client

    @After fun tearDown() = gateway.close()

    private fun tracker() = HostUpdateTracker { clock }

    private fun update(state: String? = null, plan: Boolean = true) = reply(
        """{"plan":${if (plan) """{"id":"p1","currentVersion":"1.0.0","targetVersion":"1.1.0","supported":true}""" else "null"},""" +
            """"operation":${state?.let { """{"id":"o1","targetVersion":"1.1.0","state":"$it","detail":"disk full"}""" } ?: "null"}}""",
    )

    private fun running(version: String) = gateway.on("GET /health", reply("""{"ok":true,"version":"$version"}"""))

    private suspend fun started(): HostUpdateTracker {
        gateway.on("GET /admin/fleet/host-update", update())
        gateway.on("POST /admin/fleet/host-update", reply("""{"operation":{"targetVersion":"1.1.0","state":"queued"}}"""))
        running("1.0.0")
        return tracker().apply {
            load(client)
            review(client)
            start(requireNotNull(state.value.confirming), client)
        }
    }

    @Test fun a_restart_in_the_middle_is_no_failure_and_done_needs_the_new_version() = runTest {
        val tracker = started()
        assertEquals(Phase.Updating("1.1.0", reconnecting = false), tracker.state.value.phase)
        gateway.on("GET /admin/fleet/host-update", dropped())
        tracker.poll(client)
        assertEquals(Phase.Updating("1.1.0", reconnecting = true), tracker.state.value.phase)
        gateway.on("GET /admin/fleet/host-update", update("succeeded", plan = false))
        // The updater is done, but the old gateway still answers.
        tracker.poll(client)
        assertEquals(Phase.Updating("1.1.0", reconnecting = false), tracker.state.value.phase)
        running("1.1.0")
        tracker.poll(client)
        assertEquals(Phase.Updated("1.1.0"), tracker.state.value.phase)
        assertFalse(tracker.state.value.following)
    }

    @Test fun a_gateway_that_keeps_its_old_version_is_never_called_updated() = runTest {
        val tracker = started()
        gateway.on("GET /admin/fleet/host-update", update("succeeded", plan = false))
        tracker.poll(client)
        clock += HostUpdateTracker.SETTLING_MS + 1
        tracker.poll(client)
        assertEquals(Phase.NotRunning("1.1.0", "1.0.0"), tracker.state.value.phase)
    }

    @Test fun a_gateway_that_does_not_come_back_is_reported_and_recognised_later() = runTest {
        val tracker = started()
        gateway.on("GET /admin/fleet/host-update", dropped())
        tracker.poll(client)
        clock += HostUpdateTracker.PATIENCE_MS + 1
        tracker.poll(client)
        assertEquals(Phase.Unreachable("1.1.0"), tracker.state.value.phase)
        gateway.on("GET /admin/fleet/host-update", update(plan = false))
        running("1.1.0")
        tracker.load(client)
        assertEquals(Phase.Updated("1.1.0"), tracker.state.value.phase)
    }

    @Test fun a_refused_start_changes_nothing_while_a_dropped_one_is_followed() = runTest {
        val plan = HostUpdateSnapshot.Plan("p1", "1.0.0", "1.1.0", supported = true)
        gateway.on("POST /admin/fleet/host-update", reply("""{"error":"The plan changed"}""", 409), reply("", 502), dropped())
        val refused = tracker().apply { start(plan, client) }.state.value
        assertEquals(Phase.Idle, refused.phase)
        assertNotNull(refused.failure)
        repeat(2) {
            assertEquals(Phase.Updating("1.1.0", reconnecting = true), tracker().apply { start(plan, client) }.state.value.phase)
        }
    }

    @Test fun a_failure_names_why_and_an_underway_update_is_picked_up() = runTest {
        running("1.0.0")
        gateway.on("GET /admin/fleet/host-update", update("running"), update("failed"))
        val tracker = tracker()
        tracker.load(client)
        assertEquals(Phase.Updating("1.1.0", reconnecting = false), tracker.state.value.phase)
        tracker.poll(client)
        assertEquals(Phase.Failed("1.1.0", "disk full"), tracker.state.value.phase)
    }
}
