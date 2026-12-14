// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notifications

import dev.omnesis.android.transport.dto.ClaimedNotificationDelivery
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

enum class NotificationApprovalKind(val wireValue: String) {
    ANSWER("answer"), WATCH("watch");

    companion object {
        fun fromWire(value: String?): NotificationApprovalKind? =
            if (value == null) ANSWER else entries.firstOrNull { it.wireValue == value }
    }
}

internal sealed interface NotificationTarget {
    data class AgentConversation(val conversationId: String) : NotificationTarget
    data class PrivacyApproval(val approvalId: String, val approvalKind: NotificationApprovalKind = NotificationApprovalKind.ANSWER) : NotificationTarget
    data object AccessAuthorization : NotificationTarget
    /** A watch, opened at one firing when [firingKey] names it, else as a whole. */
    data class WatchFiring(val watchId: String, val firingKey: String?) : NotificationTarget
    /** A document, opened at the item a watch firing was reached through. */
    data class DocumentItem(val documentId: String, val itemId: String) : NotificationTarget
    data class SourcePermission(val sourceId: String) : NotificationTarget
    data class RemoteSourcePermission(
        val sourceId: String,
        val deviceId: String,
        val sourceName: String?,
        val deviceName: String?,
    ) : NotificationTarget
    /** The Devices screen, on the device a notification names when that device is listed. */
    data class Devices(val deviceId: String?) : NotificationTarget
    /**
     * The devices waiting for the owner's OK. A notification for one request names it, so the
     * list opens with that request first; the list itself still comes from the gateway.
     */
    data class PairingRequests(val requestId: String? = null) : NotificationTarget
    /** The devices on the owner's Tailscale network that wait to join the gateway. */
    data object TailscaleJoinRequests : NotificationTarget
    data object App : NotificationTarget
}

internal data class ClaimedPushAction(
    val kind: String,
    val target: NotificationTarget,
)

/** Stable OS identity: a new lease for the same collapsed item replaces it. */
internal fun claimedNotificationIdentity(notification: ClaimedNotificationDelivery): String =
    notification.collapseId

internal enum class NotificationRenderOutcome(val shouldConfirm: Boolean) {
    Rendered(true),
    DeferredNotificationsDisabled(false),
    RejectedInvalid(true),
    DeferredUnknownKind(false),
}

/**
 * The kinds this app routes. Only a gateway with its own Tailscale device sends the Tailscale
 * kinds, and the pairing kinds come from devices that sign in with the Omnesis account; each
 * reaches only an app that said it can route them.
 */
internal fun knownNotificationKind(kind: String): Boolean = kind in setOf(
    "diagnostic", "agent-answer", "conversation", "watch", "needs-auth", "privacy-approval",
    "source-permission",
    "access-authorization",
    "device-pairing",
    "device-joined",
    "tailscale-join",
    "tailscale-joined",
)

