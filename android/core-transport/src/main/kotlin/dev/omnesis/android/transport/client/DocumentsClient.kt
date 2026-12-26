// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.DeletePreviewsResponse
import dev.omnesis.android.transport.dto.DocumentInputDto
import dev.omnesis.android.transport.dto.DocumentPreviewUpload
import dev.omnesis.android.transport.dto.IngestDocumentsBody
import dev.omnesis.android.transport.dto.IngestDocumentsResponse
import dev.omnesis.android.transport.dto.ReconcileDocumentsBody
import dev.omnesis.android.transport.dto.ReconcileDocumentsResponse
import dev.omnesis.android.transport.dto.SourceDocumentProfileEntry
import dev.omnesis.android.transport.dto.SourceDocumentProfilesBody
import dev.omnesis.android.transport.dto.SourceDocumentProfilesResponse
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.deleteJson
import dev.omnesis.android.transport.http.postJson
import dev.omnesis.android.transport.http.putJson
import kotlinx.serialization.json.JsonElement

/**
 * The document-ingest push surface: full-text-searchable content, alongside
 * the structured rows [AnalyticsClient] pushes. This is the generic gateway
 * capability a device-hosted source drains its documents through — e.g. the
 * Android port of the iOS `GatewayClient.ingestDocuments`, used by call log
 * (`android-call-log:local`) to push its day-aggregate documents.
 *
 * Requires a token carrying a `write:*` scope, or a `write:<sourceType>` scope
 * matching every document's source type.
 */
class DocumentsClient(private val http: GatewayHttp) {

    /** `POST /documents` — upsert a batch of documents by (providerId, sourceId, externalId). */
    suspend fun ingest(documents: List<DocumentInputDto>): IngestDocumentsResponse =
        http.postJson("documents", IngestDocumentsBody(documents))

    /**
     * `POST /documents/reconcile` — tell the gateway everything
     * `(providerId, sourceId)` currently holds. What the snapshot omits is
     * recorded with a deadline rather than deleted; see [ReconcileDocumentsBody].
     */
    suspend fun reconcile(
        providerId: String,
        sourceId: String,
        presentExternalIds: List<String>,
    ): ReconcileDocumentsResponse = http.postJson(
        "documents/reconcile",
        ReconcileDocumentsBody(providerId = providerId, sourceId = sourceId, presentExternalIds = presentExternalIds),
    )

    /**
     * `POST /admin/source-document-profiles` — declare what the documents of
     * the source types this device hosts can be asked about. Needs `admin` or
     * `write:*`; a token holding only `write:<sourceType>` is refused.
     */
    suspend fun publishProfiles(entries: List<SourceDocumentProfileEntry>): SourceDocumentProfilesResponse =
        http.postJson("admin/source-document-profiles", SourceDocumentProfilesBody(entries))

    /**
     * `PUT /documents/preview` — keep a small picture beside a document the
     * gateway already holds. Throws `NotFound` when it does not hold the
     * document (yet), and a `ServerError` whose status and code say whether to
     * stop (409), give this document up (410) or wait (429, 503, 507).
     */
    suspend fun uploadPreview(upload: DocumentPreviewUpload) {
        http.putJson<DocumentPreviewUpload, JsonElement>("documents/preview", upload)
    }

    /**
     * `DELETE /documents/previews?sourceId=…` — delete the small pictures this
     * device sent for [sourceId]. The documents and their text stay. Returns
     * how many were deleted.
     */
    suspend fun deletePreviews(sourceId: String): Int =
        http.deleteJson<DeletePreviewsResponse>("documents/previews", mapOf("sourceId" to sourceId)).deleted
}
