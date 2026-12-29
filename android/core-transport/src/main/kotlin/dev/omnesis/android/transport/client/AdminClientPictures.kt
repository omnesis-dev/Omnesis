// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.ImageCaptionsConfigBody
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchAdmin
import dev.omnesis.android.transport.dto.OkResponse
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.Page
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResyncBody
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.patchJson
import dev.omnesis.android.transport.http.postEmpty
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.http.postJsonSegmentsDiscarding
import dev.omnesis.android.transport.memberResyncModes

// Describing the pictures the gateway keeps, and fetching the ones from before it kept any.

/** The model role that writes a description of each picture. */
const val IMAGE_CAPTIONER_ROLE = "image-captioner"

/** `GET /admin/image-captions`. */
suspend fun AdminClient.imageCaptions(): ImageCaptionsStatus = http.getPrivateJson(listOf("admin", "image-captions"))

/** `POST /admin/image-captions/redescribe` — write every description again. */
suspend fun AdminClient.redescribeImages(): ImageCaptionsStatus = http.postEmpty("admin/image-captions/redescribe")

/**
 * The same route for only the pictures the model could not describe. A gateway whose status does not
 * say [ImageCaptionsStatus.retriesFailed] ignores the query and describes every picture again.
 */
suspend fun AdminClient.retryFailedDescriptions(): ImageCaptionsStatus =
    http.postEmpty("admin/image-captions/redescribe", mapOf("only" to "failed"))

/** `PATCH /admin/config` — whether pictures from before a model was chosen are described too. */
suspend fun AdminClient.setDescribeExisting(describeExisting: Boolean) {
    http.patchJson<ImageCaptionsConfigBody, OkResponse>("admin/config", ImageCaptionsConfigBody(describeExisting))
}

/**
 * `PATCH /admin/config` — choose the model that describes pictures, together with whether it also
 * describes those from before. `POST /admin/models/activate` refuses this role, catalog models included.
 */
suspend fun AdminClient.describeImagesWith(assignment: String, describeExisting: Boolean) {
    http.patchJson<ImageCaptionsConfigBody, OkResponse>(
        "admin/config",
        ImageCaptionsConfigBody(describeExisting, mapOf(IMAGE_CAPTIONER_ROLE to assignment)),
    )
}

/** The sources whose older pictures can be fetched, from `GET /admin/image-search`; null on a gateway that cannot fetch them. */
suspend fun AdminClient.olderPictures(): List<OlderPictures>? =
    http.getPrivateJson<ImageSearchAdmin>(listOf("admin", "image-search")).olderPictures?.filter { it.sourceId.isNotBlank() }

/**
 * `POST /admin/sources/:id/resync` for one kind of content, always in place. An older gateway
 * ignores both fields and deletes, so the source is read again first and content it does not
 * advertise is not asked for.
 */
suspend fun AdminClient.resyncSourceContent(
    sourceId: String,
    content: ResyncContent,
    deviceId: String? = null,
): SourceResyncOutcome {
    val source = http.getPrivateJson<Page<SourceRecord>>(
        listOf("admin", "sources"),
        headers = mapOf("Cache-Control" to "no-cache, no-store"),
    ).items.singleOrNull { it.id == sourceId }
    val offered = source != null && content in source.contentsToResync() &&
        (deviceId == null || (source.hosts(deviceId) && ResyncMode.IN_PLACE in memberResyncModes(source)))
    if (!offered) throw ResyncNotOffered()
    val mode = ResyncMode.IN_PLACE.wire
    return accepted(SourceResyncOutcome(mode = mode, content = content.wire)) {
        http.postJsonSegments(listOf("admin", "sources", sourceId, "resync"), SourceResyncBody(mode, deviceId, content.wire))
    }
}

/** `POST /admin/sources/:id/content-passes/:content/cancel` — stop, keeping what it already brought. */
suspend fun AdminClient.cancelContentPass(sourceId: String, content: ResyncContent) =
    http.postJsonSegmentsDiscarding(
        listOf("admin", "sources", sourceId, "content-passes", content.wire, "cancel"),
        emptyMap<String, String>(),
    )