/** Strict local routing for shared notification kinds. Unknown/malformed content is ignored. */
internal fun notificationAction(
    notification: ClaimedNotificationDelivery,
    localDeviceId: String? = null,
): ClaimedPushAction? {
    val route = notification.route?.takeIf {
        it.string("kind") == notification.kind
    }
    return when (notification.kind) {
        "diagnostic" -> ClaimedPushAction(notification.kind, NotificationTarget.App)
        "device-pairing" -> if (notification.targetId == "pairing") {
            ClaimedPushAction(
                notification.kind,
                NotificationTarget.PairingRequests(route?.string("requestId")?.takeIf(::validNotificationId)),
            )
        } else null
        "device-joined", "tailscale-joined" -> ClaimedPushAction(
            notification.kind,
            NotificationTarget.Devices(route?.string("deviceId")?.takeIf(::validOpaqueTarget)),
        )
        // Content-free: the waiting requests are read from the gateway by an administrator.
        "tailscale-join" -> if (notification.route == null || route != null) {
            ClaimedPushAction(notification.kind, NotificationTarget.TailscaleJoinRequests)
        } else null
        "agent-answer", "conversation" ->
            (route?.string("conversationId") ?: notification.targetId)
                .takeIf(::validNotificationId)?.let {
                ClaimedPushAction(notification.kind, NotificationTarget.AgentConversation(it))
            }
        "watch" -> {
            val watchId = route?.string("watchId")
            val firingKey = route?.string("firingKey")
            // A firing the agent opened a thread about lands in the thread,
            // whose opening sentence this banner is quoting. It outranks the
            // ledger line: the thread holds the account, and this app has no
            // watch ledger to show anyway.
            val conversationId = route?.string("conversationId")?.takeIf(::validNotificationId)
            // A firing reached through one item, with no thread to open, lands
            // on that item in its document. A gateway that names no item, or
            // names only half of the pair, keeps the landing on the watch.
            val item = route?.let { documentItemTarget(it.string("docId"), it.string("itemId")) }
            if (conversationId != null) {
                ClaimedPushAction(
                    notification.kind,
                    NotificationTarget.AgentConversation(conversationId),
                )
            } else if (item != null) {
                ClaimedPushAction(notification.kind, item)
            } else if (watchId != null && validNotificationId(watchId) &&
                (firingKey == null || validOpaqueTarget(firingKey))
            ) {
                // A notification about the watch itself, such as one that has
                // nowhere to deliver its firings, names no firing.
                ClaimedPushAction(
                    notification.kind,
                    NotificationTarget.WatchFiring(watchId, firingKey),
                )
            } else {
                notification.targetId.takeIf(::validNotificationId)?.let {
                    ClaimedPushAction(notification.kind, NotificationTarget.App)
                }
            }
        }
        // A needs-auth target is a source identity rather than a navigation
        // path segment. Source ids legitimately contain separators such as
        // `:` and `@`; keep it bounded and printable without applying the
        // stricter deep-link identifier grammar.
        "needs-auth" -> notification.targetId.takeIf(::validOpaqueTarget)?.let {
            ClaimedPushAction(notification.kind, NotificationTarget.App)
        }
        "source-permission" -> notification.targetId.takeIf(::validOpaqueTarget)?.let {
            val affectedDeviceId = notification.affectedDeviceId
            if (affectedDeviceId != null && !validOpaqueTarget(affectedDeviceId)) return null
            val isRemote = affectedDeviceId != null && affectedDeviceId != localDeviceId
            ClaimedPushAction(
                notification.kind,
                if (isRemote) {
                    NotificationTarget.RemoteSourcePermission(
                        sourceId = it,
                        deviceId = affectedDeviceId,
                        sourceName = notification.sourceName,
                        deviceName = notification.affectedDeviceName,
                    )
                } else {
                    NotificationTarget.SourcePermission(it)
                },
            )
        }
        "privacy-approval" -> {
            if (notification.route != null && route == null) return null
            if (route?.containsKey("approvalKind") == true && route.string("approvalKind") == null) return null
            val approvalKind = NotificationApprovalKind.fromWire(route?.string("approvalKind")) ?: return null
            (route?.string("approvalId") ?: notification.targetId)
                .takeIf(::validNotificationId)?.let {
                    ClaimedPushAction(notification.kind, NotificationTarget.PrivacyApproval(it, approvalKind))
                }
        }
        "access-authorization" -> if (
            notification.targetId == "access" &&
            (route == null || route.string("kind") == "access-authorization")
        ) {
            ClaimedPushAction(notification.kind, NotificationTarget.AccessAuthorization)
        } else {
            null
        }
        else -> null
    }
}

private fun JsonObject.string(key: String): String? =
    (get(key) as? JsonPrimitive)?.contentOrNull

/** The longest document id and item id a watch notification names; mirrors `packages/core/src/push/message.ts`. */
private const val WATCH_DOCUMENT_ID_MAX = 256
private const val WATCH_ITEM_ID_MAX = 1024

/** The document and item a launch names, when both are present, bounded and printable. */
internal fun documentItemTarget(documentId: String?, itemId: String?): NotificationTarget.DocumentItem? {
    if (documentId == null || itemId == null) return null
    if (documentId.length !in 1..WATCH_DOCUMENT_ID_MAX || itemId.length !in 1..WATCH_ITEM_ID_MAX) return null
    if (documentId.any(Char::isISOControl) || itemId.any(Char::isISOControl)) return null
    return NotificationTarget.DocumentItem(documentId, itemId)
}

private fun validOpaqueTarget(value: String): Boolean =
    value.length in 1..512 && value.none(Char::isISOControl)

internal fun isContentFreeWake(data: Map<String, String>): Boolean = data == mapOf("wake" to "1")

internal fun relayChallengeNonce(data: Map<String, String>): String? =
    if (data["kind"] == "relay-enrol-challenge") {
        data["nonce"]?.takeIf { it.isNotBlank() && it.length <= 4096 }
    } else null
