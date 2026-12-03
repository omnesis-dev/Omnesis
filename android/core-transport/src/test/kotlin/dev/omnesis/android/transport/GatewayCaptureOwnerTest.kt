// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import org.junit.Assert.assertEquals
import org.junit.Test

class GatewayCaptureOwnerTest {
    @Test fun persistedVersionOneOwnerRemainsStableAcrossAppUpgrades() {
        // This identity is stored with pending captures and wearable outboxes.
        // A format change needs an explicit migration, never silent regeneration.
        assertEquals(
            "capture-owner-v1:1ac1ee6958419d4e61bc622d148e42817999d4b56dd71e99f423e658ccfd4231",
            gatewayCaptureOwnerKey("https://gateway.example.org", "00000000-0000-4000-8000-000000000001"),
        )
    }
}
