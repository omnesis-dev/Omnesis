// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import dev.omnesis.android.pairing.Pairing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReconnectedNoticeTest {
    private val pairing = Pairing(
        url = "https://gateway.example.com",
        token = "token-example",
        deviceId = "dev-example",
        gatewayName = "Studio Northstar",
    )

    @Test
    fun onlyARepairLeavesANotice() {
        assertNull(reconnectedNoticeAfterPairing(repairing = false, pairing))
        val notice = reconnectedNoticeAfterPairing(repairing = true, pairing)!!
        assertEquals("Connected to Studio Northstar", notice.title)
        assertEquals("https://gateway.example.com", notice.gatewayUrl)
    }

    @Test
    fun aGatewayWithoutANameIsStillConfirmed() {
        assertEquals(
            "Connected to your gateway",
            reconnectedNoticeAfterPairing(repairing = true, pairing.copy(gatewayName = " "))!!.title,
        )
    }

    @Test
    fun firstRunSetupDiscardsTheNoticeAndTheShellShowsItOtherwise() {
        assertEquals(ReconnectedNoticeDecision.NONE, reconnectedNoticeDecision(pending = false, firstRunSetup = false))
        assertEquals(ReconnectedNoticeDecision.NONE, reconnectedNoticeDecision(pending = false, firstRunSetup = true))
        assertEquals(ReconnectedNoticeDecision.SHOW, reconnectedNoticeDecision(pending = true, firstRunSetup = false))
        assertEquals(ReconnectedNoticeDecision.DISCARD, reconnectedNoticeDecision(pending = true, firstRunSetup = true))
    }
}
