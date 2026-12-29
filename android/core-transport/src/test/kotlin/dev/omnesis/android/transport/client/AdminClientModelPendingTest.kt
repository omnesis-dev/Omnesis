// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelPending.Counted
import dev.omnesis.android.transport.dto.ModelPending.Phase
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.StatusSnapshot
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** `GET /admin/models/pending` and the capability that says a gateway has it. */
class AdminClientModelPendingTest {
    @get:Rule val gateway = AdminGatewayRule()

    private fun answer(body: String) = gateway.server.enqueue(MockResponse().setBody(body))

    @Test fun every_role_of_the_shared_fixture_is_read() = runTest {
        answer(checkNotNull(javaClass.getResourceAsStream("/wire-fixtures/model-pending.json")).bufferedReader().readText())
        val roles = gateway.client.modelPending()
        assertEquals("/admin/models/pending", gateway.server.takeRequest().path)
        assertEquals(listOf("embedder", "image-embedder", "image-captioner", "transcriber", "ocr"), roles.map { it.role })
        assertEquals(listOf(1_240, 5_600, 7_150, 12, 3), roles.map { it.pending })
        assertEquals(listOf(Phase.WORKING, Phase.WORKING, Phase.PAUSED, Phase.WORKING, Phase.WORKING), roles.map { it.phase })
        assertEquals(listOf(Counted.DOCUMENT, Counted.PICTURE, Counted.PICTURE, Counted.RECORDING, Counted.FILE), roles.map { it.counted })
        assertEquals(listOf(96_760, 3_400, 1_850, null, null), roles.map { it.done })
    }

    @Test fun a_damaged_entry_costs_only_itself() = runTest {
        answer(
            """{"roles":[4,null,{"state":"working","pending":2},{"role":"embedder","state":"working","pending":"many"},""" +
                """{"role":"ocr","state":"working","pending":3,"unit":"file","since":"later"}]}""",
        )
        assertEquals(listOf("ocr"), gateway.client.modelPending().map { it.role })
        for (body in listOf("{}", """{"roles":null}""", """{"roles":"none"}""")) {
            answer(body)
            assertTrue(body, gateway.client.modelPending().isEmpty())
        }
    }

    @Test fun a_state_or_unit_from_a_newer_gateway_reads_as_idle_and_as_items() {
        val newer = ModelPending("ocr", pending = 3, state = "resting", unit = "page")
        assertEquals(Phase.IDLE, newer.phase)
        assertEquals(Counted.ITEM, newer.counted)
        assertEquals(Phase.OFF, newer.copy(state = "off").phase)
        assertEquals("nothing waits", Phase.IDLE, newer.copy(state = "working", pending = 0).phase)
    }

    @Test fun what_is_done_stays_within_the_total() {
        fun done(pending: Int, total: Int?) = ModelPending("embedder", pending, "working", total = total).done
        assertEquals(97_999, done(1, 98_000))
        assertEquals(0, done(12, 9))
        assertEquals(9, done(-1, 9))
        assertNull(done(3, null))
        assertNull(done(3, 0))
    }

    @Test fun only_a_gateway_that_says_so_has_the_route() {
        fun offered(capabilities: String) = OmnesisJson.decodeFromString<StatusSnapshot>("""{"capabilities":$capabilities}""").modelPending
        assertTrue(offered("""{"modelPending":{"min":1,"max":1}}"""))
        assertFalse(offered("""{"modelPending":{"min":2,"max":2}}"""))
        assertFalse(offered("""{"sourceSettings":{"min":1,"max":1}}"""))
        assertFalse(OmnesisJson.decodeFromString<StatusSnapshot>("{}").modelPending)
    }
}
