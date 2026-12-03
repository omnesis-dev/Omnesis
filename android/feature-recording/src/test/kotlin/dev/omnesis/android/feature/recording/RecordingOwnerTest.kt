// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class RecordingOwnerTest {
    private val device = "00000000-0000-4000-8000-000000000001"

    @Test fun canonicalOriginAndDeviceSurviveEquivalentSpelling() {
        val owner = recordingOwnerKey("https://gateway.example.org", device)
        assertNotNull(owner)
        assertEquals(owner, recordingOwnerKey("HTTPS://GATEWAY.EXAMPLE.ORG:443/", device.uppercase()))
        assertNotEquals(owner, recordingOwnerKey("https://other.example.org", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org:8443", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org", "00000000-0000-4000-8000-000000000002"))
    }

    @Test fun credentialsAndSelectedRoutesDoNotParticipateInTheKey() {
        // Only the persisted canonical pairing URL and device are inputs: a
        // token rotation or selecting another transport route changes neither.
        assertEquals(recordingOwnerKey("https://gateway.example.org/", device),
            recordingOwnerKey("https://gateway.example.org", device))
    }

    @Test fun invalidOriginsAndMissingDeviceHaveNoUploadAuthority() {
        for (origin in listOf("http://gateway.example.org", "https://user@gateway.example.org", "https://gateway.example.org/path", "https://gateway.example.org?x=1", "https://gateway.example.org#fragment")) {
            assertNull(recordingOwnerKey(origin, device))
        }
        assertNull(recordingOwnerKey("https://gateway.example.org", null))
        assertNull(recordingOwnerKey("https://gateway.example.org", "not-a-device"))
    }
}
