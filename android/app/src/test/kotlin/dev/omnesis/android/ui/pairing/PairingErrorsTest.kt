// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.pairing

import dev.omnesis.android.pairing.PairingPayloadException
import dev.omnesis.android.pairing.PairingOperationException
import dev.omnesis.android.pairing.PairingStage
import java.security.KeyStoreException
import java.security.InvalidKeyException
import dev.omnesis.android.transport.GatewayException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** How each way a pairing attempt fails reads on the pairing screen. */
class PairingErrorsTest {
    private val host = "gateway.example.org:7600"

    @Test
    fun `a spent or expired pairing code asks for a new one`() {
        val error = GatewayException.ServerError(400, "invalid or expired pairing code", "BAD_REQUEST")
        assertEquals(PAIRING_CODE_USED_MESSAGE, pairingErrorMessage(error, host))
    }

    @Test
    fun `a certificate the phone cannot verify names the address mismatch`() {
        val pinMismatch = SSLHandshakeException("handshake failed").apply {
            initCause(CertificateException("certificate fingerprint mismatch"))
        }
        listOf(
            GatewayException.Network(SSLPeerUnverifiedException("Hostname gateway.example.org not verified")),
            GatewayException.Network(pinMismatch),
        ).forEach { error ->
            assertEquals(PAIRING_CERTIFICATE_MESSAGE, pairingErrorMessage(error, host))
        }
    }

    @Test
    fun `an unreachable gateway names its host`() {
        val expected = "Couldn't reach your gateway at $host. Check its power and this phone's connection. If it works only at home, connect both devices to Tailscale and pair using the gateway's Tailscale hostname."
        listOf(
            GatewayException.Network(UnknownHostException("gateway.example.org")),
            GatewayException.Network(ConnectException("Failed to connect to gateway.example.org/192.0.2.10:7600")),
            GatewayException.Network(SocketTimeoutException("timeout")),
        ).forEach { error ->
            assertEquals(expected, pairingErrorMessage(error, host))
        }
    }

    @Test
    fun `an unreachable gateway without a known host still reads as a sentence`() {
        assertEquals(
            "Couldn't reach your gateway. Check its power and this phone's connection. If it works only at home, connect both devices to Tailscale and pair using the gateway's Tailscale hostname.",
            pairingErrorMessage(GatewayException.Network(UnknownHostException("gateway.example.org")), gatewayHost = null),
        )
    }

    @Test
    fun `an unrecognized gateway error carries a safe HTTP reference`() {
        assertEquals(
            "The pairing service is temporarily unavailable (HTTP 500). Try again in a few minutes. Reference: PAIR-UNKNOWN-HTTP-500.",
            pairingErrorMessage(GatewayException.ServerError(500, "the gateway is shutting down"), host),
        )
    }

    @Test
    fun `a pairing payload the phone rejects carries its reason`() {
        assertEquals(
            "Pairing didn't finish: pairing URL must use https.",
            pairingErrorMessage(PairingPayloadException("pairing URL must use https"), gatewayHost = null),
        )
    }

    @Test
    fun `an error with nothing readable never shows a raw description`() {
        listOf(
            IllegalStateException("kotlin.IllegalStateException: pairing persisted but could not be read back"),
            GatewayException.Network(IOException("unexpected end of stream")),
        ).forEach { error ->
            val message = pairingErrorMessage(error, host)
            assertEquals("$PAIRING_FAILED_MESSAGE Reference: ${pairingDiagnosticReference(error)}.", message)
            assertFalse(message.contains("Exception"))
        }
    }

    @Test
    fun `a TLS failure that is not about the certificate reads as unreachable`() {
        val reset = GatewayException.Network(SSLException("Connection reset by peer"))
        assertEquals(
            "Couldn't reach your gateway at gateway.example.org. Check its power and this phone's connection. If it works only at home, connect both devices to Tailscale and pair using the gateway's Tailscale hostname.",
            pairingErrorMessage(reset, "gateway.example.org"),
        )
    }

    @Test
    fun `an unreachable Tailscale address from a marked code is the Tailscale state`() {
        listOf(
            GatewayException.Network(UnknownHostException("maya-gateway.tail1234.ts.net")),
            GatewayException.Network(ConnectException("Failed to connect")),
            GatewayException.Network(SocketTimeoutException("timeout")),
            GatewayException.Network(SSLException("Connection reset by peer")),
        ).forEach { error ->
            assertEquals(PairingFailure.TailnetUnreachable, pairingFailure(error, host, tailnet = true))
        }
    }

    @Test
    fun `without the marker an unreachable gateway keeps its sentence`() {
        val error = GatewayException.Network(ConnectException("Failed to connect"))
        assertEquals(
            PairingFailure.Message(pairingErrorMessage(error, host)),
            pairingFailure(error, host, tailnet = false),
        )
    }

