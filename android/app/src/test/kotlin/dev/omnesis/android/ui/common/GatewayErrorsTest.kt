// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import dev.omnesis.android.transport.GatewayException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.cert.CertificateException

/**
 * Locks in the transport-throwable → [GatewayErrorKind] mapping and the copy each kind
 * renders. Mirrors the iOS `GatewayErrorViewTests`. The load-bearing case is the first-run
 * "no model assigned to the agent capability" 503, which must land on the friendly
 * [GatewayErrorKind.AgentNotConfigured] (sparkles/accent) rather than the warning-triangle
 * [GatewayErrorKind.Server] bucket.
 */
class GatewayErrorsTest {

    @Test
    fun `a page that another try would not change names its reason`() {
        assertEquals(PageUnavailable.PersonGone, PageUnavailable.readingPerson(GatewayException.NotFound()))
        assertEquals(null, PageUnavailable.readingPerson(GatewayException.Forbidden()))
        assertEquals(PageUnavailable.DocumentGone, PageUnavailable.readingDocumentAccess(GatewayException.NotFound()))
        assertEquals(PageUnavailable.OwnerOnly, PageUnavailable.readingDocumentAccess(GatewayException.Forbidden()))
        assertEquals(null, PageUnavailable.readingDocumentAccess(GatewayException.ServerError(500, "")))
    }

    @Test
    fun `no model assigned 503 classifies as agent not configured`() {
        val bodies = listOf(
            "Agent disabled. Set inference.assignments.agent in omnesis.json (e.g. \"anthropic/claude-sonnet-4-6\") to enable it.",
            "Agent disabled. Set inference.assignments.agent in omnesis.json to enable it.",
            "Agent unresolved: Unknown backend \"studio\" in assignment \"studio/small\"",
            "Agent harness disabled. Set agent.backend to \"anthropic\" in omnesis.json.",
            "Anthropic API key not configured. Set it from the portal's Settings → Models tab.",
            "Replay backend selected but no fixture configured.",
        )
        for (body in bodies) {
            assertEquals(
                "Expected AgentNotConfigured for body: $body",
                GatewayErrorKind.AgentNotConfigured,
                gatewayErrorKind(GatewayException.ServerError(503, body)),
            )
        }
    }

    @Test
    fun `non-agent 503 stays a server error`() {
        val kind = gatewayErrorKind(GatewayException.ServerError(503, "Service temporarily unavailable."))
        assertEquals(GatewayErrorKind.Server(503, "Service temporarily unavailable."), kind)
    }

    @Test
    fun `500 with agent body is not misclassified`() {
        // Only 503s are a config state — a 500 with the same text is a genuine fault.
        val kind = gatewayErrorKind(GatewayException.ServerError(500, "Agent disabled. Set inference.assignments.agent in omnesis.json."))
        assertEquals(GatewayErrorKind.Server(500, "Agent disabled. Set inference.assignments.agent in omnesis.json."), kind)
    }

    @Test
    fun `network folds to unreachable`() {
        assertEquals(GatewayErrorKind.Unreachable, gatewayErrorKind(GatewayException.Network(Exception("offline"))))
    }

    @Test
    fun `certificate failure gets certificate guidance while Ask transport failure gets tailnet guidance`() {
        val certificate = GatewayException.Network(CertificateException("mismatch"))
        assertEquals(GatewayErrorKind.Certificate, gatewayErrorKind(certificate))
        assertTrue(classifyGatewayError(certificate).contains("certificate"))
        assertTrue(classifyGatewayError(GatewayException.Network(Exception("offline"))).contains("Tailscale hostname"))
    }

    @Test
    fun `agent-not-configured title and copy point at Models, not settings or portal`() {
        val kind = GatewayErrorKind.AgentNotConfigured
        assertEquals("Set up your agent", kind.title())
        val detail = kind.detail("start the agent")
        assertTrue(detail.contains("Models"))
        assertFalse(detail.lowercase().contains("portal"))
        assertFalse(detail.lowercase().contains("settings"))
    }

    @Test
    fun `agent-not-configured wears a friendly icon, not the server warning`() {
        assertNotEquals(
            GatewayErrorKind.AgentNotConfigured.icon,
            GatewayErrorKind.Server(503, "").icon,
        )
    }

    /**
     * Defect 6.2: a phone that joined by signing in is asked to step up once a passkey is confirmed.
     * On main the approval sheet said "Gateway error" for the 428 and "Permission denied" (with a
     * re-pair hint) for the security lock's 403. Both now say what to do.
     */
    @Test
    fun `step-up refusals say what to do instead of a generic error`() {
        val required = GatewayException.ServerError(428, "Confirm this action with your passkey on the gateway's own page first.", "STEP_UP_REQUIRED")
        assertEquals(GatewayErrorKind.StepUp(StepUpRefusal.REQUIRED), gatewayErrorKind(required))
        assertEquals("Confirm it's you", gatewayErrorKind(required).title())
        assertEquals("This change needs your fingerprint on your gateway's page.", gatewayErrorKind(required).detail("approve devices"))
        assertEquals("Open your gateway's page", StepUpRefusal.REQUIRED.action)
        val locked = GatewayException.Forbidden("This action needs your passkey.", "STEP_UP_UNAVAILABLE")
        assertEquals("Security lock is on", gatewayErrorKind(locked).title())
        assertEquals("This change can only be made on the computer running Omnesis right now.", gatewayErrorKind(locked).detail("approve devices"))
        assertEquals(null, StepUpRefusal.UNAVAILABLE.action)
        assertEquals("Confirm it's you. This change needs your fingerprint on your gateway's page.", classifyGatewayError(required))
        // Any other 403 or 428 stays what it was.
        assertEquals(GatewayErrorKind.Forbidden, gatewayErrorKind(GatewayException.Forbidden("Forbidden", "FORBIDDEN")))
        assertEquals(GatewayErrorKind.Server(428, "x"), gatewayErrorKind(GatewayException.ServerError(428, "x", "OTHER")))
    }
}
