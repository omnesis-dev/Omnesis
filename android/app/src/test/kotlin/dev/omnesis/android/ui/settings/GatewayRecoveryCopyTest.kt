// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import dev.omnesis.android.pairing.PairingTlsMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayRecoveryCopyTest {
    @Test
    fun systemTrustExplainsWhyTheAddressNeedsANewCodeAndOffersNoEditor() {
        val copy = gatewayRecoveryCopy(PairingTlsMode.SYSTEM)
        assertEquals("Gateway address changed?", copy.title)
        assertFalse(copy.offersAddressEdit)
        assertTrue(copy.body.startsWith("This pairing is protected by your gateway's HTTPS certificate"))
        assertTrue(copy.body.contains("create a pairing code and scan it here."))
        assertTrue(copy.body.endsWith(REPAIR_DATA_LINE))
    }

    @Test
    fun everyOtherTrustModeOffersTheEditorBesideRepair() {
        for (mode in PairingTlsMode.entries.filter { it != PairingTlsMode.SYSTEM }) {
            val copy = gatewayRecoveryCopy(mode)
            assertTrue(mode.name, copy.offersAddressEdit)
            assertTrue(mode.name, copy.body.startsWith("If only the address changed, edit it and this phone keeps its pairing."))
            assertTrue(mode.name, copy.body.endsWith(REPAIR_DATA_LINE))
        }
    }

    @Test
    fun theDataLinePromisesOnlySettings() {
        assertEquals("If you pair with the same gateway, this phone keeps its settings.", REPAIR_DATA_LINE)
        assertTrue(REPAIR_CONFIRM_BODY.endsWith(REPAIR_DATA_LINE))
        assertEquals("Re-pair with gateway?", REPAIR_CONFIRM_TITLE)
    }
}