    @Test
    fun `a marked code that fails another way keeps that way's sentence`() {
        val certificate = GatewayException.Network(SSLPeerUnverifiedException("Hostname not verified"))
        assertEquals(PairingFailure.Message(PAIRING_CERTIFICATE_MESSAGE), pairingFailure(certificate, host, tailnet = true))
        val spent = GatewayException.ServerError(400, "invalid or expired pairing code", "BAD_REQUEST")
        assertEquals(PairingFailure.Message(PAIRING_CODE_USED_MESSAGE), pairingFailure(spent, host, tailnet = true))
        val other = GatewayException.ServerError(500, "the gateway is shutting down")
        assertEquals(
            PairingFailure.Message("The pairing service is temporarily unavailable (HTTP 500). Try again in a few minutes. Reference: PAIR-UNKNOWN-HTTP-500."),
            pairingFailure(other, host, tailnet = true),
        )
    }
    @Test
    fun `wrapped known errors keep their established messages and Tailscale state`() {
        val spent = PairingOperationException(PairingStage.EXCHANGE, GatewayException.ServerError(400, "invalid or expired pairing code"))
        assertEquals(PAIRING_CODE_USED_MESSAGE, pairingErrorMessage(spent, host))
        val certificate = PairingOperationException(PairingStage.EXCHANGE, SSLPeerUnverifiedException("synthetic mismatch"))
        assertEquals(PAIRING_CERTIFICATE_MESSAGE, pairingErrorMessage(certificate, host))
        val offline = PairingOperationException(PairingStage.EXCHANGE, UnknownHostException("synthetic private host"))
        assertEquals(PairingFailure.TailnetUnreachable, pairingFailure(offline, host, tailnet = true))
        assertEquals(pairingErrorMessage(offline.cause!!, host), pairingErrorMessage(offline, host))
    }

    @Test
    fun `safe references distinguish HTTP storage response and activation failures`() {
        val failures = listOf(
            PairingOperationException(PairingStage.PREPARE_DEVICE, KeyStoreException("synthetic secret")) to "PAIR-PREPARE-STORAGE",
            PairingOperationException(PairingStage.PREPARE_DEVICE, InvalidKeyException("synthetic secret")) to "PAIR-PREPARE-STORAGE",
            PairingOperationException(PairingStage.EXCHANGE, GatewayException.Unauthorized()) to "PAIR-EXCHANGE-HTTP-401",
            PairingOperationException(PairingStage.EXCHANGE, GatewayException.Forbidden("synthetic secret")) to "PAIR-EXCHANGE-HTTP-403",
            PairingOperationException(PairingStage.EXCHANGE, GatewayException.NotFound("synthetic secret")) to "PAIR-EXCHANGE-HTTP-404",
            PairingOperationException(PairingStage.EXCHANGE, GatewayException.Decoding("synthetic secret")) to "PAIR-EXCHANGE-RESPONSE",
            PairingOperationException(PairingStage.EXCHANGE, GatewayException.Network(IOException("synthetic secret"))) to "PAIR-EXCHANGE-NETWORK",
            PairingOperationException(PairingStage.SAVE_CREDENTIALS, IllegalStateException("synthetic secret")) to "PAIR-SAVE-STORAGE",
            PairingOperationException(PairingStage.ACTIVATE_SESSION, IllegalStateException("synthetic secret")) to "PAIR-ACTIVATE-OTHER",
        )
        for ((failure, reference) in failures) {
            assertEquals(reference, pairingDiagnosticReference(failure))
            val screen = pairingErrorMessage(failure, host)
            org.junit.Assert.assertTrue(screen.contains("Reference: $reference."))
            assertFalse(screen.contains("synthetic secret"))
            assertFalse(pairingDiagnosticLog(failure).contains("synthetic secret"))
        }
    }

    @Test
    fun `HTTP outages rate limits and other rejections identify the next action`() {
        val cases = listOf(
            503 to "The pairing service is temporarily unavailable (HTTP 503). Try again in a few minutes.",
            502 to "The pairing service is temporarily unavailable (HTTP 502). Try again in a few minutes.",
            429 to "Too many pairing attempts (HTTP 429). Wait a minute and try again.",
            400 to "The pairing service rejected the request (HTTP 400). Check the gateway address and pairing code, then try again.",
            409 to "The pairing service rejected the request (HTTP 409). Check the gateway address and pairing code, then try again.",
        )
        for ((status, copy) in cases) {
            val failure = PairingOperationException(PairingStage.EXCHANGE, GatewayException.ServerError(status, "<html>synthetic proxy response</html>"))
            assertEquals("$copy Reference: PAIR-EXCHANGE-HTTP-$status.", pairingErrorMessage(failure, host))
        }
    }

    @Test
    fun `remote bodies and exception details never enter fallback copy or log metadata`() {
        val secret = "https://private.example.org?token=synthetic-secret"
        val failures = listOf(
            GatewayException.ServerError(500, secret),
            GatewayException.ServerError(503, "<html>$secret</html>"),
            GatewayException.Forbidden(secret),
            GatewayException.Decoding(secret, IllegalArgumentException(secret)),
            IllegalStateException(secret),
        )
        for (failure in failures) {
            assertFalse(pairingErrorMessage(failure, host).contains(secret))
            assertFalse(pairingDiagnosticLog(failure).contains(secret))
        }
    }

}
