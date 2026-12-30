// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.DeletedCopies
import dev.omnesis.android.transport.dto.ImageCaptionsConfigBody
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchAdmin
import dev.omnesis.android.transport.dto.OkResponse
import dev.omnesis.android.transport.dto.Page
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResyncBody
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.http.deleteJson
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.patchJson
import dev.omnesis.android.transport.http.postEmpty
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.http.postJsonSegmentsDiscarding
import dev.omnesis.android.transport.memberResyncModes

// Searching and describing the pictures the gateway keeps, and fetching the ones from before it kept any.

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

/** `GET /admin/image-search`, without entries that name no source. A gateway with Image Understanding off has no such route. */
suspend fun AdminClient.imageSearch(): ImageSearchAdmin =
    http.getPrivateJson<ImageSearchAdmin>(listOf("admin", "image-search")).let { read ->
        read.copy(
            sources = read.sources.filter { it.sourceId.isNotBlank() },
            olderPictures = read.olderPictures?.filter { it.sourceId.isNotBlank() },
        )
    }

/** `POST /admin/image-search/reembed` — have the model read every small copy again. */
suspend fun AdminClient.readPicturesAgain() =
    http.postJsonSegmentsDiscarding(listOf("admin", "image-search", "reembed"), emptyMap<String, String>())

/**
 * `DELETE /admin/image-search/copies` — forget the small copies of one source's pictures. Answers how many
 * there were. Only a gateway that says [ImageSearchAdmin.deletesCopies] has it.
 */
suspend fun AdminClient.deletePictureCopies(sourceId: String): Int =
    http.deleteJson<DeletedCopies>("admin/image-search/copies", mapOf("sourceId" to sourceId)).deleted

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
