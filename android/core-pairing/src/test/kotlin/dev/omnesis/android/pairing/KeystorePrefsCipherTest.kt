// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import java.security.InvalidKeyException
import java.security.ProviderException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test

class KeystorePrefsCipherTest {
    @Test fun open_rejects_a_token_with_no_structure() {
        assertThrows(PrefsCipherException::class.java) { KeystorePrefsCipher().open("garbage") }
    }

    @Test fun open_rejects_an_unknown_token_version() {
        assertThrows(PrefsCipherException::class.java) { KeystorePrefsCipher().open("v2:a:b") }
    }

    @Test fun open_rejects_a_token_with_malformed_base64() {
        assertThrows(PrefsCipherException::class.java) { KeystorePrefsCipher().open("v1:!!!notbase64:x") }
    }

    @Test fun open_rejects_a_token_with_extra_segments() {
        assertThrows(PrefsCipherException::class.java) { KeystorePrefsCipher().open("v1:a:b:c") }
    }

    /** A provider can return a key handle successfully even when no cipher can use it. */
    private object UnusableKey : SecretKey {
        override fun getAlgorithm() = "AES"
        override fun getFormat(): String? = null
        override fun getEncoded(): ByteArray? = null
    }

    private class Backend(
        override val strongBoxAvailable: Boolean = true,
        var stored: SecretKey? = null,
        val strongBoxKey: SecretKey = newKey(),
    ) : KeystorePrefsCipher.Backend {
        val generated = mutableListOf<Boolean>()
        var discarded = 0
        var generationFailure: Exception? = null
        var strongBoxFailure: Exception? = null

        override fun load() = stored

        override fun generate(strongBox: Boolean): SecretKey {
            generated += strongBox
            generationFailure?.let { throw it }
            if (strongBox) strongBoxFailure?.let { throw it }
            return (if (strongBox) strongBoxKey else newKey()).also { stored = it }
        }

        override fun discardNewKey() {
            discarded++
            stored = null
        }
    }

    @Test fun `new keys are usable across cipher instances without replacing the key`() {
        val backend = Backend()
        val first = KeystorePrefsCipher(backend)
        val sealed = first.seal("synthetic pairing credential")
        assertNotEquals("synthetic pairing credential", sealed)
        assertEquals("synthetic pairing credential", KeystorePrefsCipher(backend).open(sealed))
        assertEquals(listOf(true), backend.generated)
        assertEquals(0, backend.discarded)
    }

    @Test fun `StrongBox creation that succeeds with an unusable key falls back before storing credentials`() {
        val backend = Backend(strongBoxKey = UnusableKey)
        val cipher = KeystorePrefsCipher(backend)
        val sealed = cipher.seal("synthetic pairing credential")
        assertEquals("synthetic pairing credential", cipher.open(sealed))
        assertEquals(listOf(true, false), backend.generated)
        assertEquals(1, backend.discarded)
    }

    @Test fun `StrongBox absence during generation retains the ordinary Keystore fallback`() {
        val backend = Backend().apply { strongBoxFailure = ProviderException("unavailable") }
        val cipher = KeystorePrefsCipher(backend)
        assertEquals("synthetic", cipher.open(cipher.seal("synthetic")))
        assertEquals(listOf(true, false), backend.generated)
    }

    @Test fun `devices without StrongBox create an ordinary key`() {
        val backend = Backend(strongBoxAvailable = false)
        val cipher = KeystorePrefsCipher(backend)
        assertEquals("synthetic", cipher.open(cipher.seal("synthetic")))
        assertEquals(listOf(false), backend.generated)
        assertEquals(0, backend.discarded)
    }

    @Test fun `an existing unusable key is never deleted or silently replaced`() {
        val backend = Backend(stored = UnusableKey)
        assertThrows(InvalidKeyException::class.java) { KeystorePrefsCipher(backend).seal("synthetic") }
        assertSame(UnusableKey, backend.stored)
        assertEquals(emptyList<Boolean>(), backend.generated)
        assertEquals(0, backend.discarded)
    }

    @Test fun `failure of the ordinary Keystore is surfaced rather than storing plaintext`() {
        val failure = ProviderException("synthetic provider failure")
        val backend = Backend(strongBoxAvailable = false).apply { generationFailure = failure }
        assertSame(failure, assertThrows(ProviderException::class.java) {
            KeystorePrefsCipher(backend).seal("synthetic")
        })
    }

    @Test fun `concurrent first use shares one verified key and keeps both credentials readable`() {
        val backend = Backend(strongBoxKey = UnusableKey)
        val executor = Executors.newFixedThreadPool(2)
        val start = CountDownLatch(1)
        try {
            val results = (1..2).map { index ->
                executor.submit<String> {
                    start.await(5, TimeUnit.SECONDS)
                    KeystorePrefsCipher(backend).seal("synthetic-$index")
                }
            }
            start.countDown()
            results.forEachIndexed { index, result ->
                assertEquals("synthetic-${index + 1}", KeystorePrefsCipher(backend).open(result.get(5, TimeUnit.SECONDS)))
            }
            assertEquals(listOf(true, false), backend.generated)
            assertEquals(1, backend.discarded)
        } finally {
            executor.shutdownNow()
        }
    }

    private companion object {
        fun newKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    }
}
