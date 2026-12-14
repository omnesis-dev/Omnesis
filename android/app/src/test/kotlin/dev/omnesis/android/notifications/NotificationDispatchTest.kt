// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notifications

import dev.omnesis.android.transport.dto.ClaimedNotificationDelivery
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationDispatchTest {
    @Test
    fun pairing_reminders_open_pairing_requests_without_an_enrollment_code_or_authorization() {
        assertTrue(knownNotificationKind("device-pairing"))
        assertEquals(ClaimedPushAction("device-pairing", NotificationTarget.PairingRequests()), notificationAction(notification("device-pairing", "pairing", """{"kind":"device-pairing"}""")))
        // A notification for one request opens the list with that request first.
        val id = "00000000-0000-4000-8000-000000000951"
        assertEquals(
            ClaimedPushAction("device-pairing", NotificationTarget.PairingRequests(id)),
            notificationAction(notification("device-pairing", "pairing", """{"kind":"device-pairing","requestId":"$id"}""")),
        )
        assertEquals(
            ClaimedPushAction("device-pairing", NotificationTarget.PairingRequests(null)),
            notificationAction(notification("device-pairing", "pairing", """{"kind":"device-pairing","requestId":"../devices"}""")),
        )
        assertNull(notificationAction(notification("device-pairing", "untrusted-request")))
        assertTrue(knownNotificationKind("device-joined"))
        assertEquals(ClaimedPushAction("device-joined", NotificationTarget.Devices(null)), notificationAction(notification("device-joined", "any")))
        assertEquals(ClaimedPushAction("device-joined", NotificationTarget.Devices("device-a")), notificationAction(notification("device-joined", "any", """{"kind":"device-joined","deviceId":"device-a"}""")))
    }

    @Test
    fun tailscale_join_opens_the_waiting_requests() {
        assertTrue(knownNotificationKind("tailscale-join"))
        val expected = ClaimedPushAction("tailscale-join", NotificationTarget.TailscaleJoinRequests)
        assertEquals(expected, notificationAction(notification("tailscale-join", "tailscale-join", """{"kind":"tailscale-join"}""")))
        assertEquals(expected, notificationAction(notification("tailscale-join", "tailscale-join")))
        // A route that names another kind is not this notification's.
        assertNull(notificationAction(notification("tailscale-join", "tailscale-join", """{"kind":"device-joined"}""")))
    }

    @Test
    fun a_device_that_joined_through_tailscale_opens_devices() {
        assertTrue(knownNotificationKind("tailscale-joined"))
        assertEquals(
            ClaimedPushAction("tailscale-joined", NotificationTarget.Devices(null)),
            notificationAction(notification("tailscale-joined", "devices", """{"kind":"tailscale-joined"}""")),
        )
    }

    @Test
    fun content_free_wake_is_exact_and_contains_no_routing_data() {
        assertTrue(isContentFreeWake(mapOf("wake" to "1")))
        assertFalse(isContentFreeWake(mapOf("wake" to "1", "kind" to "conversation")))
        assertFalse(isContentFreeWake(mapOf("wake" to "0")))
    }

    @Test
    fun diagnostic_notification_opens_the_app_without_a_deep_link() {
        assertEquals(
            ClaimedPushAction("diagnostic", NotificationTarget.App),
            notificationAction(
                notification(
                    "diagnostic",
                    "app",
                    """{"kind":"diagnostic"}""",
                ),
            ),
        )
    }

    @Test
    fun all_typed_notification_routes_dispatch_locally() {
        val cases = listOf(
            notification(
                "agent-answer",
                "fallback",
                """{"kind":"agent-answer","conversationId":"conv_answer"}""",
            ) to
                ClaimedPushAction("agent-answer", NotificationTarget.AgentConversation("conv_answer")),
            notification(
                "conversation",
                "fallback",
                """{"kind":"conversation","conversationId":"conv_update"}""",
            ) to
                ClaimedPushAction("conversation", NotificationTarget.AgentConversation("conv_update")),
            notification(
                "watch",
                "fallback",
                """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:17"}""",
            ) to ClaimedPushAction(
                "watch",
                NotificationTarget.WatchFiring("watch_example", "watch_example:17"),
            ),
            notification(
                "needs-auth",
                "fictional:account",
                """{"kind":"needs-auth","sourceId":"fictional:account","providerId":"fictional"}""",
            ) to
                ClaimedPushAction("needs-auth", NotificationTarget.App),
            notification(
                "privacy-approval",
                "fallback",
                """{"kind":"privacy-approval","approvalId":"approval_example"}""",
            ) to
                ClaimedPushAction(
                    "privacy-approval",
                    NotificationTarget.PrivacyApproval("approval_example"),
                ),
            notification(
                "access-authorization",
                "access",
                """{"kind":"access-authorization"}""",
            ) to ClaimedPushAction(
                "access-authorization",
                NotificationTarget.AccessAuthorization,
            ),
        )

        cases.forEach { (notification, expected) ->
            assertEquals(expected, notificationAction(notification))
        }
    }

    @Test fun access_authorization_never_accepts_a_request_identifier_from_push() {
        assertNull(notificationAction(notification("access-authorization", "request_secret")))
        assertEquals(
            ClaimedPushAction("access-authorization", NotificationTarget.AccessAuthorization),
            notificationAction(notification("access-authorization", "access")),
        )
    }

    @Test
    fun typed_watch_route_preserves_the_exact_firing_destination() {
        val notification = notification("watch", "watch_fallback").copy(
            route = Json.parseToJsonElement(
                """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:17"}""",
            ).jsonObject,
        )

        assertEquals(
            ClaimedPushAction(
                "watch",
                NotificationTarget.WatchFiring("watch_example", "watch_example:17"),
            ),
            notificationAction(notification),
        )
    }

    @Test
    fun a_watch_route_without_a_firing_opens_the_watch() {
        val notification = notification("watch", "watch_fallback").copy(
            route = Json.parseToJsonElement(
                """{"kind":"watch","watchId":"watch_example"}""",
            ).jsonObject,
        )

        assertEquals(
            ClaimedPushAction("watch", NotificationTarget.WatchFiring("watch_example", null)),
            notificationAction(notification),
        )
    }

    @Test
    fun lease_retry_keeps_one_stable_local_notification_identity() {
        val firstLease = notification("conversation", "conv_example")
        val retryLease = firstLease.copy(id = "00000000-0000-4000-8000-000000000099")

        assertFalse(firstLease.id == retryLease.id)
        assertEquals(
            claimedNotificationIdentity(firstLease),
            claimedNotificationIdentity(retryLease),
        )
    }

    @Test
    fun mismatched_typed_route_cannot_override_the_flat_fallback() {
        val notification = notification("agent-answer", "conversation_fallback").copy(
            route = Json.parseToJsonElement(
                """{"kind":"conversation","conversationId":"conversation_wrong"}""",
            ).jsonObject,
        )

        assertEquals(
            ClaimedPushAction(
                "agent-answer",
                NotificationTarget.AgentConversation("conversation_fallback"),
            ),
            notificationAction(notification),
        )
    }

    @Test
    fun future_kinds_and_malformed_flat_targets_are_not_drawn() {
        assertNull(notificationAction(notification("future-kind", "example")))
        assertNull(notificationAction(notification("agent-answer", "bad/path")))
        assertNull(
            notificationAction(
                notification("conversation", "bad/path"),
            ),
        )
        // The Morning brief arrives as a conversation push; `brief` is not a kind this app routes.
        assertNull(notificationAction(notification("brief", "brief_example")))
        assertFalse(knownNotificationKind("brief"))
    }

    @Test
    fun a_watch_firing_the_agent_wrote_about_opens_that_conversation() {
        // The banner quotes the agent's opening sentence, so the thread holds
        // the account. It outranks the firing's ledger line, which this app has
        // no screen for anyway.
        assertEquals(
            ClaimedPushAction("watch", NotificationTarget.AgentConversation("conv_firing")),
            notificationAction(
                notification(
                    "watch",
                    "watch_example",
                    """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41",
                       "conversationId":"conv_firing"}""",
                ),
            ),
        )
    }

    @Test
    fun a_watch_firing_with_no_usable_conversation_falls_back_to_the_firing() {
        // A gateway that sends none, and one that sends a value this app will
        // not put in a nav route. Both keep the landing they already had.
        val routes = listOf(
            """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41"}""",
            """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41",
               "conversationId":"bad/path"}""",
        )
        routes.forEach { route ->
            assertEquals(
                ClaimedPushAction(
                    "watch",
                    NotificationTarget.WatchFiring("watch_example", "watch_example:41"),
                ),
                notificationAction(notification("watch", "watch_example", route)),
            )
        }
    }

    @Test
    fun a_watch_firing_reached_through_an_item_opens_its_document_at_that_item() {
        val route = """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41",
            "firingId":"firing-1","docId":"doc-workshop","itemId":"workshop:2026-03-14/w:5 🎉"}"""
        assertEquals(
            ClaimedPushAction("watch", NotificationTarget.DocumentItem("doc-workshop", "workshop:2026-03-14/w:5 🎉")),
            notificationAction(notification("watch", "watch_example", route)),
        )
    }

    @Test
    fun the_thread_the_agent_opened_outranks_the_item() {
        val route = """{"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41",
            "conversationId":"conv_firing","docId":"doc-workshop","itemId":"w:5"}"""
        assertEquals(
            ClaimedPushAction("watch", NotificationTarget.AgentConversation("conv_firing")),
            notificationAction(notification("watch", "watch_example", route)),
        )
    }

    @Test
    fun a_watch_firing_whose_item_reference_is_incomplete_or_unusable_opens_the_firing() {
        val firing = """"kind":"watch","watchId":"watch_example","firingKey":"watch_example:41""""
        val routes = listOf(
            """{$firing,"docId":"doc-workshop"}""",
            """{$firing,"itemId":"w:5"}""",
            """{$firing,"docId":"","itemId":"w:5"}""",
            """{$firing,"docId":"doc-workshop","itemId":""}""",
            """{$firing,"docId":"doc-workshop","itemId":{"id":"w:5"}}""",
            """{$firing,"docId":"doc\nworkshop","itemId":"w:5"}""",
            """{$firing,"docId":"doc-workshop","itemId":"w\u0000:5"}""",
            """{$firing,"docId":"${"d".repeat(257)}","itemId":"w:5"}""",
            """{$firing,"docId":"doc-workshop","itemId":"${"i".repeat(1025)}"}""",
        )
        routes.forEach { route ->
            assertEquals(
                route,
                ClaimedPushAction("watch", NotificationTarget.WatchFiring("watch_example", "watch_example:41")),
                notificationAction(notification("watch", "watch_example", route)),
            )
        }
        // The longest ids the gateway may send are accepted.
        assertEquals(
            NotificationTarget.DocumentItem("d".repeat(256), "i".repeat(1024)),
            documentItemTarget("d".repeat(256), "i".repeat(1024)),
        )
    }

    @Test
    fun malformed_typed_route_uses_the_safe_flat_fallback() {
        assertEquals(
            ClaimedPushAction("conversation", NotificationTarget.AgentConversation("conv_fallback")),
            notification("conversation", "conv_fallback", """{"kind":{"nested":true}}""")
                .let(::notificationAction),
        )
    }

    @Test
    fun relay_challenge_is_distinct_from_a_wake() {
        val challenge = mapOf("kind" to "relay-enrol-challenge", "nonce" to "nonce_fictional")
        assertEquals("nonce_fictional", relayChallengeNonce(challenge))
        assertFalse(isContentFreeWake(challenge))
        assertNull(relayChallengeNonce(mapOf("kind" to "relay-enrol-challenge", "nonce" to "")))
    }

    @Test
    fun watch_approvals_use_the_shared_route_and_unknown_kinds_fail_closed() {
        assertEquals(
            ClaimedPushAction("privacy-approval", NotificationTarget.PrivacyApproval("approval-watch", NotificationApprovalKind.WATCH)),
            notificationAction(notification("privacy-approval", "fallback", """{"kind":"privacy-approval","approvalId":"approval-watch","approvalKind":"watch"}""")),
        )
        listOf("\"future\"", "null", "{}", "1").forEach { kind ->
            assertNull(notificationAction(notification("privacy-approval", "approval-example", """{"kind":"privacy-approval","approvalId":"approval-example","approvalKind":$kind}""")))
        }
    }

    @Test
    fun unsupported_watch_pushes_cannot_turn_into_an_answer_approval() {
        assertNull(notificationAction(notification("watch-task", "id", """{"kind":"watch-task","watchId":"example"}""")))
        assertNull(notificationAction(notification("privacy-approval", "id", """{"kind":"privacy-approval","approvalKind":"task"}""")))
        assertEquals(
            ClaimedPushAction("watch", NotificationTarget.App),
            notificationAction(notification("watch", "legacy")),
        )
    }

    private fun notification(kind: String, targetId: String, route: String? = null) =
        ClaimedNotificationDelivery(
            id = "00000000-0000-4000-8000-000000000001",
            kind = kind,
            targetId = targetId,
            title = "Fictional notification",
            body = "Invented notification body.",
            collapseId = "$kind:$targetId",
            route = route?.let { Json.parseToJsonElement(it).jsonObject },
        )
}
