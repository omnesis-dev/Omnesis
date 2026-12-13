// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Test

/** `GET /admin/cloud-relay`'s `signup`: only the gateway's two shapes restrict account creation. */
class CloudRelaySignupDecodeTest {
    private fun access(signup: String?): RelaySignupAccess {
        val field = signup?.let { ""","signup":$it""" } ?: ""
        return relaySignupAccess(OmnesisJson.decodeFromString<CloudRelayStatus>("""{"enabled":false,"serviceConfigured":true$field}"""))
    }

    @Test fun `invite-only and closed are read as the gateway sends them`() {
        assertEquals(RelaySignupAccess.InviteOnly, access("""{"inviteOnly":true}"""))
        assertEquals(RelaySignupAccess.Closed, access("""{"closed":true}"""))
    }

    @Test fun `absent, null, malformed or unknown reads as open and the rest of the status still decodes`() {
        for (signup in listOf(null, "null", "{}", "\"closed\"", "true", "[]", """{"closed":"true"}""", """{"inviteOnly":1}""", """{"waitlist":true}""")) {
            assertEquals("signup $signup", RelaySignupAccess.Open, access(signup))
        }
        val status = OmnesisJson.decodeFromString<CloudRelayStatus>("""{"enabled":true,"hostname":"g-1.relay.example.com","signup":"closed"}""")
        assertEquals("g-1.relay.example.com", status.hostname)
    }

    @Test fun `closed outranks invite-only when a gateway sends both`() {
        assertEquals(RelaySignupAccess.Closed, access("""{"inviteOnly":true,"closed":true}"""))
    }
}
