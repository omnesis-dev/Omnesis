// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CaptureDomainTest {
    @Test
    fun a_pasted_address_or_host_becomes_its_hostname() {
        mapOf(
            "Example.com" to "example.com",
            "  .example.com " to "example.com",
            "https://www.example.com/a?b#c" to "www.example.com",
            "http://user@shop.example.org:8443/x" to "shop.example.org",
            "example.com." to "example.com",
            "192.0.2.7" to "192.0.2.7",
            "bücher.example" to "xn--bcher-kva.example",
        ).forEach { (typed, host) -> assertEquals(typed, host, captureDomain(typed)) }
    }

    @Test
    fun what_names_no_public_host_is_refused() {
        listOf("", "   ", "localhost", "intranet/page", "-bad.example", "a..example", "not a domain.example", "300.1.1.1")
            .forEach { assertNull(it, captureDomain(it)) }
    }
}
