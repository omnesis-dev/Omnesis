// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SourceSyncStatus
import dev.omnesis.android.transport.sourcesetup.ListedSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which sign-ins need the person, and what they cover. */
class SourceAttentionTest {
    private fun source(id: String, device: String = "studio", vararg members: String) =
        ListedSource(id, deviceId = device, members = members.toList())

    private fun statuses(json: String): Map<String, SourceSyncStatus> =
        OmnesisJson.decodeFromString<List<SourceSyncStatus>>(json).associateBy { it.sourceId }

    @Test
    fun `one sign-in covers every source of its account on its computer`() {
        val sources = listOf(source("mail:me"), source("calendar:me"), source("mail:other"), source("notes:me", "laptop"))
        val attention = SourceAttention.of(
            sources,
            statuses(
                """[{"sourceId":"mail:me","state":"needs-auth","providerId":"example:me"},
                {"sourceId":"calendar:me","state":"idle","providerId":"example:me"},
                {"sourceId":"mail:other","state":"idle","providerId":"example:other"},
                {"sourceId":"notes:me","state":"idle","providerId":"example:me"}]""",
            ),
        )
        val group = attention.lapsed.single()
        assertEquals(listOf("calendar:me", "mail:me"), group.sourceIds)
        assertEquals("calendar", group.sourceType)
        assertEquals("studio", group.deviceId)
        assertTrue(attention.expiring.isEmpty())
    }

    @Test
    fun `a lapsed member names its own computer`() {
        val attention = SourceAttention.of(
            listOf(source("mail:me", "studio", "laptop")),
            statuses(
                """[{"sourceId":"mail:me","state":"idle","providerId":"example:me","members":[
                {"sourceId":"mail:me","deviceId":"studio","state":"idle"},
                {"sourceId":"mail:me","deviceId":"laptop","state":"needs-auth"}]}]""",
            ),
        )
        assertEquals(listOf("laptop"), attention.lapsed.map { it.deviceId })
    }

    private fun lost(id: String) = DeviceRecord(id, id, "collector", revokedAt = 1, needsPairing = true)

    @Test
    fun `a device to pair again speaks for all it reads`() {
        val sources = listOf(source("mail:me", "laptop"), source("files:x", "studio", "laptop"), source("notes:x"))
        val known = statuses(
            """[{"sourceId":"mail:me","deviceId":"laptop","state":"needs-auth","providerId":"example:me"},
            {"sourceId":"files:x","state":"synced","members":[
            {"sourceId":"files:x","deviceId":"studio","state":"synced"},
            {"sourceId":"files:x","deviceId":"laptop","state":"error","remediation":{"summary":"Pair again","steps":[]}}]},
            {"sourceId":"notes:x","state":"error","remediation":{"summary":"Allow files","steps":[]}}]""",
        )
        val attention = SourceAttention.of(sources, known, listOf(lost("laptop"), lost("spare")))
        assertEquals(listOf("laptop" to listOf("files:x", "mail:me")), attention.reconnects.map { it.device.id to it.sourceIds })
        assertTrue(attention.lapsed.isEmpty())
        assertEquals(listOf(listOf("notes:x")), attention.remediations.map { it.sourceIds })
        assertNull(SourceAttention.signInBehind("mail:me", sources, known, listOf(lost("laptop"))))
        assertFalse(attention.isEmpty)
    }

    @Test
    fun `only a device the gateway says to pair again is offered`() {
        assertTrue(lost("laptop").isToPairAgain)
        assertFalse("an older gateway", OmnesisJson.decodeFromString<DeviceRecord>("""{"id":"laptop","kind":"collector","revokedAt":1}""").isToPairAgain)
        assertFalse(lost("laptop").copy(revokedAt = null).isToPairAgain)
        assertFalse(lost("browser").copy(kind = "portal").isToPairAgain)
    }

    @Test
    fun `the soonest deadline speaks for a group`() {
        val attention = SourceAttention.of(
            listOf(source("bank:me"), source("cards:me")),
            statuses(
                """[{"sourceId":"bank:me","state":"auth-expiring","providerId":"example:me","consentExpiresAt":"2030-03-03T00:00:00.000Z"},
                {"sourceId":"cards:me","state":"auth-expiring","providerId":"example:me","consentExpiresAt":"2030-03-01"}]""",
            ),
        )
        assertEquals(SourceMoment.instant("2030-03-01"), attention.expiring.single().expiresAt)
    }

    @Test
    fun `one fix is shown once for every source it frees`() {
        val fix = """"remediation":{"summary":"Allow files","steps":["Open Settings"],"executable":"/bin/node","restartRequired":true}"""
        val attention = SourceAttention.of(
            listOf(source("a:x"), source("b:x"), source("c:x")),
            statuses("""[{"sourceId":"a:x","state":"error",$fix},{"sourceId":"b:x","state":"error",$fix},{"sourceId":"c:x","state":"idle",$fix}]"""),
        )
        val group = attention.remediations.single()
        assertEquals(listOf("a:x", "b:x"), group.sourceIds)
        assertTrue(group.remediation.restartRequired)
    }

    @Test
    fun `a healthy source still knows its sign-in, and an older gateway names none`() {
        val sources = listOf(source("mail:me"), source("files:local"))
        val known = statuses("""[{"sourceId":"mail:me","state":"idle","providerId":"example:me"},{"sourceId":"files:local","state":"needs-auth"}]""")
        assertEquals("me", SourceAttention.signInBehind("mail:me", sources, known)?.accountId)
        assertNull(SourceAttention.signInBehind("files:local", sources, known))
        assertTrue(SourceAttention.of(sources, known).isEmpty)
    }

    @Test
    fun `waits are rounded up`() {
        assertNull(SourceMoment.wait(0.0))
        assertEquals(words(R.string.add_source_wait_minute), SourceMoment.wait(30_000.0))
        assertEquals(words(R.string.add_source_wait_minutes, 2), SourceMoment.wait(61_000.0))
        assertEquals(words(R.string.add_source_wait_hour), SourceMoment.wait(3_600_000.0))
        assertEquals(words(R.string.add_source_wait_hours, 2), SourceMoment.wait(7_300_000.0))
    }
}
