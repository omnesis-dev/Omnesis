// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.DeviceCurrency
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SourceCurrency
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.dto.SourceWaitingDecision
import dev.omnesis.android.transport.dto.currencyByDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SourceCurrencyTest {
    private fun status(json: String) = OmnesisJson.decodeFromString<SourceSyncStatus>(json)

    @Test
    fun `an older gateway says nothing about it`() {
        val status = status("""{"sourceId":"notes:local","state":"synced","notices":[{"title":"A notice"}]}""")
        assertNull(status.currency)
        assertTrue(status.currencyByDevice.isEmpty())
        assertTrue(status.notices!!.single().actions.isEmpty())
    }

    @Test
    fun `each device of a shared source is told apart`() {
        val status = status(
            """{"sourceId":"notes:local","currency":{"standard":"vouched"},"members":[
            {"sourceId":"notes:local","deviceId":"a","currency":{"standard":"vouched","vouchedThrough":"2026-01-02T03:04:05.000Z",
              "queued":{"count":2},"heldWatches":[{"id":"w","name":"Reply","dueAt":"2026-01-05T00:00:00Z"}]}},
            {"sourceId":"notes:local","deviceId":"b","currency":{"standard":"read","setAside":true}}]}""",
        )
        assertEquals(
            listOf(
                DeviceCurrency("a", SourceCurrency("vouched", vouchedThrough = "2026-01-02T03:04:05.000Z")),
                DeviceCurrency("b", SourceCurrency("read", setAside = true)),
            ),
            status.currencyByDevice,
        )
    }

    @Test
    fun `what this build does not know costs nothing else`() {
        val unknown = status("""{"sourceId":"s","state":"synced","currency":{"standard":"sealed","checkedThrough":"soon","extra":[1]}}""")
        assertEquals("sealed", unknown.currency?.standard)
        assertNull(unknown.currency?.checkedAt)

        val unreadable = status("""{"sourceId":"s","state":"synced","currency":"fresh"}""")
        assertNull(unreadable.currency)
        assertEquals("synced", unreadable.state)
    }

    @Test
    fun `a notice keeps the answers this build can give`() {
        val notice = status(
            """{"sourceId":"s","notices":[{"kind":"quiet-device","title":"Is this device still in use?",
            "actions":["keep-waiting","ask-later",7,"stop-waiting"]},{"title":"Another","actions":"none"}]}""",
        ).notices!!
        assertEquals(listOf(SourceWaitingDecision.KEEP_WAITING, SourceWaitingDecision.STOP_WAITING), notice[0].actions)
        assertTrue(notice[1].actions.isEmpty())
    }
}
