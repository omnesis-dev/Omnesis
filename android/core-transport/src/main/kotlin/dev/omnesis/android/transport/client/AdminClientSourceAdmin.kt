// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.ExcludeDomainBody
import dev.omnesis.android.transport.dto.ExcludeDomainResult
import dev.omnesis.android.transport.dto.FleetUpdateBody
import dev.omnesis.android.transport.dto.FleetUpdateResponse
import dev.omnesis.android.transport.dto.FleetUpdateTarget
import dev.omnesis.android.transport.dto.HistoryImportBody
import dev.omnesis.android.transport.dto.HistoryImportStarted
import dev.omnesis.android.transport.dto.Page
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResyncBody
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.dto.SourceWaitingBody
import dev.omnesis.android.transport.dto.SourceWaitingDecision
import dev.omnesis.android.transport.dto.SourceWatermark
import dev.omnesis.android.transport.dto.WebCapturePolicy
import dev.omnesis.android.transport.dto.WebCaptureScreenshotsBody
import dev.omnesis.android.transport.http.deleteJson
import dev.omnesis.android.transport.http.deleteJsonSegments
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.getJson
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.postJson
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.http.postJsonSegmentsDiscarding
import dev.omnesis.android.transport.http.putJson
import dev.omnesis.android.transport.memberResyncModes
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// Managing a source that already exists, and the devices paired with the gateway.

/**
 * `POST /admin/sources/:id/resync` for one device of a shared source. An older gateway ignores
 * the mode and deletes, so the source is read again first and an unconfirmed mode is not sent.
 */
suspend fun AdminClient.resyncSourceMember(sourceId: String, deviceId: String, mode: ResyncMode): SourceResyncOutcome {
    val source = http.getPrivateJson<Page<SourceRecord>>(
        listOf("admin", "sources"),
        headers = mapOf("Cache-Control" to "no-cache, no-store"),
    ).items.singleOrNull { it.id == sourceId }
    if (source == null || !source.hosts(deviceId) || mode !in memberResyncModes(source)) throw ResyncNotOffered()
    return accepted(SourceResyncOutcome(mode = mode.wire)) {
        http.postJsonSegments(listOf("admin", "sources", sourceId, "resync"), SourceResyncBody(mode.wire, deviceId))
    }
}

/** `POST /admin/sources/:id/devices/:deviceId/waiting` — whether Omnesis waits for a device that stopped reporting. */
suspend fun AdminClient.decideWaiting(sourceId: String, deviceId: String, decision: SourceWaitingDecision) =
    http.postJsonSegmentsDiscarding(
        listOf("admin", "sources", sourceId, "devices", deviceId, "waiting"),
        SourceWaitingBody(decision.wire),
    )

/** `GET /admin/watermarks` — the source's coverage, or null before a sync recorded any. */
suspend fun AdminClient.sourceWatermark(sourceId: String): SourceWatermark? =
    http.getJson<Page<SourceWatermark>>("admin/watermarks", mapOf("sourceId" to sourceId)).items.firstOrNull()

/** `POST /admin/sources/:id/import-history` — start the source's one-time import on the device that runs it. */
suspend fun AdminClient.startHistoryImport(sourceId: String, values: Map<String, String>): HistoryImportStarted =
    http.postJsonSegments(listOf("admin", "sources", sourceId, "import-history"), HistoryImportBody(values))

/** `POST /admin/sources/:id/import-history/cancel`. */
suspend fun AdminClient.cancelHistoryImport(sourceId: String, flowId: String) =
    http.postJsonSegmentsDiscarding(
        listOf("admin", "sources", sourceId, "import-history", "cancel"),
        emptyMap<String, String>(),
        query = mapOf("flowId" to flowId),
    )

/** `GET /web-capture-policy`. */
suspend fun AdminClient.webCapturePolicy(): WebCapturePolicy = http.getPrivateJson(listOf("web-capture-policy"))

/** Pause capture in every paired browser until [until] (Unix ms), or until resumed when null. */
suspend fun AdminClient.pauseWebCapture(until: Long?): WebCapturePolicy =
    // An open-ended pause is an explicit null, which a serializable body would drop.
    http.putJson("web-capture-policy/pause", JsonObject(mapOf("until" to (until?.let(::JsonPrimitive) ?: JsonNull))))

suspend fun AdminClient.resumeWebCapture(): WebCapturePolicy = http.deleteJson("web-capture-policy/pause")

/** Stop capturing [domain] and its subdomains; [purge] also deletes the pages already captured from it. */
suspend fun AdminClient.excludeWebDomain(domain: String, purge: Boolean): ExcludeDomainResult =
    http.postJson("web-capture-policy/excluded-domains", ExcludeDomainBody(domain, purge))

suspend fun AdminClient.includeWebDomain(domain: String): WebCapturePolicy =
    http.deleteJsonSegments(listOf("web-capture-policy", "excluded-domains", domain))

/** Only on a gateway whose policy carries `screenshots`. */
suspend fun AdminClient.setWebScreenshots(enabled: Boolean): WebCapturePolicy =
    http.putJson("web-capture-policy/screenshots", WebCaptureScreenshotsBody(enabled))

/** `GET /admin/fleet/target` — the version a commanded device is told to reach. */
suspend fun AdminClient.fleetUpdateTarget(): FleetUpdateTarget = http.getPrivateJson(listOf("admin", "fleet", "target"))

/** `POST /admin/fleet/update` — ask these devices to update themselves. */
suspend fun AdminClient.requestFleetUpdate(deviceIds: List<String>): FleetUpdateResponse =
    http.postJson("admin/fleet/update", FleetUpdateBody(deviceIds))

/**
 * `DELETE /admin/devices/:id` bound to the revocation impact the owner reviewed: 409
 * `DEVICE_REVOCATION_IMPACT_CHANGED` when it moved since.
 */
suspend fun AdminClient.revokeReviewedDevice(deviceId: String, impactFingerprint: String?) =
    if (impactFingerprint == null) {
        revokeDevice(deviceId)
    } else {
        http.deleteSegments(listOf("admin", "devices", deviceId), mapOf("impactFingerprint" to impactFingerprint))
    }

/** `DELETE /admin/devices/:id/push-relay-consent` — its notifications stop going through the relay. */
suspend fun AdminClient.withdrawRelayPushConsent(deviceId: String) =
    http.deleteSegments(listOf("admin", "devices", deviceId, "push-relay-consent"))

/** `DELETE /admin/cloud-relay/trusted-sign-ins/:id` — devices signing in with it wait for approval again. */
suspend fun AdminClient.stopTrustingSignIn(signInId: String) =
    http.deleteSegments(listOf("admin", "cloud-relay", "trusted-sign-ins", signInId))
